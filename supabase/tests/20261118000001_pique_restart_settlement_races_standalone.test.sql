-- Solo base desechable vacía; nunca remoto. Requiere dblink y
-- mesa_test.connection_string apuntando a esta misma base (ver sqltest).
-- Carreras reales entre dos sesiones sobre settle_pique_restart.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink;
CREATE TABLE public.tables (id uuid PRIMARY KEY);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text NOT NULL DEFAULT 'player');
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE public.games (id uuid PRIMARY KEY, table_id uuid NOT NULL REFERENCES public.tables(id), status text DEFAULT 'waiting');
CREATE TABLE public.wallets (user_id uuid PRIMARY KEY, balance_cents bigint, currency text, updated_at timestamptz DEFAULT now());
CREATE TABLE public.ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sequence bigserial, user_id uuid NOT NULL REFERENCES public.profiles(id),
  game_id uuid REFERENCES public.games(id), table_id uuid, counterpart_id uuid, type text, direction text, amount_cents integer NOT NULL,
  balance_before_cents bigint, balance_after_cents bigint, description text, reference_id text, approved_by uuid,
  status text, metadata jsonb, created_at timestamptz DEFAULT now());
\ir ../migrations/20260915000000_idempotent_pot_settlement.sql
\ir ../migrations/20260528001000_harden_financial_rpc_grants.sql
\ir ../migrations/20261118000000_pique_restart_settlement.sql
\ir ../migrations/20260713000000_game_crash_recovery.sql
\ir ../migrations/20260713030000_recovery_checkpoint_monotonic.sql
\ir ../migrations/20260713050000_game_recovery_room_mapping.sql
\ir ../migrations/20260713080000_game_recovery_replacement_claim.sql
\ir ../migrations/20260714010000_game_recovery_stale_mapping_fencing.sql
\ir ../migrations/20260714020000_game_recovery_resolution_fencing.sql
\ir ../migrations/20261119000000_recovery_resolution_boolean.sql
\ir ../migrations/20261119010000_fence_legacy_pique_checkpoint.sql
\ir ../migrations/20261119020000_record_recovery_roster_checkpoint.sql
\ir ../migrations/20261119030000_confirm_recovery_resumed.sql

INSERT INTO public.tables VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203');
SELECT public.process_ledger_entry(u, 10000000, 'deposit', 'credit') FROM (VALUES
 ('00000000-0000-0000-0000-000000000201'::uuid),('00000000-0000-0000-0000-000000000202'::uuid),('00000000-0000-0000-0000-000000000203'::uuid)) v(u) \g /dev/null

CREATE FUNCTION public.test_settle_sql(op uuid, g uuid, payers jsonb) RETURNS text LANGUAGE sql AS $$
 SELECT format('SELECT public.settle_pique_restart(%L,%L,1,%L,500000,%L::jsonb,NULL)', op, g,
   '00000000-0000-0000-0000-000000000202'::uuid, payers) $$;
CREATE FUNCTION public.test_new_game(g uuid) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.games VALUES (g,'00000000-0000-0000-0000-000000000001','in_progress');
 SELECT public.process_ledger_entry('00000000-0000-0000-0000-000000000202', 500000, 'bet', 'debit', g, NULL,
   'Apuesta en mesa (PIQUE)', 'pique:' || g::text || ':1:bet', NULL, NULL, '{}'::jsonb);
$$;

