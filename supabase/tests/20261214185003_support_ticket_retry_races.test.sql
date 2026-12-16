\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'support_retry_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local support_retry_races';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('61000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('61000000-0000-4000-8000-000000000001','retryOwner','player'),
 ('61000000-0000-4000-8000-000000000002','retryOther','player'),
 ('61000000-0000-4000-8000-000000000003','retryAdmin','admin');

DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'),
                      current_setting('port'), current_database());
  q text := $q$SELECT public.create_support_ticket(auth.uid(),repeat('a',110))$q$;
  c text; holder int; waiter int; deadline timestamptz;
  original jsonb; retry jsonb;
BEGIN
  FOREACH c IN ARRAY ARRAY['first','retry'] LOOP
    PERFORM extensions.dblink_connect(c,conn);
    PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
    PERFORM extensions.dblink_exec(c,$q$SET request.jwt.claims='{"sub":"61000000-0000-4000-8000-000000000001","aal":"aal1"}'$q$);
  END LOOP;
  SELECT pid INTO holder FROM extensions.dblink('first','SELECT pg_backend_pid()') AS t(pid int);
  SELECT pid INTO waiter FROM extensions.dblink('retry','SELECT pg_backend_pid()') AS t(pid int);
  PERFORM extensions.dblink_exec('first','BEGIN');
  SELECT r INTO STRICT original FROM extensions.dblink('first',q) AS t(r jsonb);
  PERFORM extensions.dblink_send_query('retry',q);
  deadline := clock_timestamp() + interval '3 seconds';
  WHILE NOT holder = ANY(pg_blocking_pids(waiter)) LOOP
    IF extensions.dblink_is_busy('retry')=0 OR clock_timestamp()>deadline THEN
      RAISE EXCEPTION 'El reintento no esperó al alta';
    END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('first','COMMIT');
  SELECT r INTO STRICT retry FROM extensions.dblink_get_result('retry') AS t(r jsonb);
  PERFORM extensions.dblink_disconnect('first');
  PERFORM extensions.dblink_disconnect('retry');
  IF original->>'success' IS DISTINCT FROM 'true' OR retry IS DISTINCT FROM original THEN
    RAISE EXCEPTION 'Respuesta concurrente distinta';
  END IF;
END $$;

SET ROLE authenticated;
SET request.jwt.claims='{"sub":"61000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$
DECLARE t uuid := auth.uid(); first_id uuid; body text := repeat('a',110); other text;
BEGIN
  SELECT id INTO STRICT first_id FROM public.support_messages WHERE ticket_id=t;
  PERFORM public.append_support_message(t,'segunda');
  PERFORM public.append_support_message(t,body);
  PERFORM public.close_support_ticket(t);
  IF public.create_support_ticket(t,E'\t '||body||E'\r\n') IS DISTINCT FROM
     jsonb_build_object('success',true,'ticket_id',t,'message_id',first_id) THEN
    RAISE EXCEPTION 'No recuperó el mensaje inicial tras respuestas y cierre';
  END IF;
  FOREACH other IN ARRAY ARRAY['segunda',body||'x'] LOOP
    BEGIN
      PERFORM public.create_support_ticket(t,other);
      RAISE EXCEPTION 'Aceptó otro texto';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
  IF NOT EXISTS (SELECT FROM public.support_tickets WHERE id=t AND message_count=3 AND status='finalized')
    OR (SELECT count(*) FROM public.support_messages WHERE ticket_id=t)<>3 THEN
    RAISE EXCEPTION 'El reintento alteró el historial';
  END IF;
END $$;
SET request.jwt.claims='{"sub":"61000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.support_messages) THEN RAISE EXCEPTION 'Lectura ajena'; END IF;
  PERFORM public.create_support_ticket('61000000-0000-4000-8000-000000000001',repeat('a',110));
  RAISE EXCEPTION 'Reintento ajeno';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
SET request.jwt.claims='{"sub":"61000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ BEGIN
  PERFORM public.create_support_ticket(auth.uid(),'admin');
  RAISE EXCEPTION 'Alta por administrador';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
RESET ROLE;
DO $$ BEGIN
  IF has_function_privilege('anon','public.create_support_ticket(uuid,text)','EXECUTE')
     OR has_function_privilege('service_role','public.create_support_ticket(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Permisos excesivos';
  END IF;
END $$;
