\set ON_ERROR_STOP on
-- Dos sesiones de la misma cuenta compiten por un bono del mismo mes.
DO $$ BEGIN
  IF current_database() <> 'bonus_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local bonus_races';
  END IF;
END $$;
SET statement_timeout = '25s';
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('73000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username,role)
  VALUES ('73000000-0000-4000-8000-000000000001','bonusRace','player');
INSERT INTO public.bonus_tiers(name,min_rake_cents,bonus_amount_cents,sort_order)
  VALUES ('Bronce',5000000,500000,1);
INSERT INTO public.tables(id,name,game_type)
  VALUES ('73000000-0000-4000-8000-000000000002','Mesa de prueba','primera_28');
INSERT INTO public.games(id,table_id,status)
  VALUES ('73000000-0000-4000-8000-000000000003','73000000-0000-4000-8000-000000000002','in_progress');
-- Crear el historial por RPC y comprobar también el saldo resultante.
DO $$ DECLARE
  player uuid := '73000000-0000-4000-8000-000000000001';
  result jsonb;
BEGIN
  result := public.process_ledger_entry(player,5000000,'deposit','credit',p_reference_id=>'inicio-bono');
  IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Depósito no confirmado'; END IF;
  result := public.process_ledger_entry(player,5000000,'rake','debit',
    '73000000-0000-4000-8000-000000000003',p_reference_id=>'rake-bono');
  IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Comisión no confirmada'; END IF;
END $$;

DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  channel text;
  owner_pid integer;
  competitor_pid integer;
  until_time timestamptz;
  receipt jsonb;
BEGIN
  FOREACH channel IN ARRAY ARRAY['first','second'] LOOP
    PERFORM extensions.dblink_connect(channel,conn);
    PERFORM extensions.dblink_exec(channel,'SET statement_timeout = ''15s''');
    PERFORM extensions.dblink_exec(channel,'SET ROLE authenticated');
    PERFORM extensions.dblink_exec(channel,
      $cmd$SET request.jwt.claims='{"sub":"73000000-0000-4000-8000-000000000001","role":"authenticated"}'$cmd$);
  END LOOP;
  SELECT pid INTO owner_pid FROM extensions.dblink('first','SELECT pg_backend_pid()') AS t(pid integer);
  SELECT pid INTO competitor_pid FROM extensions.dblink('second','SELECT pg_backend_pid()') AS t(pid integer);
  PERFORM extensions.dblink_exec('first','BEGIN');
  SELECT value INTO receipt FROM extensions.dblink('first','SELECT public.claim_bonus(1)') AS t(value jsonb);
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falló el primer reclamo'; END IF;
  IF extensions.dblink_send_query('second','SELECT public.claim_bonus(1)') <> 1 THEN
    RAISE EXCEPTION 'No se pudo lanzar el segundo reclamo';
  END IF;
  until_time := clock_timestamp()+interval '5 seconds';
  WHILE NOT owner_pid = ANY(pg_blocking_pids(competitor_pid)) LOOP
    IF clock_timestamp() >= until_time THEN RAISE EXCEPTION 'No se observó contención'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('first','COMMIT');
  SELECT value INTO receipt FROM extensions.dblink_get_result('second') AS t(value jsonb);
  IF receipt->>'error' IS DISTINCT FROM 'Este bono ya fue reclamado este mes' THEN
    RAISE EXCEPTION 'El competidor no recibió un rechazo por duplicado';
  END IF;
  PERFORM extensions.dblink_disconnect('first');
  PERFORM extensions.dblink_disconnect('second');
  IF (SELECT count(*) FROM public.bonus_claims) <> 1
     OR (SELECT count(*) FROM public.ledger WHERE type='bonus') <> 1
     OR (SELECT balance_cents FROM public.wallets WHERE user_id='73000000-0000-4000-8000-000000000001') IS DISTINCT FROM 500000
     OR (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END)
         FROM public.ledger WHERE user_id='73000000-0000-4000-8000-000000000001') IS DISTINCT FROM 500000
  THEN RAISE EXCEPTION 'El reclamo concurrente no concilia'; END IF;
END $$;