-- Carrera 1: mismo operation_id en paralelo -> un efecto + un idempotente.
-- Carrera 2: operaciones distintas para la misma ronda -> un efecto + un rechazo.
DO $$
DECLARE
 payers constant jsonb := jsonb_build_array(
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000201','owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000203','owed_cents',200000,'charged_cents',200000));
 g uuid; op_a uuid; op_b uuid; a jsonb; b jsonb; caso int;
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 FOR caso IN 1..2 LOOP
   g := gen_random_uuid(); op_a := gen_random_uuid();
   op_b := CASE caso WHEN 1 THEN op_a ELSE gen_random_uuid() END;
   PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
   PERFORM public.dblink_exec('ra', 'BEGIN');
   SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op_a, g, payers)) t(r jsonb);
   PERFORM public.dblink_send_query('rb', public.test_settle_sql(op_b, g, payers));
   PERFORM pg_sleep(0.3);
   IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'caso %: la segunda sesión no esperó', caso; END IF;
   PERFORM public.dblink_exec('ra', 'COMMIT');
   SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
   PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
   IF a->>'success' <> 'true' OR a->>'idempotent' <> 'false' THEN RAISE EXCEPTION 'caso %: primera falló %', caso, a; END IF;
   IF caso = 1 AND (b->>'success' <> 'true' OR b->>'idempotent' <> 'true') THEN RAISE EXCEPTION 'caso 1: %', b; END IF;
   IF caso = 2 AND b->>'error_code' IS DISTINCT FROM 'round_already_settled' THEN RAISE EXCEPTION 'caso 2: %', b; END IF;
   IF (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 5 THEN
     RAISE EXCEPTION 'caso %: movimientos duplicados (%)', caso, (SELECT count(*) FROM public.ledger WHERE game_id = g);
   END IF;
 END LOOP;
 PERFORM public.dblink_disconnect('ra');
 PERFORM public.dblink_disconnect('rb');
END $$;

-- Carrera 3: el pagador apuesta en otra mesa mientras se liquida la banda.
-- Comparten el lock por usuario; nunca hay descubierto y wallet = ledger.
DO $$
DECLARE
 p1 constant uuid := '00000000-0000-0000-0000-000000000201';
 g uuid := gen_random_uuid(); other uuid := gen_random_uuid(); a jsonb; b jsonb; bal bigint;
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 -- Fixture confirmado vía dblink: una inserción sin COMMIT en esta sesión
 -- bloquearía a las otras sesiones (FK) y colgaría la prueba.
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', format('INSERT INTO public.games VALUES (%L,''00000000-0000-0000-0000-000000000001'',''in_progress'')', other));
 SELECT balance_cents INTO bal FROM public.wallets WHERE user_id = p1;
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(gen_random_uuid(), g,
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000)))) t(r jsonb);
 -- Apuesta que solo cabe si la banda no se hubiera cobrado.
 PERFORM public.dblink_send_query('rb', format(
   'SELECT public.process_ledger_entry(%L,%s,''bet'',''debit'',%L,NULL,''otra'',''race-bet-%s'',NULL,NULL,''{}''::jsonb)',
   p1, bal - 100000, other, other));
 PERFORM pg_sleep(0.3);
 IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'La apuesta no esperó al lock del usuario'; END IF;
 PERFORM public.dblink_exec('ra', 'COMMIT');
 SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
 PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
 IF a->>'success' <> 'true' OR b->>'error' IS DISTINCT FROM 'Saldo insuficiente' THEN
   RAISE EXCEPTION 'Carrera de saldo inesperada: %, %', a, b; END IF;
 IF (SELECT balance_cents FROM public.wallets WHERE user_id = p1) <> bal - 200000 THEN RAISE EXCEPTION 'Saldo final incorrecto'; END IF;
 IF EXISTS (SELECT FROM public.wallets WHERE balance_cents < 0) THEN RAISE EXCEPTION 'Descubierto'; END IF;
 IF (SELECT sum(balance_cents) FROM public.wallets) <> (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger) THEN
   RAISE EXCEPTION 'Wallets y ledger divergen'; END IF;
 PERFORM public.dblink_disconnect('ra');
 PERFORM public.dblink_disconnect('rb');
END $$;

