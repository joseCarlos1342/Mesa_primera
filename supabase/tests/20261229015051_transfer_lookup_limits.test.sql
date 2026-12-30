-- Solo en el clon sin puertos de rehearse.py.
\set ON_ERROR_STOP on
SET statement_timeout='30s';
DO $$ DECLARE r text; BEGIN
  IF current_database()<>'lookup_limit_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Se requiere lookup_limit_test aislado';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.transfer_lookup_limits'::regclass) THEN
    RAISE EXCEPTION 'Falta RLS';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(r,'public.transfer_lookup_limits','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_function_privilege(r,'public._lookup_transfer_recipient(text)','EXECUTE')
       OR has_function_privilege(r,'public.lookup_table_recipient(uuid,text)','EXECUTE')<>(r='service_role')
       OR has_function_privilege(r,'public.lookup_user_by_phone(text)','EXECUTE')<>(r<>'anon') THEN
      RAISE EXCEPTION 'Permisos incorrectos para %',r;
    END IF;
  END LOOP;
END $$;

INSERT INTO auth.users(id,phone) SELECT ('61000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
  '57000000000'||i FROM generate_series(1,3) i;
INSERT INTO public.profiles(id,username) SELECT id,'qa_busqueda_'||right(id::text,1) FROM auth.users
WHERE id::text LIKE '61000000-0000-4000-8000-%';
GRANT USAGE ON SCHEMA auth TO authenticated,service_role;
SET ROLE authenticated;
DO $$ DECLARE result jsonb; BEGIN
  BEGIN
    PERFORM public.lookup_user_by_phone('+570000000002');
    RAISE EXCEPTION 'Sesión ausente aceptada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"role":"authenticated","sub":"61000000-0000-4000-8000-000000000001"}',true);
  result:=public.lookup_user_by_phone('+570000000001');
  IF result->>'error' IS DISTINCT FROM 'No puedes transferirte a ti mismo' THEN
    RAISE EXCEPTION 'Autoconsulta aceptada';
  END IF;
  FOR i IN 1..8 LOOP
    result:=public.lookup_user_by_phone('+570000000007');
    IF result IS DISTINCT FROM '{"found":false}'::jsonb THEN RAISE EXCEPTION 'Búsqueda ausente inesperada'; END IF;
  END LOOP;
END $$;
RESET ROLE;
-- La décima consulta la inicia la mesa. La billetera intenta consumir la misma
-- plaza desde otra conexión antes de que confirme la primera transacción.
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
DO $$
DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  first_pid int;
  second_pid int;
  deadline timestamptz;
  result jsonb;
BEGIN
  PERFORM extensions.dblink_connect('mesa',conn);
  PERFORM extensions.dblink_connect('billetera',conn);
  PERFORM extensions.dblink_exec('mesa','SET ROLE service_role; BEGIN');
  PERFORM extensions.dblink_exec('billetera',$cmd$SET ROLE authenticated;
    SET request.jwt.claims='{"role":"authenticated","sub":"61000000-0000-4000-8000-000000000001"}'$cmd$);
  SELECT pid,item INTO STRICT first_pid,result FROM extensions.dblink('mesa',
    $cmd$SELECT pg_backend_pid(), public.lookup_table_recipient('61000000-0000-4000-8000-000000000001','+570000000002')$cmd$)
    AS t(pid int,item jsonb);
  IF result->>'username' IS DISTINCT FROM 'qa_busqueda_2' OR result ? 'phone' THEN
    RAISE EXCEPTION 'Respuesta de mesa incorrecta';
  END IF;
  SELECT pid INTO STRICT second_pid FROM extensions.dblink('billetera','SELECT pg_backend_pid()') AS t(pid int);
  PERFORM extensions.dblink_send_query('billetera',$cmd$SELECT public.lookup_user_by_phone('+570000000002')$cmd$);
  deadline:=clock_timestamp()+interval '5 seconds';
  WHILE NOT (first_pid=ANY(pg_blocking_pids(second_pid))) LOOP
    IF extensions.dblink_is_busy('billetera')=0 OR clock_timestamp()>=deadline THEN
      RAISE EXCEPTION 'No hubo exclusión entre mesa y billetera';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('mesa','COMMIT');
  SELECT item INTO STRICT result FROM extensions.dblink_get_result('billetera') AS t(item jsonb);
  PERFORM extensions.dblink_disconnect('mesa');
  PERFORM extensions.dblink_disconnect('billetera');
  IF result->>'error' IS DISTINCT FROM 'Demasiadas búsquedas. Espera un minuto.' OR result ? 'user_id' THEN
    RAISE EXCEPTION 'La undécima consulta entregó datos';
  END IF;
END $$;

SET ROLE service_role;
DO $$ BEGIN
  IF public.lookup_table_recipient('61000000-0000-4000-8000-000000000003','+570000000002')->>'found' IS DISTINCT FROM 'true'
    OR public.lookup_table_recipient('61000000-0000-4000-8000-000000000003','+570000000003')->>'found' IS DISTINCT FROM 'false'
    OR public.lookup_user_by_phone('+570000000002')->>'found' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Cupo ajeno, autoconsulta o compatibilidad del motor incorrectos';
  END IF;
  BEGIN
    PERFORM public.lookup_table_recipient(NULL,'+570000000002');
    RAISE EXCEPTION 'La mesa consultó sin titular';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.transfer_lookup_limits SET started_at=now()-interval '61 seconds'
WHERE player_id='61000000-0000-4000-8000-000000000001' AND attempts=10;
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"authenticated","sub":"61000000-0000-4000-8000-000000000001"}',true);
  IF public.lookup_user_by_phone('+570000000002')->>'found' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'La ventana no caducó';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT sum(attempts) FROM public.transfer_lookup_limits) IS DISTINCT FROM 3::bigint
    OR EXISTS (SELECT FROM public.ledger) OR EXISTS (SELECT FROM public.player_transfers) THEN
    RAISE EXCEPTION 'Contadores o movimientos inesperados';
  END IF;
END $$;
