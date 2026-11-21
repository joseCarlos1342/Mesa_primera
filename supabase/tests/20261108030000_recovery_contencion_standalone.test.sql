-- Solo PostgreSQL desechable, public vacío; -v recovery_fix=false (RED), true (GREEN).
-- Confirma el fixture para que dblink pruebe transacciones reales concurrentes.
\set ON_ERROR_STOP on
\set apply_fix true
\set commit_fixture true
\ir 20261108020000_banda_sin_comision_standalone.test.sql

CREATE TABLE public.games (id uuid PRIMARY KEY, status text);
CREATE TABLE public.game_recovery_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid UNIQUE, room_id text,
  detected_at timestamptz, recovery_deadline_at timestamptz, cause_code text,
  status text, resolution_reason text, resolved_at timestamptz
);
CREATE TABLE public.game_recovery_checkpoints (game_id uuid PRIMARY KEY, roster_user_ids uuid[]);
CREATE TABLE public.game_recovery_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), incident_id uuid, user_id uuid,
  amount_cents integer, operation_id uuid UNIQUE, ledger_id uuid, status text, completed_at timestamptz
);
\ir ../migrations/20260713040000_game_recovery_idempotent_refunds.sql
\ir ../migrations/20260713100000_game_recovery_terminal_resolution.sql
\if :recovery_fix
\ir ../migrations/20261108030000_recovery_manual_sin_evidencia.sql
\endif

DO $$
DECLARE g uuid := gen_random_uuid(); loser uuid := gen_random_uuid(); winner uuid := gen_random_uuid();
  op uuid := gen_random_uuid(); r jsonb; rejected boolean := false; n bigint;
