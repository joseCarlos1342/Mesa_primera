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
-- La firma anterior liquida toda la mano. Comprobarla en una transacción
-- separada para no mezclar su pago con los premios individuales del control.
BEGIN;
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF fence_test.write_move('old_award','compat')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'La firma antigua no opera en una mesa sin incidente'; END IF;
END $$;
ROLLBACK;
-- Control positivo con rake: un test que bloqueara siempre no podría pasar.
SET ROLE service_role;
DO $$ BEGIN
  IF fence_test.write_move('bet','prev-bet')->>'success' IS DISTINCT FROM 'true'
    OR fence_test.write_move('award','prev-award')->>'success' IS DISTINCT FROM 'true'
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

-- Cuatro cartas: una devolución en vuelo y su reintento con la misma
-- referencia no pueden devolver dos veces el exceso.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  u uuid; g uuid:=gen_random_uuid(); refund_ref text:='uncalled-'||g; q text;
  j jsonb; receipt jsonb; a int; b int; stop_at timestamptz; balance_before bigint;
BEGIN
  SELECT i.u INTO STRICT u FROM fence_test.ids i;
  SELECT balance_cents INTO STRICT balance_before FROM public.wallets WHERE user_id=u;
  PERFORM extensions.dblink_connect('refund_a',conn);
  PERFORM extensions.dblink_connect('refund_b',conn);
  PERFORM extensions.dblink_exec('refund_a',format('INSERT INTO public.games(id,table_id,status) SELECT %L,t,''in_progress'' FROM fence_test.ids',g));
  PERFORM extensions.dblink_exec('refund_a','SET ROLE service_role');
  PERFORM extensions.dblink_exec('refund_b','SET ROLE service_role');
  SELECT x INTO j FROM extensions.dblink('refund_a',format(
    'SELECT public.process_ledger_entry(%L,900,''bet'',''debit'',%L,NULL,''Apuesta en mesa (APUESTA_4_CARTAS)'',''apuesta-cuatro'')',u,g)) t(x jsonb);
  IF j->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta del fixture rechazada'; END IF;
  SELECT p INTO a FROM extensions.dblink('refund_a','SELECT pg_backend_pid()') t(p int);
  SELECT p INTO b FROM extensions.dblink('refund_b','SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('refund_a','BEGIN');
  q:=format('SELECT public.process_ledger_entry(%L,400,''refund'',''credit'',%L,NULL,''Apuesta no igualada'',%L)',u,g,refund_ref);
  SELECT x INTO receipt FROM extensions.dblink('refund_a',q) t(x jsonb);
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Devolución del fixture rechazada'; END IF;
  PERFORM extensions.dblink_send_query('refund_b',q);
  stop_at:=clock_timestamp()+interval '3 seconds';
  WHILE NOT a=ANY(pg_blocking_pids(b)) LOOP
    IF extensions.dblink_is_busy('refund_b')=0 OR clock_timestamp()>stop_at THEN RAISE EXCEPTION 'El segundo reembolso no esperó al primero'; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('refund_a','COMMIT');
  SELECT x INTO j FROM extensions.dblink_get_result('refund_b') t(x jsonb);
  IF j->>'idempotent' IS DISTINCT FROM 'true'
    OR j->>'ledger_id' IS DISTINCT FROM receipt->>'ledger_id'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND type='refund') <> 1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) <> balance_before - 500
    THEN RAISE EXCEPTION 'Recibo de reembolso duplicado o saldo incorrecto: %',j; END IF;
  PERFORM extensions.dblink_disconnect('refund_b');
  PERFORM extensions.dblink_disconnect('refund_a');
END $$;

-- Guerra y Cánticos devuelven con un asiento inverso. Guerra de Juego
-- conserva el aporte efectivamente cubierto.
DO $$ DECLARE i fence_test.ids%ROWTYPE; phase text; g uuid; op text;
  debit jsonb; credit jsonb; retry jsonb; previous bigint; refund int;
