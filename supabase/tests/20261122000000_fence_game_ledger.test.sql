-- PostgreSQL desechable, tras las migraciones. Nunca en Supabase remoto:
-- dblink necesita commits visibles desde conexiones independientes.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'ledger_fence_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado ledger_fence_test'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE SCHEMA fence_test;
CREATE TABLE fence_test.ids AS SELECT gen_random_uuid() AS u, gen_random_uuid() AS t, gen_random_uuid() AS g;
GRANT USAGE ON SCHEMA fence_test TO service_role;
GRANT SELECT ON fence_test.ids TO service_role;
DO $$ DECLARE i fence_test.ids%ROWTYPE; BEGIN
  SELECT * INTO STRICT i FROM fence_test.ids;
  INSERT INTO auth.users(id,email) VALUES(i.u,'ledger-fence@test.invalid');
  INSERT INTO public.profiles(id,username) VALUES(i.u,'fence_test');
  INSERT INTO public.tables(id,name,game_type,table_category,max_players) VALUES(i.t,'Sintética','primera','custom',3);
  INSERT INTO public.games(id,table_id,status) VALUES(i.g,i.t,'in_progress');
  IF public.process_ledger_entry(i.u,1000000,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Depósito inicial falló'; END IF;
END $$;
CREATE FUNCTION fence_test.write_move(kind text, ref text, omit_game boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE i fence_test.ids%ROWTYPE; g uuid;
BEGIN
  SELECT * INTO STRICT i FROM fence_test.ids;
  g:=CASE WHEN NOT omit_game THEN i.g END;
  IF kind='award' THEN
    RETURN public.award_pot(i.u,9500,500,g,i.t,jsonb_build_object('operation_id',ref));
  ELSIF kind='old_award' THEN
    RETURN public.award_pot(p_winner_id=>i.u,p_payout_cents=>9500::bigint,p_rake_cents=>500::bigint,p_game_id=>g);
  END IF;
  RETURN public.process_ledger_entry(i.u,10000,kind,CASE WHEN kind IN ('bet','rake') THEN 'debit' ELSE 'credit' END,
    g,i.t,kind,ref,NULL,NULL,'{}'::jsonb);
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN jsonb_build_object('blocked',true);
END $$;
-- Control positivo con rake: un test que bloqueara siempre no podría pasar.
SET ROLE service_role;
DO $$ BEGIN
  IF fence_test.write_move('bet','prev-bet')->>'success' IS DISTINCT FROM 'true'
    OR fence_test.write_move('award','prev-award')->>'success' IS DISTINCT FROM 'true'
    OR fence_test.write_move('old_award','compat')->>'success' IS DISTINCT FROM 'true'
    OR fence_test.write_move('refund','prev-refund')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Mesa sin incidente no opera'; END IF;
END $$;
RESET ROLE;
CREATE TEMP VIEW money AS SELECT
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) ledger,
  (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) wallets;
CREATE TEMP TABLE before_fence AS TABLE money;
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  opener int; writer int; result jsonb; k text; st text; stop_at timestamptz;
BEGIN
  PERFORM extensions.dblink_connect('incident',conn); PERFORM extensions.dblink_connect('late',conn);
  PERFORM extensions.dblink_exec('late','SET ROLE service_role');
  SELECT p INTO opener FROM extensions.dblink('incident','SELECT pg_backend_pid()') t(p int);
  SELECT p INTO writer FROM extensions.dblink('late','SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('incident','BEGIN');
  PERFORM extensions.dblink_exec('incident',$q$INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code)
    SELECT g,'mesa-a',clock_timestamp()+interval '2 minutes','process_restart' FROM fence_test.ids$q$);
  PERFORM extensions.dblink_send_query('late',$q$SELECT fence_test.write_move('bet','in-flight')$q$);
  stop_at:=clock_timestamp()+interval '3 seconds';
  WHILE NOT opener=ANY(pg_blocking_pids(writer)) LOOP
    IF extensions.dblink_is_busy('late')=0 OR clock_timestamp()>stop_at THEN RAISE EXCEPTION 'La apuesta no esperó al incidente'; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('incident','COMMIT');
  SELECT j INTO result FROM extensions.dblink_get_result('late') t(j jsonb);
  IF result IS DISTINCT FROM '{"blocked":true}' THEN RAISE EXCEPTION 'Apuesta tardía: %',result; END IF;
  PERFORM * FROM extensions.dblink_get_result('late') t(j jsonb);
  FOREACH st IN ARRAY ARRAY['recovery_pending','resumed','manual_review'] LOOP
    PERFORM extensions.dblink_exec('incident',format('UPDATE public.game_recovery_incidents SET status=%L WHERE game_id=(SELECT g FROM fence_test.ids)',st));
    FOREACH k IN ARRAY ARRAY['bet','win','award','rake','refund','old_award'] LOOP
      SELECT j INTO result FROM extensions.dblink('late',format('SELECT fence_test.write_move(%L,%L)',k,st||k)) t(j jsonb);
      IF (result='{"blocked":true}' OR (k='old_award' AND result->>'error'='Partida no disponible para el escritor sin fence')) IS NOT TRUE
        THEN RAISE EXCEPTION 'No bloqueó %, %: %',st,k,result; END IF;
    END LOOP;
  END LOOP;
  -- No se puede omitir el identificador para eludir el bloqueo.
  FOR k IN SELECT unnest(ARRAY['bet','win','award','rake','refund']) LOOP
    SELECT j INTO result FROM extensions.dblink('late',format('SELECT fence_test.write_move(%L,%L,true)',k,'sin-id-'||k)) t(j jsonb);
    IF result IS DISTINCT FROM '{"blocked":true}' THEN RAISE EXCEPTION 'Aceptó % sin partida',k; END IF;
  END LOOP;
  SELECT j INTO result FROM extensions.dblink('late',$q$SELECT fence_test.write_move('bet','prev-bet')$q$) t(j jsonb);
  IF result->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Se perdió el recibo'; END IF;
  IF EXISTS(TABLE money EXCEPT TABLE before_fence) THEN RAISE EXCEPTION 'Se alteró el ledger o el saldo'; END IF;
  PERFORM extensions.dblink_disconnect('late'); PERFORM extensions.dblink_disconnect('incident');
END $$;

-- Orden inverso: la apuesta que ya está dentro confirma antes del incidente.
-- Su reintento lee el recibo sin un segundo débito.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  u uuid; g uuid:=gen_random_uuid(); q text; j jsonb; writer int; opener int; stop_at timestamptz; old_balance bigint;
BEGIN
  SELECT i.u INTO u FROM fence_test.ids i;
  PERFORM extensions.dblink_connect('writer',conn); PERFORM extensions.dblink_connect('opener',conn);
  PERFORM extensions.dblink_exec('opener',format('INSERT INTO public.games(id,table_id,status) SELECT %L,t,''in_progress'' FROM fence_test.ids',g));
  PERFORM extensions.dblink_exec('writer','SET ROLE service_role');
  SELECT p INTO writer FROM extensions.dblink('writer','SELECT pg_backend_pid()') t(p int);
  SELECT p INTO opener FROM extensions.dblink('opener','SELECT pg_backend_pid()') t(p int);
  SELECT balance_cents INTO STRICT old_balance FROM public.wallets WHERE user_id=u;
  q:=format('SELECT public.process_ledger_entry(%L,10000,''bet'',''debit'',%L,NULL,NULL,''previa-inversa'')',u,g);
  PERFORM extensions.dblink_exec('writer','BEGIN');
  SELECT x INTO j FROM extensions.dblink('writer',q) t(x jsonb);
  IF j->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta previa rechazada'; END IF;
  PERFORM extensions.dblink_send_query('opener',format('INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code)
    VALUES(%L,''mesa-b'',clock_timestamp()+interval ''2 minutes'',''process_restart'') RETURNING game_id',g));
  stop_at:=clock_timestamp()+interval '3 seconds';
  WHILE NOT writer=ANY(pg_blocking_pids(opener)) LOOP
    IF extensions.dblink_is_busy('opener')=0 OR clock_timestamp()>stop_at THEN RAISE EXCEPTION 'El incidente adelantó a la apuesta'; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('writer','COMMIT');
  PERFORM * FROM extensions.dblink_get_result('opener') t(id uuid);
  SELECT x INTO j FROM extensions.dblink('writer',q) t(x jsonb);
  IF j->>'idempotent' IS DISTINCT FROM 'true' OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=u)<>old_balance-10000
    THEN RAISE EXCEPTION 'No se conservó exactamente un débito'; END IF;
  PERFORM extensions.dblink_disconnect('writer'); PERFORM extensions.dblink_disconnect('opener');
END $$;

-- El overload histórico toca la misma wallet que process_ledger_entry.
-- Si no toma primero el lock de usuario, una apuesta puede calcular un saldo
-- anterior al premio y sobrescribirlo tras esperar a la fila de la wallet.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  u uuid; g uuid:=gen_random_uuid(); a int; b int; stop_at timestamptz; j jsonb; bal bigint;
BEGIN
  SELECT i.u INTO u FROM fence_test.ids i;
  SELECT balance_cents INTO STRICT bal FROM public.wallets WHERE user_id=u;
  PERFORM extensions.dblink_connect('legacy',conn); PERFORM extensions.dblink_connect('bet',conn);
  PERFORM extensions.dblink_exec('legacy',format('INSERT INTO public.games(id,table_id,status) SELECT %L,t,''in_progress'' FROM fence_test.ids',g));
  PERFORM extensions.dblink_exec('legacy','SET ROLE service_role'); PERFORM extensions.dblink_exec('bet','SET ROLE service_role');
  SELECT p INTO a FROM extensions.dblink('legacy','SELECT pg_backend_pid()') t(p int);
  SELECT p INTO b FROM extensions.dblink('bet','SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('legacy','BEGIN');
  SELECT x INTO j FROM extensions.dblink('legacy',format('SELECT public.award_pot(%L,9500::bigint,500::bigint,%L)',u,g)) t(x jsonb);
  IF j->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio previo falló'; END IF;
  PERFORM extensions.dblink_send_query('bet',format('SELECT public.process_ledger_entry(%L,10000,''bet'',''debit'',%L,NULL,NULL,''otra-apuesta'')',u,g));
  stop_at:=clock_timestamp()+interval '3 seconds';
  WHILE NOT a=ANY(pg_blocking_pids(b)) LOOP
    IF extensions.dblink_is_busy('bet')=0 OR clock_timestamp()>stop_at THEN RAISE EXCEPTION 'Sin contención en wallet'; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('legacy','COMMIT');
  SELECT x INTO j FROM extensions.dblink_get_result('bet') t(x jsonb);
  IF j->>'success' IS DISTINCT FROM 'true' OR (SELECT balance_cents FROM public.wallets WHERE user_id=u)<>bal+9500-10000 OR
    (SELECT balance_cents FROM public.wallets WHERE user_id=u)<>(SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger WHERE user_id=u)
    THEN RAISE EXCEPTION 'La apuesta perdió el premio concurrente'; END IF;
  PERFORM extensions.dblink_disconnect('legacy'); PERFORM extensions.dblink_disconnect('bet');
END $$;

-- Tres partidas, una sola recarga: cobrar el prefijo sano, retener desde la
-- primera deuda en revisión, aunque el saldo alcance para todas.
DO $$ DECLARE i fence_test.ids%ROWTYPE; creditor uuid:=gen_random_uuid(); games uuid[]:='{}'; g uuid;
  n int; receipt uuid; op uuid:=gen_random_uuid(); j jsonb; bal bigint; cnt int;
BEGIN
  SELECT * INTO STRICT i FROM fence_test.ids;
  SELECT balance_cents INTO STRICT bal FROM public.wallets WHERE user_id=i.u;
  INSERT INTO auth.users(id,email) VALUES(creditor,'acreedor@test.invalid');
  INSERT INTO public.profiles(id,username) VALUES(creditor,'fence_creditor');
  PERFORM public.process_ledger_entry(creditor,100000,'deposit','credit');
  FOR n IN 1..3 LOOP
    g:=gen_random_uuid(); receipt:=gen_random_uuid(); games:=array_append(games,g);
    INSERT INTO public.games(id,table_id,status) VALUES(g,i.t,'in_progress');
    INSERT INTO public.pique_restart_settlements(operation_id,game_id,round_no,winner_id,refund_cents,banda_total_cents,pending_total_cents,payload)
      VALUES(receipt,g,1,creditor,10000,0,50000,'{}');
    INSERT INTO public.pique_banda_debts(operation_id,game_id,round_no,payer_id,creditor_id,owed_cents,charged_cents,pending_cents)
      VALUES(receipt,g,1,i.u,creditor,50000,0,50000);
  END LOOP;
  INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code)
    VALUES(games[2],'mixta',now()+interval '2 minutes','process_restart');
  SELECT count(*) INTO cnt FROM public.ledger;
  j:=public.collect_pique_banda_debts(i.u,op);
  IF j->>'success' IS DISTINCT FROM 'true' OR j->>'remaining_cents' IS DISTINCT FROM '100000'
    OR jsonb_array_length(j->'collected')<>1 OR j#>>'{collected,0,game_id}' IS DISTINCT FROM games[1]::text
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.u)<>bal-50000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=creditor)<>150000
    THEN RAISE EXCEPTION 'Se perdió el prefijo sano o se saltó la deuda bloqueada: %',j; END IF;
  IF public.collect_pique_banda_debts(i.u,op)->>'idempotent' IS DISTINCT FROM 'true'
    OR public.collect_pique_banda_debts(i.u,gen_random_uuid())->>'remaining_cents' IS DISTINCT FROM '100000'
    OR (SELECT count(*) FROM public.ledger)<>cnt+2 THEN RAISE EXCEPTION 'El reintento alteró dinero'; END IF;
END $$;