BEGIN
  INSERT INTO public.games VALUES(g,'in_progress');
  INSERT INTO public.game_recovery_checkpoints VALUES(g,ARRAY[loser,winner]);
  INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES(g,'recovery_pending',now()-interval '1 minute');
  PERFORM public.process_ledger_entry(loser,100000,'deposit','credit');
  r := public.transfer_pique_banda(op,winner,jsonb_build_array(jsonb_build_object('user_id',loser,'amount_cents',10000)),g,'{}');
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture banda falló: %',r; END IF;
  BEGIN
    PERFORM * FROM public.derive_game_recovery_refunds(g);
  EXCEPTION WHEN SQLSTATE '55000' THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Derivación incierta debe requerir revisión manual'; END IF;
  r := public.expire_game_recovery_incident(g,jsonb_build_array(jsonb_build_object('user_id',loser,'amount_cents',10000,'operation_id',gen_random_uuid())));
  IF r->>'status' IS DISTINCT FROM 'manual_review' OR r->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Expiración debe ir a revisión manual: %',r;
  END IF;
  SELECT sum(balance_cents) INTO n FROM public.wallets WHERE user_id IN(loser,winner);
  IF n <> 100000 OR EXISTS(SELECT FROM public.ledger WHERE game_id=g AND type='refund')
     OR EXISTS(SELECT FROM public.game_recovery_refunds WHERE incident_id=(SELECT id FROM public.game_recovery_incidents WHERE game_id=g))
     OR (SELECT status FROM public.games WHERE id=g) <> 'finished' THEN RAISE EXCEPTION 'Recovery creó dinero o no cerró el juego'; END IF;
  r := public.expire_game_recovery_incident(g,'[]');
  IF r->>'status' IS DISTINCT FROM 'manual_review' OR r->>'already_resolved' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Reintento terminal incorrecto: %',r; END IF;
  IF has_function_privilege('anon','public.expire_game_recovery_incident(uuid,jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.derive_game_recovery_refunds(uuid)','EXECUTE')
     OR EXISTS (SELECT FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE p.oid IN ('public.expire_game_recovery_incident(uuid,jsonb)'::regprocedure,
                        'public.derive_game_recovery_refunds(uuid)'::regprocedure)
          AND a.grantee=0 AND a.privilege_type='EXECUTE')
     OR NOT has_function_privilege('service_role','public.expire_game_recovery_incident(uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Grants alterados'; END IF;
END $$;

DO $$
DECLARE g uuid := gen_random_uuid(); r jsonb; rejected boolean := false;
BEGIN
  INSERT INTO public.games VALUES(g,'in_progress');
  INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES(g,'recovery_pending',now()-interval '1 minute');
  -- Sin checkpoint y sin ledger no equivale a evidencia de saldo cero.
  BEGIN PERFORM * FROM public.derive_game_recovery_refunds(g);
  EXCEPTION WHEN SQLSTATE '55000' THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'Derivación vacía no verificable aceptada'; END IF;
  r := public.mark_game_recovery_incident_manual_review(g,'financial_evidence_insufficient');
  IF r->>'status' IS DISTINCT FROM 'manual_review'
     OR (SELECT status FROM public.games WHERE id=g) <> 'finished' THEN
    RAISE EXCEPTION 'Ruta existente de revisión manual no disponible: %',r;
  END IF;
  g := gen_random_uuid();
  INSERT INTO public.games VALUES(g,'in_progress');
  INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES(g,'recovery_pending',now()-interval '1 minute');
  r := public.expire_game_recovery_incident(g,'[]');
  IF r->>'status' IS DISTINCT FROM 'manual_review' THEN RAISE EXCEPTION 'Lista vacía no verificable aceptada: %',r; END IF;
  g := gen_random_uuid();
  INSERT INTO public.games VALUES(g,'in_progress');
  INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES(g,'recovery_pending',now()+interval '1 hour');
  r := public.expire_game_recovery_incident(g,'[]');
  IF r->>'status' IS DISTINCT FROM 'recovery_pending' OR r->>'expired' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Deadline no respetado: %',r;
  END IF;
END $$;

-- Banda mantiene locks de usuario mientras recovery se ejecuta en otra sesión.
DO $$
DECLARE g uuid := gen_random_uuid(); a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  q text; banda jsonb; recovery jsonb;
BEGIN
  PERFORM public.dblink_connect('recovery_a','host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM public.dblink_connect('recovery_b','host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM public.dblink_exec('recovery_a','SET statement_timeout = 3000');
  PERFORM public.dblink_exec('recovery_b','SET statement_timeout = 3000');
  PERFORM public.dblink_exec('recovery_a',format('INSERT INTO public.games VALUES (%L,''in_progress'')',g));
  PERFORM public.dblink_exec('recovery_a',format('INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES (%L,''recovery_pending'',now()-interval ''1 minute'')',g));
  PERFORM * FROM public.dblink('recovery_a',format('SELECT public.process_ledger_entry(%L,100000,''deposit'',''credit'')',b)) AS t(r jsonb);
  PERFORM public.dblink_exec('recovery_a','BEGIN');
  q := format('SELECT public.transfer_pique_banda(%L,%L,%L::jsonb,%L,''{}''::jsonb)',gen_random_uuid(),a,jsonb_build_array(jsonb_build_object('user_id',b,'amount_cents',10000)),g);
  SELECT r INTO banda FROM public.dblink('recovery_a',q) AS t(r jsonb);
  PERFORM public.dblink_send_query('recovery_b',format('SELECT public.expire_game_recovery_incident(%L,''[]''::jsonb)',g));
  SELECT r INTO recovery FROM public.dblink_get_result('recovery_b') AS t(r jsonb);
  IF banda->>'success' IS DISTINCT FROM 'true' OR recovery->>'status' IS DISTINCT FROM 'manual_review' THEN
    RAISE EXCEPTION 'Banda y recovery concurrentes incorrectos: %, %',banda,recovery;
  END IF;
  PERFORM public.dblink_exec('recovery_a','COMMIT');
  IF (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN(a,b)) <> 100000
     OR EXISTS(SELECT FROM public.ledger WHERE game_id=g AND type='refund') THEN RAISE EXCEPTION 'Refund concurrente indebido'; END IF;
  PERFORM public.dblink_disconnect('recovery_a');
  PERFORM public.dblink_disconnect('recovery_b');
END $$;

-- Inverso: recovery retiene el lock del incidente mientras banda liquida.
DO $$
DECLARE g uuid := gen_random_uuid(); a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  q text; banda jsonb; recovery jsonb;
BEGIN
  PERFORM public.dblink_connect('reverse_a','host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM public.dblink_connect('reverse_b','host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM public.dblink_exec('reverse_a','SET statement_timeout = 3000');
  PERFORM public.dblink_exec('reverse_b','SET statement_timeout = 3000');
  PERFORM public.dblink_exec('reverse_a',format('INSERT INTO public.games VALUES (%L,''in_progress'')',g));
  PERFORM public.dblink_exec('reverse_a',format('INSERT INTO public.game_recovery_incidents(game_id,status,recovery_deadline_at) VALUES (%L,''recovery_pending'',now()-interval ''1 minute'')',g));
  PERFORM * FROM public.dblink('reverse_a',format('SELECT public.process_ledger_entry(%L,100000,''deposit'',''credit'')',b)) AS t(r jsonb);
  PERFORM public.dblink_exec('reverse_a','BEGIN');
  SELECT r INTO recovery FROM public.dblink('reverse_a',format('SELECT public.expire_game_recovery_incident(%L,''[]''::jsonb)',g)) AS t(r jsonb);
  q := format('SELECT public.transfer_pique_banda(%L,%L,%L::jsonb,%L,''{}''::jsonb)',gen_random_uuid(),a,jsonb_build_array(jsonb_build_object('user_id',b,'amount_cents',10000)),g);
  SELECT r INTO banda FROM public.dblink('reverse_b',q) AS t(r jsonb);
  PERFORM public.dblink_exec('reverse_a','COMMIT');
  IF banda->>'success' IS DISTINCT FROM 'true' OR recovery->>'status' IS DISTINCT FROM 'manual_review'
     OR (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN(a,b)) <> 100000
     OR EXISTS(SELECT FROM public.ledger WHERE game_id=g AND type='refund') THEN
    RAISE EXCEPTION 'Recovery y banda concurrentes incorrectos: %, %',recovery,banda;
  END IF;
  PERFORM public.dblink_disconnect('reverse_a');
  PERFORM public.dblink_disconnect('reverse_b');
END $$;
