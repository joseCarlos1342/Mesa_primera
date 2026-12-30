-- Solo rehearse19.py: clona el esquema real en un PG desechable sin TCP.
-- dblink necesita commits visibles entre backends; no ejecutar sobre una BD compartida.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'nextturn_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado'; END IF;
  IF to_regprocedure('public.record_recovery_next_turn(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Falta RPC de siguiente turno'; END IF;
END $$;
SET statement_timeout = '15s';
CREATE EXTENSION dblink WITH SCHEMA extensions;
SET search_path = public, extensions;
CREATE SCHEMA turn_test;
GRANT USAGE ON SCHEMA turn_test TO service_role;
CREATE FUNCTION turn_test.users() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT ARRAY['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002']::uuid[] $$;
CREATE FUNCTION turn_test.snapshot(v int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('version',1,'currentGameId','00000000-0000-0000-0000-000000000019',
    'deck','["03-O"]'::jsonb,'rosterUserIds',turn_test.users(),'seatOrder','["old-a","old-b"]'::jsonb,
    'players',(SELECT jsonb_agg(jsonb_build_object('sessionId',s,'publicState',jsonb_build_object('id',s,'hasActed',v>=9 AND n=1),
      'serverState',jsonb_build_object('supabaseUserId',(turn_test.users())[n])) ORDER BY n) FROM (VALUES (1,'old-a'),(2,'old-b')) p(n,s)),
    'gameState',jsonb_build_object('phase','APUESTA_4_CARTAS','turnPlayerId',CASE WHEN v%2=0 THEN 'old-a' ELSE 'old-b' END),
    'runtime',jsonb_build_object('currentTimeline','[{"event":"start"}]'::jsonb || COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'event','action','phase','APUESTA_4_CARTAS','action','paso','player',CASE WHEN n%2=1 THEN 'old-a' ELSE 'old-b' END,
       'time',n) ORDER BY n) FROM generate_series(9,v) n),'[]'::jsonb))) $$;
