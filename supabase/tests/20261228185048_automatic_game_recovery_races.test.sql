-- Dos motores detectan a la vez el vencimiento. La primera operación espera
-- una billetera para obligar al segundo a entrar antes del primer COMMIT.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'automatic_recovery_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon aislado de recuperación';
  END IF;
END $$;
SET statement_timeout='30s';
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
DO $$
DECLARE
  players uuid[] := ARRAY[gen_random_uuid(),gen_random_uuid()];
  player uuid;
  t uuid := gen_random_uuid();
  g uuid := gen_random_uuid();
  s jsonb;
BEGIN
  INSERT INTO public.tables(id,name,game_type,table_category,max_players) VALUES(t,'Prueba','primera','custom',3);
  INSERT INTO public.games(id,table_id,status) VALUES(g,t,'in_progress');
  FOREACH player IN ARRAY players LOOP
    INSERT INTO auth.users(id) VALUES(player);
    INSERT INTO public.profiles(id,username,role) VALUES(player,left(player::text,12),'player');
    PERFORM public.process_ledger_entry(player,100000,'deposit','credit');
    PERFORM public.process_ledger_entry(player,10000,'bet','debit',g);
  END LOOP;
  SELECT jsonb_build_object('recoveryProtocol',2,'version',1,'currentGameId',g,'rosterUserIds',players,
    'gameState',jsonb_build_object('phase','GUERRA','pot',20000,'piquePot',0),
    'runtime',jsonb_build_object('piqueContributions','[]'::jsonb),
    'players',jsonb_agg(jsonb_build_object('sessionId',u::text,
      'serverState',jsonb_build_object('supabaseUserId',u,'totalMainBet',10000),
      'publicState',jsonb_build_object('chips',90000))))
  INTO s FROM unnest(players) u;
  PERFORM public.save_game_recovery_checkpoint(g,'origen',1,repeat('a',64),s,players);
  PERFORM public.open_game_recovery_incident(g,'origen',now()-interval '121 seconds','process_restart');
  IF public.check_game_recovery(g,1,repeat('a',64)) IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'Sin evidencia inicial';
  END IF;
END $$;

DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  channel text;
  blocker integer;
  contender integer;
  deadline timestamptz;
  g uuid;
  receipt text;
BEGIN
  SELECT game_id INTO STRICT g FROM public.game_recovery_incidents;
  PERFORM extensions.dblink_connect('wallet',conn);
  PERFORM extensions.dblink_exec('wallet','BEGIN');
  SELECT pid INTO blocker FROM extensions.dblink('wallet',
    'SELECT pg_backend_pid() FROM public.wallets ORDER BY user_id LIMIT 1 FOR UPDATE') AS t(pid integer);

  FOREACH channel IN ARRAY ARRAY['motor_a','motor_b'] LOOP
    PERFORM extensions.dblink_connect(channel,conn);
    PERFORM extensions.dblink_exec(channel,'SET statement_timeout = ''15s''');
    PERFORM extensions.dblink_exec(channel,'SET ROLE service_role');
    SELECT pid INTO contender FROM extensions.dblink(channel,'SELECT pg_backend_pid()') AS t(pid integer);
    PERFORM extensions.dblink_send_query(channel,
      format('SELECT public.expire_verified_game(%L,1,repeat(''a'',64))',g));
    deadline:=clock_timestamp()+interval '5 seconds';
    WHILE NOT blocker=ANY(pg_blocking_pids(contender)) LOOP
      IF clock_timestamp()>=deadline THEN RAISE EXCEPTION 'Falta contención en %',channel; END IF;
      PERFORM pg_sleep(0.01);
    END LOOP;
    blocker:=contender;
  END LOOP;
  PERFORM extensions.dblink_exec('wallet','COMMIT');
  PERFORM extensions.dblink_disconnect('wallet');
  FOREACH channel IN ARRAY ARRAY['motor_a','motor_b'] LOOP
    SELECT value INTO STRICT receipt FROM extensions.dblink_get_result(channel) AS t(value text);
    IF receipt IS DISTINCT FROM 'cancelled_crash' THEN RAISE EXCEPTION 'Cierre no confirmado en %',channel; END IF;
    PERFORM extensions.dblink_disconnect(channel);
  END LOOP;
  IF (SELECT count(*) FROM public.game_recovery_refunds WHERE status='completed')<>2
     OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND type='refund')<>2
     OR (SELECT count(*) FROM public.wallets WHERE balance_cents=100000)<>2
     OR (SELECT status FROM public.games WHERE id=g) IS DISTINCT FROM 'finished' THEN
    RAISE EXCEPTION 'El cierre concurrente no concilia';
  END IF;
END $$;