BEGIN
  SELECT * INTO STRICT i FROM fence_test.ids;
  FOREACH phase IN ARRAY ARRAY['GUERRA', 'CANTICOS', 'GUERRA_JUEGO', 'GUERRA_LATERAL'] LOOP
    SELECT balance_cents INTO STRICT previous FROM public.wallets WHERE user_id=i.u;
    g:=gen_random_uuid();
    INSERT INTO public.games(id,table_id,status) VALUES(g,i.t,'in_progress');
    op:='bet-'||g||'-'||phase;
    debit:=public.process_ledger_entry(i.u,900,'bet','debit',g,NULL,'Apuesta en mesa ('||phase||')',
      op,NULL,NULL,jsonb_build_object('phase',phase));
    retry:=public.process_ledger_entry(i.u,900,'bet','debit',g,NULL,'Apuesta en mesa ('||phase||')',
      op,NULL,NULL,jsonb_build_object('phase',phase));
    IF debit->>'success' IS DISTINCT FROM 'true' OR debit->>'ledger_id' IS NULL
      OR (debit->>'balance_after')::bigint IS DISTINCT FROM previous-900
      OR (debit->>'balance_before')::bigint IS DISTINCT FROM previous
      OR retry->>'idempotent' IS DISTINCT FROM 'true'
      OR retry->>'ledger_id' IS DISTINCT FROM debit->>'ledger_id'
      THEN RAISE EXCEPTION 'Débito sin recibo estable en %: % / %',phase,debit,retry; END IF;
    retry:=public.process_ledger_entry(i.u,901,'bet','debit',g,NULL,'Apuesta en mesa ('||phase||')',
      op,NULL,NULL,jsonb_build_object('phase',phase));
    IF retry->>'error' IS DISTINCT FROM 'La referencia ya pertenece a otra operación'
      THEN RAISE EXCEPTION 'Referencia reutilizada con otro importe en %: %',phase,retry; END IF;
    refund:=CASE WHEN phase='GUERRA_JUEGO' THEN 0 ELSE 900 END;
    IF refund>0 THEN
      op:='uncalled-'||g||'-'||phase;
      credit:=public.process_ledger_entry(i.u,refund,'refund','credit',g,NULL,'Apuesta no igualada',op);
      retry:=public.process_ledger_entry(i.u,refund,'refund','credit',g,NULL,'Apuesta no igualada',op);
      IF credit->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
        OR credit->>'ledger_id' IS DISTINCT FROM retry->>'ledger_id'
        THEN RAISE EXCEPTION 'Reverso sin recibo estable en %: % / %',phase,credit,retry; END IF;
    END IF;
    IF (SELECT count(*) FROM public.ledger WHERE game_id=g) <> (CASE WHEN refund>0 THEN 2 ELSE 1 END)
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.u) IS DISTINCT FROM previous-900+refund
      THEN RAISE EXCEPTION 'No concilia ledger/wallet de %',phase; END IF;
  END LOOP;
END $$;

-- H2: principal de 300.000, lateral de 400.000 y reverso de la subida
-- no igualada. Repetir la liquidación no duplica ni el premio ni el rake.
DO $$ DECLARE
  u uuid; users uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  aportes int[] := ARRAY[100000,300000,300000]; g uuid:=gen_random_uuid(); i int;
  ref text; first_receipt jsonb; retry jsonb; snapshot jsonb; absent jsonb;