-- Carrera 4: transacción abortada tras volver de la función y antes del COMMIT: no queda
-- nada; el reintento con el mismo operation_id aplica una sola vez.
DO $$
DECLARE g uuid := gen_random_uuid(); op uuid := gen_random_uuid(); a jsonb;
 payers constant jsonb := jsonb_build_array(
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000203','owed_cents',200000,'charged_cents',200000));
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'success' <> 'true' THEN RAISE EXCEPTION 'Primera ejecución falló: %', a; END IF;
 PERFORM public.dblink_disconnect('ra');  -- cierre sin COMMIT
 IF EXISTS (SELECT FROM public.pique_restart_settlements WHERE operation_id = op)
   OR (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 1 THEN
   RAISE EXCEPTION 'Transacción abortada dejó efectos'; END IF;
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'success' <> 'true' OR a->>'idempotent' <> 'false' THEN RAISE EXCEPTION 'Reintento: %', a; END IF;
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'idempotent' <> 'true' OR (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 4 THEN
   RAISE EXCEPTION 'Respuesta perdida tras commit duplicó: %', a; END IF;
 PERFORM public.dblink_disconnect('ra');
END $$;

-- Sesión A liquida en autocommit. B ve el pago durable ANTES de que A lea
-- la respuesta. Cerramos A sin get_result y reconstruimos la llamada usando
-- únicamente la intención del checkpoint, no una clave que conserve el cliente.
DO $$
DECLARE
 roster uuid[] := ARRAY['00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000202','00000000-0000-0000-0000-000000000203']::uuid[];
 g uuid := gen_random_uuid(); op uuid := gen_random_uuid(); intent jsonb; result jsonb;
 before_bal bigint[]; after_bal bigint[]; deadline timestamptz;
BEGIN
 PERFORM public.dblink_connect('writer', current_setting('mesa_test.connection_string'));
 PERFORM * FROM public.dblink('writer', format('SELECT public.test_new_game(%L)', g)) t(x text);
 SELECT array_agg(balance_cents ORDER BY user_id) INTO before_bal FROM public.wallets WHERE user_id=ANY(roster);
 intent := jsonb_build_object('operationId',op,'gameId',g,'roundNo',1,'winnerUserId',roster[2],'refundCents',500000,
   'payers',jsonb_build_array(jsonb_build_object('userId',roster[1],'owedCents',200000,'chargedCents',200000),
                            jsonb_build_object('userId',roster[3],'owedCents',200000,'chargedCents',200000)));
 SELECT r INTO result FROM public.dblink('writer', format('SELECT public.save_game_recovery_checkpoint(%L,%L,1,%L,%L,%L)',
   g,'table-test','hash-test',jsonb_build_object('runtime',jsonb_build_object('pendingPiqueSettlement',intent)),roster)) t(r jsonb);
 IF result->>'saved' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Intención no durable'; END IF;
 PERFORM public.dblink_send_query('writer',public.test_settle_sql(op,g,jsonb_build_array(
   jsonb_build_object('user_id',roster[1],'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',roster[3],'owed_cents',200000,'charged_cents',200000))));
 deadline := clock_timestamp() + interval '5 seconds';
 WHILE NOT EXISTS (SELECT FROM public.pique_restart_settlements WHERE game_id=g) LOOP
   IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'No se observó el commit desde la otra sesión'; END IF;
   PERFORM pg_sleep(0.01);
 END LOOP;
 PERFORM public.dblink_disconnect('writer'); -- respuesta descartada después del commit observado
 SELECT private_state #> '{runtime,pendingPiqueSettlement}' INTO STRICT intent FROM public.game_recovery_checkpoints WHERE game_id=g;
 result := public.settle_pique_restart((intent->>'operationId')::uuid,(intent->>'gameId')::uuid,(intent->>'roundNo')::int,
     (intent->>'winnerUserId')::uuid,(intent->>'refundCents')::int,
     (SELECT jsonb_agg(jsonb_build_object('user_id',p->>'userId','owed_cents',(p->>'owedCents')::int,'charged_cents',(p->>'chargedCents')::int)) FROM jsonb_array_elements(intent->'payers') p),NULL);
 SELECT array_agg(balance_cents ORDER BY user_id) INTO after_bal FROM public.wallets WHERE user_id=ANY(roster);
 IF result->>'idempotent' IS DISTINCT FROM 'true' OR result->>'operation_id' IS DISTINCT FROM op::text
   OR (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 5
   OR after_bal IS DISTINCT FROM ARRAY[before_bal[1]-200000,before_bal[2]+900000,before_bal[3]-200000] THEN
   RAISE EXCEPTION 'Reintento tras caída no reconoció el único pago a P2: %',result;
 END IF;
END $$;

-- Misma partida con pago confirmado y respuesta perdida. Los procesos A y B
-- compiten por el incidente real; no se arranca Colyseus ni se habilita recovery.
DO $$
DECLARE
 g uuid; a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
 pid_a int; pid_b int; fa bigint; fb bigint; r jsonb; limite timestamptz;
BEGIN
 SELECT game_id INTO STRICT g FROM public.game_recovery_checkpoints WHERE room_id='table-test';
 PERFORM dblink_connect('a',current_setting('mesa_test.connection_string'));
 PERFORM dblink_connect('b',current_setting('mesa_test.connection_string'));
 PERFORM dblink_exec('a',format('INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code) VALUES(%L,%L,now()+interval ''2 minutes'',%L)',g,'table-test','process_restart'));
 SELECT pid INTO pid_a FROM dblink('a','SELECT pg_backend_pid()') t(pid int);
 SELECT pid INTO pid_b FROM dblink('b','SELECT pg_backend_pid()') t(pid int);
 PERFORM dblink_exec('a','BEGIN');
 SELECT x INTO r FROM dblink('a',format('SELECT public.claim_game_recovery_incident(%L,%L)',g,a)) t(x jsonb);
 fa := (r->>'fence')::bigint;
 IF r->>'claimed' IS DISTINCT FROM 'true' OR fa IS NULL OR fa < 1 THEN RAISE EXCEPTION 'A no obtuvo claim'; END IF;
 PERFORM dblink_send_query('b',format('SELECT public.claim_game_recovery_incident(%L,%L)',g,b));
 limite := clock_timestamp()+interval '3 seconds';
 WHILE NOT (pid_a=ANY(pg_blocking_pids(pid_b))) LOOP
   IF clock_timestamp()>limite THEN RAISE EXCEPTION 'No se observó la contención B → A'; END IF;
   PERFORM pg_sleep(0.01);
 END LOOP;
 PERFORM dblink_exec('a','COMMIT');
 SELECT x INTO r FROM dblink_get_result('b') t(x jsonb);
 PERFORM * FROM dblink_get_result('b') t(x jsonb);
 IF r->>'claimed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Dos propietarios simultáneos'; END IF;
 SELECT x INTO r FROM dblink('a',format('SELECT public.save_game_recovery_room_mapping(%L,%L,%L,%L,%s)',g,'table-test','sala-a',a,fa)) t(x jsonb);
 IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'A no pudo publicar'; END IF;
 -- Envejecer solo el fixture, sin esperar ni cambiar el reloj del host.
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=now()-interval ''1 second'', recovered_room_lease_expires_at=now()-interval ''1 second'' WHERE game_id=%L',g));
 SELECT x INTO r FROM dblink('b',format('SELECT public.claim_game_recovery_incident(%L,%L)',g,b)) t(x jsonb);
 fb := (r->>'fence')::bigint;
 IF r->>'claimed' IS DISTINCT FROM 'true' OR fb IS NULL OR fb<=fa THEN RAISE EXCEPTION 'B no obtuvo una generación nueva'; END IF;
 SELECT x INTO r FROM dblink('b',format('SELECT public.save_game_recovery_room_mapping(%L,%L,%L,%L,%s)',g,'table-test','sala-b',b,fb)) t(x jsonb);
 IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'B no pudo publicar'; END IF;
 SELECT x INTO r FROM dblink('a',format('SELECT public.renew_game_recovery_room_mapping_lease(%L,%L,%L,%s)',g,'sala-a',a,fa)) t(x jsonb);
 IF r->>'renewed' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'A renovó tras perder su turno'; END IF;
 SELECT x INTO r FROM dblink('a',format('SELECT public.resolve_game_recovery_incident(%L,%L,%L,%s)',g,'sala-a',a,fa)) t(x jsonb);
 IF r IS DISTINCT FROM '{"success":true,"updated":false}'::jsonb OR NOT EXISTS (
   SELECT FROM public.game_recovery_incidents WHERE game_id=g AND status='recovery_pending' AND recovered_room_id='sala-b' AND recovered_room_fence=fb
 ) THEN RAISE EXCEPTION 'Rechazo de A sin confirmar: %',r; END IF;
 SELECT x INTO r FROM dblink('b',format('SELECT public.resolve_game_recovery_incident(%L,%L,%L,%s)',g,'sala-b',b,fb)) t(x jsonb);
 IF r->>'updated' IS DISTINCT FROM 'true' OR NOT EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=g AND status='resumed' AND recovered_room_id='sala-b' AND recovered_room_fence=fb)
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>5 THEN RAISE EXCEPTION 'Reanudación durable o ledger inesperado'; END IF;
 PERFORM dblink_disconnect('a'); PERFORM dblink_disconnect('b');
END $$;

-- Una versión mayor no autoriza a escribir sobre la partida ya intervenida.
DO $$
DECLARE cp public.game_recovery_checkpoints; r jsonb; s public.pique_restart_settlements;
BEGIN
 SELECT * INTO STRICT cp FROM public.game_recovery_checkpoints WHERE room_id='table-test';
 BEGIN
   r := public.save_game_recovery_checkpoint(cp.game_id,'sala-anterior',cp.checkpoint_version+1,'tarde','{}',cp.roster_user_ids);
   RAISE EXCEPTION 'Checkpoint tardío no rechazado: %',r;
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
 END;
 IF NOT EXISTS (SELECT FROM public.game_recovery_checkpoints WHERE game_id=cp.game_id AND room_id=cp.room_id AND private_state=cp.private_state AND checkpoint_version=cp.checkpoint_version) THEN RAISE EXCEPTION 'Checkpoint alterado'; END IF;
 SELECT * INTO STRICT s FROM public.pique_restart_settlements WHERE game_id=cp.game_id;
 r := public.settle_pique_restart(s.operation_id,s.game_id,s.round_no,s.winner_id,s.refund_cents,s.payload->'payers',NULL);
 IF r->>'idempotent' IS DISTINCT FROM 'true' OR (SELECT count(*) FROM public.ledger WHERE game_id=s.game_id)<>5 THEN RAISE EXCEPTION 'Recibo previo perdido o duplicado'; END IF;
END $$;

-- P2 ya aportó, pero la orden de liquidación llega cuando el incidente aún
-- no ha hecho COMMIT. Debe esperar: COMMIT → rechazo; ROLLBACK → pago normal.
DO $$
DECLARE g uuid; op uuid; q text; r jsonb; writer int; opener int; limite timestamptz; caso int;
BEGIN
 PERFORM dblink_connect('opener',current_setting('mesa_test.connection_string'));
 PERFORM dblink_connect('writer',current_setting('mesa_test.connection_string'));
 SELECT pid INTO opener FROM dblink('opener','SELECT pg_backend_pid()') t(pid int);
 SELECT pid INTO writer FROM dblink('writer','SELECT pg_backend_pid()') t(pid int);
 FOR caso IN 1..2 LOOP
   g := gen_random_uuid(); op := gen_random_uuid();
   PERFORM * FROM dblink('writer',format('SELECT public.test_new_game(%L)',g)) t(x text);
   PERFORM dblink_exec('opener','BEGIN');
   PERFORM dblink_exec('opener',format('INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code) VALUES(%L,%L,now()+interval ''2 minutes'',%L)',g,'vieja','process_restart'));
   q := public.test_settle_sql(op,g,'[{"user_id":"00000000-0000-0000-0000-000000000201","owed_cents":200000,"charged_cents":200000}]');
   PERFORM dblink_send_query('writer',q);
   limite := clock_timestamp()+interval '3 seconds';
   WHILE NOT (opener=ANY(pg_blocking_pids(writer))) LOOP
     IF clock_timestamp()>limite THEN RAISE EXCEPTION 'Pago no esperó al incidente'; END IF;
     PERFORM pg_sleep(0.01);
   END LOOP;
   PERFORM dblink_exec('opener',CASE WHEN caso=1 THEN 'COMMIT' ELSE 'ROLLBACK' END);
   SELECT x INTO r FROM dblink_get_result('writer') t(x jsonb);
   PERFORM * FROM dblink_get_result('writer') t(x jsonb);
   IF caso=1 AND (r->>'success' IS DISTINCT FROM 'false' OR r->>'sqlstate' IS DISTINCT FROM '55000' OR EXISTS (SELECT FROM public.pique_restart_settlements WHERE operation_id=op) OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>1) THEN RAISE EXCEPTION 'Pago tardío no contenido: %',r; END IF;
   IF caso=2 AND (r->>'success' IS DISTINCT FROM 'true' OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>4) THEN RAISE EXCEPTION 'Incidente abortado impidió el pago: %',r; END IF;
 END LOOP;
 PERFORM dblink_disconnect('writer'); PERFORM dblink_disconnect('opener');
END $$;

-- Tras esperar por el lock de la base, el dueño ya no tiene lease. Luego dos
-- intentos con lease válido compiten por la misma versión (sin tocar el ledger).
DO $$
DECLARE
 g uuid := gen_random_uuid(); owner_id uuid := gen_random_uuid(); roster uuid[]; original jsonb; fresh jsonb;
 q text; pid_a int; pid_b int; r jsonb; bad jsonb; deadline timestamptz; expires timestamptz;
 before_incident jsonb; before_base jsonb; alternate text;
 ok constant jsonb := '{"saved":true,"checkpoint_version":8}'; no constant jsonb := '{"saved":false}';
BEGIN
 SELECT array_agg(id ORDER BY id) INTO roster FROM public.profiles;
 SELECT jsonb_build_object('version',1,'currentGameId',g,'rosterUserIds',roster,'deck','[]'::jsonb,
   'runtime','{}'::jsonb,'gameState','{"phase":"PIQUE"}'::jsonb,'seatOrder',jsonb_agg('old-'||i ORDER BY i),
   'players',jsonb_agg(jsonb_build_object('sessionId','old-'||i,'publicState',jsonb_build_object('id','old-'||i),
     'serverState',jsonb_build_object('supabaseUserId',u)) ORDER BY i DESC)) INTO original
 FROM unnest(roster) WITH ORDINALITY s(u,i);
 fresh := replace(original::text,'old-','new-')::jsonb;
 q := format('SELECT public.record_recovery_roster_checkpoint(%L,%L,%L,1,7,%L,%L,%L,%L)',g,'new',owner_id,repeat('b',64),fresh,roster,repeat('a',64));
 PERFORM dblink_connect('a',current_setting('mesa_test.connection_string'));
 PERFORM dblink_connect('b',current_setting('mesa_test.connection_string'));
 SELECT x INTO pid_a FROM dblink('a','SELECT pg_backend_pid()') t(x int);
 SELECT x INTO pid_b FROM dblink('b','SELECT pg_backend_pid()') t(x int);
 PERFORM * FROM dblink('a',format('SELECT public.test_new_game(%L)',g)) t(x text);
 PERFORM * FROM dblink('a',format('SELECT public.save_game_recovery_checkpoint(%L,%L,7,%L,%L,%L)',g,'old',repeat('a',64),original,roster)) t(x jsonb);
 PERFORM dblink_exec('a',format('INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code,
   recovered_room_id,recovered_room_owner_id,recovered_room_fence,recovered_room_lease_expires_at,recovery_claim_owner_id,recovery_claim_fence,recovery_claim_expires_at)
   VALUES(%L,''old'',now()+interval ''1 minute'',''test'',''new'',%L,1,now()+interval ''1 minute'',%L,1,now()+interval ''1 minute'')',g,owner_id,owner_id));
 PERFORM dblink_exec('b','BEGIN');
 SELECT x INTO expires FROM dblink('a',format('UPDATE public.game_recovery_incidents SET recovered_room_lease_expires_at=clock_timestamp()+interval ''1 second'' WHERE game_id=%L RETURNING recovered_room_lease_expires_at',g)) t(x timestamptz);
 PERFORM dblink_exec('a','BEGIN');
 PERFORM * FROM dblink('a',format('SELECT 1 FROM public.game_recovery_checkpoints WHERE game_id=%L FOR UPDATE',g)) t(x int);
 PERFORM dblink_send_query('b',q);
 deadline := clock_timestamp()+interval '3 seconds';
 WHILE NOT pid_a=ANY(pg_blocking_pids(pid_b)) LOOP
   IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'El escritor no esperó por la base'; END IF;
   PERFORM pg_sleep(0.01);
 END LOOP;
 IF clock_timestamp()>=expires THEN RAISE EXCEPTION 'Fixture: no había lease al obtener la contención'; END IF;
 PERFORM pg_sleep_until(expires);
 PERFORM dblink_exec('a','COMMIT');
 SELECT x INTO r FROM dblink_get_result('b') t(x jsonb); PERFORM * FROM dblink_get_result('b') t(x jsonb);
 PERFORM dblink_exec('b','COMMIT');
 IF r IS DISTINCT FROM no OR EXISTS (SELECT FROM public.game_recovery_roster_checkpoints WHERE game_id=g) THEN RAISE EXCEPTION 'Se ignoró la expiración durante la espera'; END IF;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET recovered_room_lease_expires_at=clock_timestamp()+interval ''1 minute'' WHERE game_id=%L',g));
 -- Antes de crear el recibo: los rechazos no pueden explicarse por un conflicto previo.
 FOREACH bad IN ARRAY ARRAY[NULL::jsonb,'[]'::jsonb,fresh-'version',fresh-'runtime',jsonb_set(fresh,'{players}','null'),
     jsonb_set(fresh,'{currentGameId}',to_jsonb(gen_random_uuid())),jsonb_set(fresh,'{rosterUserIds,0}',to_jsonb(gen_random_uuid())),
     jsonb_set(fresh,'{seatOrder,0}',fresh#>'{seatOrder,1}'), jsonb_set(fresh,'{seatOrder}','["new-2","new-1","new-3"]'),
     jsonb_set(fresh,'{players,0,serverState,supabaseUserId}',fresh#>'{players,1,serverState,supabaseUserId}'),
     jsonb_set(fresh,'{players,0,publicState,id}','"otro"'),jsonb_set(fresh,'{players,0,sessionId}','"otro"')] LOOP
   SELECT x INTO r FROM dblink('a',replace(q,quote_literal(fresh),quote_nullable(bad))) t(x jsonb);
   IF r IS DISTINCT FROM no THEN
     RAISE EXCEPTION 'Identidad/JSON inválido aceptado'; END IF;
 END LOOP;
 FOREACH alternate IN ARRAY ARRAY[replace(q,owner_id::text,gen_random_uuid()::text),replace(q,',1,7,',',2,7,'),
     replace(q,',1,7,',',1,6,'),replace(q,',1,7,',',1,9223372036854775807,'),replace(q,quote_literal('new'),quote_literal('otra')),
     replace(q,repeat('a',64),repeat('c',64)),replace(q,repeat('b',64),'sin-hash')] LOOP
   SELECT x INTO r FROM dblink('a',alternate) t(x jsonb);
   IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Argumentos inconsistentes aceptados'; END IF;
 END LOOP;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET room_id=''otra'' WHERE game_id=%L',g));
 SELECT x INTO r FROM dblink('a',q) t(x jsonb); IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Se aceptó otra sala original'; END IF;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET room_id=''old'' WHERE game_id=%L',g));
 SELECT to_jsonb(i) INTO before_incident FROM public.game_recovery_incidents i WHERE game_id=g;
 SELECT to_jsonb(c) INTO before_base FROM public.game_recovery_checkpoints c WHERE game_id=g;
 PERFORM dblink_exec('b','SET ROLE service_role');
 PERFORM dblink_exec('a','BEGIN');
 SELECT x INTO r FROM dblink('a',q) t(x jsonb);
 IF r IS DISTINCT FROM ok THEN RAISE EXCEPTION 'No guardó evidencia'; END IF;
 PERFORM dblink_send_query('b',q);
 deadline := clock_timestamp()+interval '3 seconds';
 WHILE NOT pid_a=ANY(pg_blocking_pids(pid_b)) LOOP
   IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'Los recibos no se serializan'; END IF;
   PERFORM pg_sleep(0.01);
 END LOOP;
 PERFORM dblink_exec('a','COMMIT');
 SELECT x INTO r FROM dblink_get_result('b') t(x jsonb); PERFORM * FROM dblink_get_result('b') t(x jsonb);
 IF r IS DISTINCT FROM ok OR (SELECT count(*) FROM public.game_recovery_roster_checkpoints WHERE game_id=g)<>1
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>1 THEN RAISE EXCEPTION 'Reintento concurrente duplicado'; END IF;
 -- Mismo hash declarado y JSON distinto, o mismo JSON y otro hash, son conflictos.
 FOREACH alternate IN ARRAY ARRAY[replace(q,repeat('b',64),repeat('c',64)),replace(q,quote_literal(fresh),quote_literal(fresh||'{"extra":1}'::jsonb))] LOOP
   SELECT x INTO r FROM dblink('b',alternate) t(x jsonb); IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Conflicto sobrescribió evidencia'; END IF;
 END LOOP;
 IF (SELECT to_jsonb(i) FROM public.game_recovery_incidents i WHERE game_id=g) IS DISTINCT FROM before_incident
   OR (SELECT to_jsonb(c) FROM public.game_recovery_checkpoints c WHERE game_id=g) IS DISTINCT FROM before_base
   OR NOT EXISTS (SELECT FROM public.game_recovery_roster_checkpoints WHERE game_id=g AND private_state=fresh AND checkpoint_version=8
     AND original_room_id='old' AND room_id='new' AND state_hash=repeat('b',64) AND base_state_hash=repeat('a',64)) THEN
   RAISE EXCEPTION 'La evidencia alteró la incidencia, la base o el recibo'; END IF;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=clock_timestamp() WHERE game_id=%L',g));
 SELECT x INTO r FROM dblink('b',q) t(x jsonb); IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Reintento tras expirar claim'; END IF;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=clock_timestamp()+interval ''1 minute'',detected_at=now()-interval ''2 minutes'',recovery_deadline_at=clock_timestamp() WHERE game_id=%L',g));
 SELECT x INTO r FROM dblink('b',q) t(x jsonb); IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Reintento tras deadline'; END IF;
 PERFORM dblink_exec('a',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=clock_timestamp()+interval ''1 minute'',status=''resumed'' WHERE game_id=%L',g));
  SELECT x INTO r FROM dblink('b',q) t(x jsonb); IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Reintento tras resumed'; END IF;
  PERFORM dblink_disconnect('a'); PERFORM dblink_disconnect('b');
END $$;

-- Se pierde la respuesta de resolve, no el commit. El segundo SELECT del lote
-- retiene la transacción implícita después del UPDATE, sin leer su resultado.
DO $$
DECLARE
  cp public.game_recovery_roster_checkpoints; q text; other_q text; r jsonb;
  writer_pid int; deadline timestamptz; wallet_before bigint[]; ledger_before bigint;
  no constant jsonb := '{"confirmed":false}'; yes constant jsonb := '{"confirmed":true}';
BEGIN
  SELECT * INTO STRICT cp FROM public.game_recovery_roster_checkpoints WHERE original_room_id='old';
  SELECT array_agg(balance_cents ORDER BY user_id) INTO wallet_before FROM public.wallets;
  SELECT count(*) INTO ledger_before FROM public.ledger;
  q := format('SELECT public.confirm_recovery_resumed(%L,%L,%L,%s,%s,%L)',cp.game_id,cp.room_id,cp.owner_id,cp.fence,cp.checkpoint_version,cp.state_hash);
  IF to_regprocedure('public.confirm_recovery_resumed(uuid,text,uuid,bigint,bigint,text)') IS NULL THEN
    RAISE EXCEPTION 'Falta confirmación de resolución durable'; END IF;
  PERFORM dblink_connect('writer',current_setting('mesa_test.connection_string'));
  PERFORM dblink_connect('reader',current_setting('mesa_test.connection_string'));
  PERFORM dblink_exec('reader','SET ROLE service_role');
  PERFORM dblink_exec('reader','SET default_transaction_read_only=on');
  SELECT x INTO r FROM dblink('reader',q) t(x jsonb);
  IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'resumed genérico aceptado'; END IF;
  PERFORM dblink_exec('writer',format('UPDATE public.game_recovery_incidents SET status=''recovery_pending'',
    recovery_deadline_at=now()+interval ''1 minute'',recovery_claim_expires_at=now()+interval ''1 minute'',
    recovered_room_lease_expires_at=now()+interval ''1 minute'' WHERE game_id=%L',cp.game_id));
  SELECT x INTO writer_pid FROM dblink('writer','SELECT pg_backend_pid()') t(x int);
  PERFORM pg_advisory_lock(1991,18);
  PERFORM dblink_exec('writer','SET ROLE service_role');
  PERFORM dblink_send_query('writer',format('SELECT public.resolve_game_recovery_incident(%L,%L,%L,%s); SELECT pg_advisory_xact_lock(1991,18)',cp.game_id,cp.room_id,cp.owner_id,cp.fence));
  deadline := clock_timestamp()+interval '5 seconds';
  WHILE NOT pg_backend_pid()=ANY(pg_blocking_pids(writer_pid)) LOOP
    IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'No se observó la resolución sin commit'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  SELECT x INTO r FROM dblink('reader',q) t(x jsonb);
  IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Se confirmó antes del commit'; END IF;
  PERFORM pg_advisory_unlock(1991,18);
  deadline := clock_timestamp()+interval '5 seconds';
  WHILE NOT EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=cp.game_id AND status='resumed' AND resolution_reason='roster_rejoined') LOOP
    IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'No se observó el commit de resolve'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM dblink_disconnect('writer'); -- sin dblink_get_result
  -- La resolución histórica sigue siendo cierta cuando vencen claim, mapping y plazo.
  PERFORM dblink_connect('fixture',current_setting('mesa_test.connection_string'));
  PERFORM dblink_exec('fixture',format('UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=now(), recovered_room_lease_expires_at=now(), recovery_deadline_at=now() WHERE game_id=%L',cp.game_id));
  SELECT x INTO r FROM dblink('reader',q) t(x jsonb);
  IF r IS DISTINCT FROM yes THEN RAISE EXCEPTION 'No se confirmó el commit tras perder la respuesta'; END IF;
  FOREACH other_q IN ARRAY ARRAY[replace(q,cp.owner_id::text,gen_random_uuid()::text),replace(q,cp.game_id::text,gen_random_uuid()::text),
    replace(q,quote_literal(cp.room_id),quote_literal('otra')),replace(q,',1,8,',',2,8,'),replace(q,',1,8,',',1,9,'),
    replace(q,cp.state_hash,repeat('c',64)),replace(q,quote_literal(cp.state_hash),'NULL')] LOOP
    SELECT x INTO r FROM dblink('reader',other_q) t(x jsonb);
    IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Se confirmó una solicitud distinta'; END IF;
  END LOOP;
  -- Alterar una sola prueba durable por vez, conservando idéntica la solicitud.
  FOREACH other_q IN ARRAY ARRAY[
    'UPDATE public.game_recovery_incidents SET recovered_room_owner_id=gen_random_uuid()',
    'UPDATE public.game_recovery_incidents SET recovered_room_fence=2',
    'UPDATE public.game_recovery_incidents SET recovered_room_id=''otra''',
    'UPDATE public.game_recovery_incidents SET recovery_claim_owner_id=gen_random_uuid()',
    'UPDATE public.game_recovery_incidents SET recovery_claim_fence=2',
    'UPDATE public.game_recovery_incidents SET resolution_reason=''otro''',
    'UPDATE public.game_recovery_incidents SET status=''manual_review''',
    'UPDATE public.game_recovery_incidents SET room_id=''otra''',
    'UPDATE public.game_recovery_roster_checkpoints SET room_id=''otra''',
    'UPDATE public.game_recovery_roster_checkpoints SET owner_id=gen_random_uuid()',
    'UPDATE public.game_recovery_roster_checkpoints SET fence=2',
    'UPDATE public.game_recovery_roster_checkpoints SET base_state_hash=repeat(''d'',64)',
    'UPDATE public.game_recovery_roster_checkpoints SET original_room_id=''otra''',
    'UPDATE public.game_recovery_roster_checkpoints SET roster_user_ids=ARRAY[gen_random_uuid()]',
    'DELETE FROM public.game_recovery_roster_checkpoints'] LOOP
    PERFORM dblink_exec('fixture','BEGIN');
    PERFORM dblink_exec('fixture',other_q||format(' WHERE game_id=%L',cp.game_id));
    SELECT x INTO r FROM dblink('fixture',q) t(x jsonb);
    PERFORM dblink_exec('fixture','ROLLBACK');
    IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Evidencia incongruente: %',other_q; END IF;
  END LOOP;
  PERFORM dblink_exec('fixture',format('UPDATE public.games SET status=''finished'' WHERE id=%L',cp.game_id));
  SELECT x INTO r FROM dblink('reader',q) t(x jsonb);
  IF r IS DISTINCT FROM no THEN RAISE EXCEPTION 'Se confirmó una partida no activa'; END IF;
  IF (SELECT count(*) FROM public.ledger)<>ledger_before OR
     (SELECT array_agg(balance_cents ORDER BY user_id) FROM public.wallets) IS DISTINCT FROM wallet_before THEN
    RAISE EXCEPTION 'La resolución con respuesta perdida movió dinero'; END IF;
  PERFORM dblink_disconnect('reader'); PERFORM dblink_disconnect('fixture');
END $$;