CREATE FUNCTION turn_test.save(v int, s jsonb, base_hash text DEFAULT NULL, h text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.record_recovery_next_turn('00000000-0000-0000-0000-000000000019','recovered',
    '00000000-0000-0000-0000-000000000003',2,v,coalesce(base_hash,repeat(to_hex(v),64)),
    coalesce(h,repeat(to_hex(v+1),64)),s,turn_test.users()) $$;
CREATE FUNCTION turn_test.expect(result jsonb, expected jsonb, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF result IS DISTINCT FROM expected THEN RAISE EXCEPTION '%: %, esperado %',label,result,expected; END IF; END $$;

DO $$ DECLARE u uuid; g uuid := '00000000-0000-0000-0000-000000000019'; o uuid := '00000000-0000-0000-0000-000000000003'; t uuid:=gen_random_uuid(); BEGIN
  FOREACH u IN ARRAY turn_test.users() LOOP
    INSERT INTO auth.users(id,email) VALUES(u,u||'@test.invalid');
    INSERT INTO public.profiles(id,username) VALUES(u,'test_'||right(u::text,3));
    PERFORM public.process_ledger_entry(u,1000000,'deposit','credit');
  END LOOP;
  INSERT INTO public.tables(id,name,game_type,table_category,max_players) VALUES(t,'Turno','primera','custom',3);
  INSERT INTO public.games(id,table_id,status) VALUES(g,t,'in_progress');
  INSERT INTO public.game_recovery_checkpoints(game_id,room_id,checkpoint_version,state_hash,private_state,roster_user_ids)
    VALUES(g,'original',7,repeat('7',64),turn_test.snapshot(8),turn_test.users());
  INSERT INTO public.game_recovery_incidents(game_id,room_id,cause_code,detected_at,recovery_deadline_at,recovered_room_id,
    recovered_room_owner_id,recovered_room_fence,recovered_room_lease_expires_at,recovery_claim_owner_id,recovery_claim_fence,recovery_claim_expires_at)
    VALUES(g,'original','test',now()-interval '1 minute',now()+interval '5 minutes','recovered',o,2,now()+interval '5 minutes',o,2,now()+interval '5 minutes');
  PERFORM turn_test.expect(public.record_recovery_roster_checkpoint(g,'recovered',o,2,7,repeat('8',64),turn_test.snapshot(8),turn_test.users(),repeat('7',64)),
    '{"saved":true,"checkpoint_version":8}','recibo de roster');
  PERFORM turn_test.expect(turn_test.save(8,turn_test.snapshot(9)),'{"saved":false}','incidente pendiente');
  PERFORM turn_test.expect(public.resolve_game_recovery_incident(g,'recovered',o,2),'{"success":true,"updated":true}','resolve real');
END $$;
CREATE TEMP VIEW protected_state AS SELECT
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) AS ledger,
  (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) AS wallets,
  (SELECT to_jsonb(b) FROM public.game_recovery_checkpoints b) AS legacy,
  (SELECT to_jsonb(r) FROM public.game_recovery_roster_checkpoints r) AS roster;
CREATE TEMP TABLE before_turn AS SELECT * FROM protected_state;

DO $$ DECLARE r text; sig text := 'public.record_recovery_next_turn(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[])'; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(r,sig,'EXECUTE') IS DISTINCT FROM (r='service_role') OR
      has_table_privilege(r,'public.game_recovery_turn_checkpoints','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'ACL de evidencia incorrecta: %',r; END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.game_recovery_turn_checkpoints'::regclass) OR
     EXISTS (SELECT FROM pg_publication_tables WHERE schemaname='public' AND tablename='game_recovery_turn_checkpoints') THEN
    RAISE EXCEPTION 'Evidencia no privada'; END IF;
END $$;
BEGIN;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","app_metadata":{"role":"admin"}}';
DO $$ BEGIN
  BEGIN PERFORM private_state FROM public.game_recovery_turn_checkpoints; RAISE EXCEPTION 'Admin pudo leer';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

DO $$ DECLARE s jsonb:=turn_test.snapshot(9); bad jsonb; denied jsonb:='{"saved":false}'; BEGIN
  FOREACH bad IN ARRAY ARRAY[
    NULL::jsonb, s-'version', s-'currentGameId', s-'deck',s-'runtime',s-'rosterUserIds',
    jsonb_set(s,'{seatOrder}','["old-b","old-a"]'), jsonb_set(s,'{seatOrder}','["old-a","old-a"]'),
    jsonb_set(s,'{players,0,serverState,supabaseUserId}',s#>'{players,1,serverState,supabaseUserId}'),
    jsonb_set(jsonb_set(s,'{players,0,serverState,supabaseUserId}',s#>'{players,1,serverState,supabaseUserId}'),
       '{players,1,serverState,supabaseUserId}',s#>'{players,0,serverState,supabaseUserId}'),
    jsonb_set(s,'{players,1,publicState,id}','"other"'), replace(s::text,'old-b','other')::jsonb,
    jsonb_set(s,'{gameState,turnPlayerId}','"old-a"'),jsonb_set(s,'{gameState,turnPlayerId}','"outsider"'),
    jsonb_set(s,'{gameState,phase}','"SHOWDOWN"'),jsonb_set(s,'{runtime,currentTimeline}','{}'),
    jsonb_set(s,'{runtime,currentTimeline}',turn_test.snapshot(8)#>'{runtime,currentTimeline}'),
    jsonb_set(s,'{runtime,currentTimeline,0,event}','"rewritten"'),jsonb_set(s,'{runtime,currentTimeline,1}','null'),
    jsonb_set(s,'{runtime,currentTimeline,2}','null'),
    jsonb_set(s,'{runtime,currentTimeline,1,action}','"inexistente"'),jsonb_set(s,'{runtime,currentTimeline,1,player}','"old-b"')
  ] LOOP PERFORM turn_test.expect(turn_test.save(8,bad),denied,'snapshot inválido '||bad::text); END LOOP;
  PERFORM turn_test.expect(turn_test.save(7,s),denied,'base legacy');
  PERFORM turn_test.expect(turn_test.save(9,s),denied,'salto');
  PERFORM turn_test.expect(turn_test.save(8,s,repeat('e',64)),denied,'hash base');
  PERFORM turn_test.expect(turn_test.save(8,s,NULL,repeat('8',64)),denied,'hash sin cambio');
END $$;

-- Condiciones independientes: una combinación del resto válida no debe bastar.
DO $$ DECLARE change text; BEGIN
  FOREACH change IN ARRAY ARRAY['resolution_reason=NULL','resolved_at=NULL','room_id=''other''',
    'recovered_room_id=''other''','recovered_room_owner_id=gen_random_uuid()','recovered_room_fence=3',
    'recovery_claim_owner_id=gen_random_uuid()','recovery_claim_fence=3', 'recovery_claim_expires_at=NULL',
    'recovered_room_lease_expires_at=clock_timestamp()', 'recovery_deadline_at=clock_timestamp()'] LOOP
    BEGIN
      EXECUTE 'UPDATE public.game_recovery_incidents SET '||change;
      PERFORM turn_test.expect(turn_test.save(8,turn_test.snapshot(9)),'{"saved":false}',change);
      RAISE SQLSTATE 'ZX001'; -- deshacer solo la mutación de este caso
    EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
  END LOOP;
END $$;
BEGIN;
-- Simular una mano ya cerrada sin autorizar un cierre directo de un
-- incidente reanudado. Restaurar el estado del incidente antes de probar.
UPDATE public.game_recovery_incidents SET status='manual_review';
UPDATE public.games SET status='finished';
UPDATE public.game_recovery_incidents SET status='resumed';
SELECT turn_test.expect(turn_test.save(8,turn_test.snapshot(9)),'{"saved":false}','partida terminada');
ROLLBACK;

-- Dos sesiones reales escriben el mismo sucesor antes de que A confirme.
-- Se observa el bloqueo exacto, sin dar por buena una espera por tiempo fijo.
CREATE FUNCTION turn_test.wait_for_lock(holder int, waiter int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE timeout_at timestamptz:=clock_timestamp()+interval '3 seconds'; BEGIN
  WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
    IF clock_timestamp()>timeout_at THEN RAISE EXCEPTION 'No se observó la contención'; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
END $$;
DO $$ DECLARE conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  a int; b int; res jsonb; expected jsonb; v int; q text; BEGIN
  PERFORM dblink_connect('a',conn); PERFORM dblink_connect('b',conn);
  SELECT pid INTO a FROM dblink('a','SELECT pg_backend_pid()') t(pid int);
  SELECT pid INTO b FROM dblink('b','SELECT pg_backend_pid()') t(pid int);
  PERFORM dblink_exec('a','SET ROLE service_role'); PERFORM dblink_exec('b','SET ROLE service_role');
  FOR v IN 8..9 LOOP
    q:=format('SELECT turn_test.save(%s,turn_test.snapshot(%s))',v,v+1);
    expected:=jsonb_build_object('saved',true,'checkpoint_version',v+1);
    PERFORM dblink_exec('a','BEGIN');
    SELECT r INTO res FROM dblink('a',q) t(r jsonb); PERFORM turn_test.expect(res,expected,'writer A');
    IF v=9 THEN q:='SELECT turn_test.save(9,turn_test.snapshot(10)||''{"conflict":true}'')'; expected:='{"saved":false}'; END IF;
    PERFORM dblink_send_query('b',q); PERFORM turn_test.wait_for_lock(a,b); PERFORM dblink_exec('a','COMMIT');
    SELECT r INTO res FROM dblink_get_result('b') t(r jsonb); PERFORM turn_test.expect(res,expected,'writer B');
    PERFORM * FROM dblink_get_result('b') t(r jsonb);
  END LOOP;
  SELECT r INTO res FROM dblink('b',$q$SELECT turn_test.save(10,turn_test.snapshot(11),repeat('8',64))$q$) t(r jsonb);
  PERFORM turn_test.expect(res,'{"saved":false}','hash del roster ya no es la base');
  SELECT r INTO res FROM dblink('b','SELECT turn_test.save(8,turn_test.snapshot(9))') t(r jsonb);
  PERFORM turn_test.expect(res,'{"saved":true,"checkpoint_version":9}','reintento histórico idéntico');
  IF EXISTS(SELECT FROM dblink('b','SELECT game_id FROM public.load_pending_game_recovery_checkpoints_v2()') t(g uuid)) THEN
    RAISE EXCEPTION 'El turno reabrió discovery'; END IF;
  -- Tanto el reintento como la siguiente inserción caducan DURANTE la espera.
  PERFORM dblink_exec('a','RESET ROLE');
  FOR v IN 9..10 LOOP
    PERFORM dblink_exec('a','BEGIN');
    PERFORM dblink_exec('a',$u$UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=clock_timestamp()+interval '1 second'$u$);
    PERFORM dblink_send_query('b',format('SELECT turn_test.save(%s,turn_test.snapshot(%s))',v,v+1));
    PERFORM turn_test.wait_for_lock(a,b);
    PERFORM * FROM dblink('a','SELECT pg_sleep_until(recovery_claim_expires_at) FROM public.game_recovery_incidents') t(s text);
    PERFORM dblink_exec('a','COMMIT');
    SELECT r INTO res FROM dblink_get_result('b') t(r jsonb); PERFORM turn_test.expect(res,'{"saved":false}','fence vencido tras lock');
    PERFORM * FROM dblink_get_result('b') t(r jsonb);
  END LOOP;
  PERFORM dblink_disconnect('a'); PERFORM dblink_disconnect('b');
END $$;
DO $$ BEGIN
  IF (SELECT array_agg(checkpoint_version ORDER BY checkpoint_version) FROM public.game_recovery_turn_checkpoints) IS DISTINCT FROM ARRAY[9,10]::bigint[]
    OR EXISTS(SELECT FROM public.game_recovery_turn_checkpoints WHERE private_state IS DISTINCT FROM turn_test.snapshot(checkpoint_version::int))
    OR EXISTS(TABLE protected_state EXCEPT TABLE before_turn) OR NOT EXISTS(SELECT FROM public.ledger) THEN
    RAISE EXCEPTION 'Cambió el ledger, saldos, checkpoints anteriores o la cadena confirmada'; END IF;
END $$;