BEGIN
  INSERT INTO public.games(id,table_id,status) VALUES(g,(SELECT t FROM fence_test.ids),'in_progress');
  FOR i IN 1..3 LOOP
    u:=users[i];
    INSERT INTO auth.users(id,email) VALUES(u,'h2-'||i||'@test.invalid');
    INSERT INTO public.profiles(id,username) VALUES(u,'fence_h2_'||i);
    IF public.process_ledger_entry(u,aportes[i]+CASE WHEN i=1 THEN 0 ELSE 700000 END,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
      OR public.process_ledger_entry(u,aportes[i],'bet','debit',g,NULL,'Aporte H2','base-h2-'||g||'-'||i)->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'No se pudo sembrar H2 %',i; END IF;
  END LOOP;
  IF public.process_ledger_entry(users[3],100000,'bet','debit',g,NULL,'Subida lateral','extra-h2-'||g)->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Subida rechazada en H2'; END IF;
  ref:='uncalled-'||g||'-GUERRA_LATERAL';
  first_receipt:=public.process_ledger_entry(users[3],100000,'refund','credit',g,NULL,'Apuesta no igualada',ref);
  retry:=public.process_ledger_entry(users[3],100000,'refund','credit',g,NULL,'Apuesta no igualada',ref);
  IF first_receipt->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
    OR first_receipt->>'ledger_id' IS DISTINCT FROM retry->>'ledger_id'
    THEN RAISE EXCEPTION 'Reverso duplicado o no confirmado en H2'; END IF;
  -- ID-22: el diagnóstico identifica el neto de una cuenta fuera del roster,
  -- pero no certifica una liquidación ni escribe asientos.
  absent:=public.verify_game_recovery_financials(g,jsonb_build_object('pot_cents',700000,'players',jsonb_build_array(
    jsonb_build_object('user_id',users[1],'chips',0,'contributed_cents',100000),
    jsonb_build_object('user_id',users[2],'chips',700000,'contributed_cents',300000))));
  IF absent->>'verified' IS DISTINCT FROM 'false'
    OR NOT COALESCE(absent->'mismatches' @> jsonb_build_array(jsonb_build_object(
      'user_id',users[3],'reason','unlisted_contribution','ledger',300000)),false)
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 5
    THEN RAISE EXCEPTION 'Diagnóstico incorrecto del aporte sin asiento: %',absent; END IF;
  snapshot:=jsonb_build_object('gameState',jsonb_build_object('phase','GUERRA_LATERAL'),'declarationLateral',
    jsonb_build_object('settlement',jsonb_build_array(
      jsonb_build_object('userId',users[1],'operationId','h2-'||g||'-principal-'||users[1],'payout',290000,'rake',10000),
      jsonb_build_object('userId',users[2],'operationId','h2-'||g||'-lateral-'||users[2],'payout',390000,'rake',10000))));
  IF public.save_game_recovery_checkpoint(g,'h2-local',1,'h2-local',snapshot,users)->>'saved' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'No se guardó intención privada en H2'; END IF;
  FOR i IN 1..2 LOOP
    ref:=snapshot #>> ARRAY['declarationLateral','settlement',(i-1)::text,'operationId'];
    first_receipt:=public.award_pot(users[i],CASE WHEN i=1 THEN 290000 ELSE 390000 END,
      CASE WHEN i=1 THEN 10000 ELSE 10000 END,g,NULL,jsonb_build_object('operation_id',ref));
    retry:=public.award_pot(users[i],CASE WHEN i=1 THEN 290000 ELSE 390000 END,
      CASE WHEN i=1 THEN 10000 ELSE 10000 END,g,NULL,jsonb_build_object('operation_id',ref));
    IF first_receipt->>'success' IS DISTINCT FROM 'true' OR retry->>'success' IS DISTINCT FROM 'true'
      OR first_receipt#>>'{win_result,ledger_id}' IS NULL
      OR first_receipt#>>'{rake_result,ledger_id}' IS NULL
      OR (first_receipt#>>'{win_result,balance_after}')::bigint - (first_receipt#>>'{win_result,balance_before}')::bigint
          IS DISTINCT FROM (CASE WHEN i=1 THEN 300000 ELSE 400000 END)
      OR (first_receipt#>>'{rake_result,balance_before}')::bigint - (first_receipt#>>'{rake_result,balance_after}')::bigint
          IS DISTINCT FROM 10000
      OR first_receipt#>>'{win_result,ledger_id}' IS DISTINCT FROM retry#>>'{win_result,ledger_id}'
      OR first_receipt#>>'{rake_result,ledger_id}' IS DISTINCT FROM retry#>>'{rake_result,ledger_id}'
      THEN RAISE EXCEPTION 'Recibos no idempotentes de los dos pozos: % / %',first_receipt,retry; END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 9
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=users[1]) IS DISTINCT FROM 290000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=users[2]) IS DISTINCT FROM 1090000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=users[3]) IS DISTINCT FROM 700000
    OR (SELECT sum(amount_cents) FROM public.ledger WHERE game_id=g AND type='rake') IS DISTINCT FROM 20000
    THEN RAISE EXCEPTION 'Los dos pozos no concilian en H2'; END IF;
END $$;

-- ID-23: 400.000 + 200.000 de pique integrado en el principal; un lateral
-- de 300.000 empatado y otro de 200.000. Misma distribución que el oráculo del motor.
DO $$ DECLARE
  g uuid:=gen_random_uuid(); u uuid; i int;
  users uuid[]:=ARRAY[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  main int[]:=ARRAY[100000,200000,300000,300000];
  pique int[]:=ARRAY[100000,100000,0,0];
  net int[]:=ARRAY[580000,147500,342500,0];
  rake int[]:=ARRAY[20000,2500,7500,0];
  ref text; prize jsonb; retry jsonb; initial int;
BEGIN
  INSERT INTO public.games(id,table_id,status) VALUES(g,(SELECT t FROM fence_test.ids),'in_progress');
  FOR i IN 1..4 LOOP
    u:=users[i];
    INSERT INTO auth.users(id,email) VALUES(u,'id23-'||i||'@test.invalid');
    INSERT INTO public.profiles(id,username) VALUES(u,'fence_id23_'||i);
    initial:=main[i]+pique[i]+CASE WHEN i>2 THEN 700000 ELSE 0 END;
    IF public.process_ledger_entry(u,initial,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
      OR public.process_ledger_entry(u,main[i],'bet','debit',g,NULL,'Principal','id23-main-'||i||'-'||g)->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'No se pudo registrar el aporte % en ID-23',i; END IF;
    IF pique[i]>0 AND public.process_ledger_entry(u,pique[i],'bet','debit',g,NULL,'Pique','id23-pique-'||i||'-'||g)->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'No se pudo registrar el pique % en ID-23',i; END IF;
  END LOOP;
  FOR i IN 1..4 LOOP
    u:=users[i];
    IF net[i]>0 THEN
      ref:='showdown-'||g||'-'||u;
      prize:=public.award_pot(u,net[i],rake[i],g,NULL,jsonb_build_object('operation_id',ref));
      retry:=public.award_pot(u,net[i],rake[i],g,NULL,jsonb_build_object('operation_id',ref));
      IF prize->>'success' IS DISTINCT FROM 'true' OR retry->>'success' IS DISTINCT FROM 'true'
        OR prize#>>'{win_result,ledger_id}' IS DISTINCT FROM retry#>>'{win_result,ledger_id}'
        OR prize#>>'{rake_result,ledger_id}' IS DISTINCT FROM retry#>>'{rake_result,ledger_id}'
        THEN RAISE EXCEPTION 'Premio no idempotente en ID-23: % / %',prize,retry; END IF;
    END IF;
    IF (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM (net[i]+CASE WHEN i>2 THEN 700000 ELSE 0 END)
      THEN RAISE EXCEPTION 'Saldo no conciliado en ID-23: %',i; END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 12
    OR (SELECT sum(amount_cents) FROM public.ledger WHERE game_id=g AND type='rake') IS DISTINCT FROM 30000
    OR (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END)
        FROM public.ledger WHERE game_id=g) IS DISTINCT FROM -30000
    THEN RAISE EXCEPTION 'Bruto, premios y comisión no concilian en ID-23'; END IF;
END $$;

-- ID-24: el contrato no admite un premio cero/negativo ni el bruto fuera de INT;
-- el menor neto positivo sí concilia y su reintento devuelve los mismos recibos.
DO $$ DECLARE
  g uuid:=gen_random_uuid(); u uuid:=gen_random_uuid();
  v record; receipt jsonb; retry jsonb; ref text;
BEGIN
  INSERT INTO public.games(id,table_id,status) VALUES(g,(SELECT t FROM fence_test.ids),'in_progress');
  INSERT INTO auth.users(id,email) VALUES(u,'id24-prize@test.invalid');
  INSERT INTO public.profiles(id,username) VALUES(u,'fence_id24_prize');
  IF public.process_ledger_entry(u,200000,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(u,200000,'bet','debit',g,NULL,'Fondo ID-24','bet-id24-'||g)->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'No se pudo registrar el aporte de ID-24'; END IF;
  FOR v IN SELECT * FROM (VALUES (0,100),(-1,100),(1,-1),(0,0)) AS invalid(net,fee) LOOP
    receipt:=public.award_pot(u,v.net,v.fee,g,NULL,jsonb_build_object('operation_id','invalid-id24-'||g));
    IF NOT (receipt ? 'error') THEN RAISE EXCEPTION 'La RPC aceptó un premio inválido en ID-24: %',receipt; END IF;
  END LOOP;
  BEGIN
    -- El neto por sí cabe en INT, pero el bruto (neto + comisión) no: debe fallar dentro de la RPC.
    PERFORM public.award_pot(u,2_147_483_647::int,100,g,NULL,jsonb_build_object('operation_id','overflow-id24-'||g));
    RAISE EXCEPTION 'Se aceptó un bruto mayor que INT en ID-24';
  EXCEPTION WHEN numeric_value_out_of_range THEN NULL;
  END;
  IF (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM 0
    THEN RAISE EXCEPTION 'Los premios inválidos de ID-24 alteraron el ledger o el saldo'; END IF;

  ref:='minimal-net-id24-'||g;
  receipt:=public.award_pot(u,1,100,g,NULL,jsonb_build_object('operation_id',ref));
  retry:=public.award_pot(u,1,100,g,NULL,jsonb_build_object('operation_id',ref));
  IF receipt->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
    OR receipt#>>'{win_result,ledger_id}' IS DISTINCT FROM retry#>>'{win_result,ledger_id}'
    OR receipt#>>'{rake_result,ledger_id}' IS DISTINCT FROM retry#>>'{rake_result,ledger_id}'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g) <> 3
    OR (SELECT amount_cents FROM public.ledger WHERE game_id=g AND type='win') IS DISTINCT FROM 101
    OR (SELECT amount_cents FROM public.ledger WHERE game_id=g AND type='rake') IS DISTINCT FROM 100
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM 1
    THEN RAISE EXCEPTION 'El premio mínimo no concilia o duplica la comisión en ID-24: % / %',receipt,retry; END IF;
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

-- ID-27: dos conexiones liquidan el mismo premio (misma referencia y payload)
-- a la vez: un solo premio, una sola comisión y un solo saldo. Otro payload
-- con esa referencia se rechaza sin escribir.
CREATE TEMP TABLE id27_award AS
  SELECT gen_random_uuid() AS u, gen_random_uuid() AS g, 'id27-award-' || gen_random_uuid() AS ref;
DO $$ DECLARE i id27_award%ROWTYPE; BEGIN
  SELECT * INTO STRICT i FROM id27_award;
  INSERT INTO auth.users(id,email) VALUES(i.u,'id27-award@test.invalid');
  INSERT INTO public.profiles(id,username) VALUES(i.u,'fence_id27_award');
  INSERT INTO public.games(id,table_id,status) SELECT i.g,t,'in_progress' FROM fence_test.ids;
  IF public.process_ledger_entry(i.u,1000000,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Depósito ID-27 falló'; END IF;
END $$;
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  i id27_award%ROWTYPE; a int; b int; first_receipt jsonb; second jsonb; stop_at timestamptz; initial bigint;
BEGIN
  SELECT * INTO STRICT i FROM id27_award;
  SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=i.u;
  PERFORM extensions.dblink_connect('settle_a',conn);
  PERFORM extensions.dblink_connect('settle_b',conn);
  PERFORM extensions.dblink_exec('settle_a','SET ROLE service_role');
  PERFORM extensions.dblink_exec('settle_b','SET ROLE service_role');
  SELECT p INTO a FROM extensions.dblink('settle_a','SELECT pg_backend_pid()') t(p int);
  SELECT p INTO b FROM extensions.dblink('settle_b','SELECT pg_backend_pid()') t(p int);
  BEGIN
    PERFORM extensions.dblink_exec('settle_a','BEGIN');
    SELECT r INTO first_receipt FROM extensions.dblink('settle_a',format(
      'SELECT public.award_pot(%L,9500,500,%L,NULL,jsonb_build_object(''operation_id'',%L))',i.u,i.g,i.ref)) t(r jsonb);
    IF first_receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio inicial ID-27: %',first_receipt; END IF;
    PERFORM extensions.dblink_send_query('settle_b',format(
      'SELECT public.award_pot(%L,9500,500,%L,NULL,jsonb_build_object(''operation_id'',%L))',i.u,i.g,i.ref));
    stop_at:=clock_timestamp()+interval '3 seconds';
    WHILE NOT a=ANY(pg_blocking_pids(b)) LOOP
      IF extensions.dblink_is_busy('settle_b')=0 OR clock_timestamp()>stop_at THEN RAISE EXCEPTION 'El segundo premio no esperó al primero'; END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('settle_a','COMMIT');
    SELECT r INTO second FROM extensions.dblink_get_result('settle_b') t(r jsonb);
    IF second->>'success' IS DISTINCT FROM 'true' OR second->>'idempotent' IS DISTINCT FROM 'true'
      OR first_receipt#>>'{win_result,ledger_id}' IS DISTINCT FROM second#>>'{win_result,ledger_id}'
      OR first_receipt#>>'{rake_result,ledger_id}' IS DISTINCT FROM second#>>'{rake_result,ledger_id}'
      OR (SELECT count(*) FROM public.ledger WHERE game_id=i.g)<>2
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.u)<>initial+9500
      THEN RAISE EXCEPTION 'Premio o comisión duplicados: % / %',first_receipt,second; END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM extensions.dblink_exec('settle_a','ROLLBACK');
    PERFORM extensions.dblink_disconnect('settle_b');
    PERFORM extensions.dblink_disconnect('settle_a');
    RAISE;
  END;
  second:=public.award_pot(i.u,9400,500,i.g,NULL,jsonb_build_object('operation_id',i.ref));
  IF NOT (second ? 'error') OR (SELECT count(*) FROM public.ledger WHERE game_id=i.g)<>2
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.u)<>initial+9500
    THEN RAISE EXCEPTION 'Se aceptó otro payload con la misma referencia: %',second; END IF;
  PERFORM extensions.dblink_disconnect('settle_b');
  PERFORM extensions.dblink_disconnect('settle_a');
END $$;

-- ID-27: la liquidación del reinicio de pique es idempotente con la misma
-- referencia y rechaza otro payload con esa referencia.
DO $$ DECLARE
  i fence_test.ids%ROWTYPE; g uuid:=gen_random_uuid(); op uuid:=gen_random_uuid();
  first jsonb; retry jsonb; conflict jsonb; bal bigint;
BEGIN
  SELECT * INTO STRICT i FROM fence_test.ids;
  INSERT INTO public.games(id,table_id,status) VALUES(g,i.t,'in_progress');
  SELECT balance_cents INTO STRICT bal FROM public.wallets WHERE user_id=i.u;
  IF public.process_ledger_entry(i.u,500000,'bet','debit',g,NULL,'Apuesta en mesa (PIQUE)',
      'pique:'||g||':1:bet')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Apuesta de pique ID-27 rechazada'; END IF;
  first:=public.settle_pique_restart(op,g,1,i.u,500000,'[]'::jsonb,NULL);
  retry:=public.settle_pique_restart(op,g,1,i.u,500000,'[]'::jsonb,NULL);
  conflict:=public.settle_pique_restart(op,g,1,i.u,400000,'[]'::jsonb,NULL);
  IF first->>'success' IS DISTINCT FROM 'true' OR first->>'idempotent' IS DISTINCT FROM 'false'
    OR retry->>'idempotent' IS DISTINCT FROM 'true'
    OR conflict->>'error_code' IS DISTINCT FROM 'operation_conflict'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>2
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.u)<>bal
    THEN RAISE EXCEPTION 'Liquidación de pique no idempotente: % / % / %',first,retry,conflict; END IF;
END $$;
