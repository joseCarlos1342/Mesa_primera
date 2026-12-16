\set ON_ERROR_STOP on
-- Solo en el clon desechable: dblink requiere fixtures confirmados.
DO $$ BEGIN
  IF current_database() <> 'aal2_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado aal2_races'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth, extensions TO authenticated;
DO $$ BEGIN
  IF has_function_privilege('authenticated','public.apply_support_adjustment_internal(uuid,integer,text)','EXECUTE')
    OR has_function_privilege('anon','public.resolve_support_issue_adjustment(uuid,integer,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Permisos de ajuste inseguros'; END IF;
END $$;
INSERT INTO auth.users(id) SELECT ('20000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,2) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('20000000-0000-4000-8000-000000000001','adminMfa','admin'),
 ('20000000-0000-4000-8000-000000000002','playerMfa','player');
INSERT INTO public.wallets(user_id) VALUES ('20000000-0000-4000-8000-000000000002');
INSERT INTO public.issue_tickets(id,user_id,category,description,transaction_reference)
VALUES ('20000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000002','deposit_missing','Prueba','ref');
SET ROLE authenticated;
DO $$
DECLARE claims text;
BEGIN
  FOREACH claims IN ARRAY ARRAY[
    '{"sub":"20000000-0000-4000-8000-000000000001","aal":"aal1"}',
    '{"sub":"20000000-0000-4000-8000-000000000001"}',
    '{"sub":"20000000-0000-4000-8000-000000000002","aal":"aal2"}'
  ] LOOP
    PERFORM set_config('request.jwt.claims',claims,true);
    BEGIN
      PERFORM public.resolve_support_issue_adjustment('20000000-0000-4000-8000-000000000003',100000,'Prueba de ajuste');
      RAISE EXCEPTION 'Ajuste sin admin AAL2';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      INSERT INTO public.broadcast_messages(admin_id,type,title,body) VALUES(auth.uid(),'promo','T','B');
      RAISE EXCEPTION 'Difusión sin admin AAL2';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      INSERT INTO public.notifications(user_id,type,title,body) VALUES(auth.uid(),'promo','T','B');
      RAISE EXCEPTION 'Notificación sin admin AAL2';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
SET request.jwt.claims = '{"sub":"20000000-0000-4000-8000-000000000001","aal":"aal2"}';
DO $$ DECLARE b uuid; n uuid; u uuid := '20000000-0000-4000-8000-000000000002'; BEGIN
  INSERT INTO public.broadcast_messages(admin_id,type,title,body) VALUES(auth.uid(),'promo','T','B') RETURNING id INTO b;
  INSERT INTO public.notifications(user_id,type,title,body,broadcast_id) VALUES(u,'promo','T','B',b) RETURNING id INTO n;
  INSERT INTO public.broadcast_deliveries(broadcast_id,user_id,notification_id) VALUES(b,u,n);
  PERFORM set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000002","aal":"aal2"}',true);
  UPDATE public.notifications SET read_at=now() WHERE id=n;
  IF NOT FOUND THEN RAISE EXCEPTION 'Jugador no puede marcar leído'; END IF;
  BEGIN
    UPDATE public.notifications SET broadcast_id=NULL,body='Alterado' WHERE id=n;
    RAISE EXCEPTION 'Jugador puede modificar una difusión';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000001","aal":"aal1"}',true);
  IF EXISTS (SELECT FROM public.broadcast_messages WHERE id=b)
    OR EXISTS (SELECT FROM public.broadcast_deliveries WHERE broadcast_id=b)
    OR EXISTS (SELECT FROM public.notifications WHERE id=n)
    THEN RAISE EXCEPTION 'Historial visible sin MFA'; END IF;
  PERFORM set_config('request.jwt.claims','{"sub":"20000000-0000-4000-8000-000000000001","aal":"aal2"}',true);
  IF (public.resolve_support_issue_adjustment('20000000-0000-4000-8000-000000000003',-100000,'Saldo insuficiente')->>'success')
    IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Débito sin saldo'; END IF;
END $$;
RESET ROLE;
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  q text := $q$SELECT public.resolve_support_issue_adjustment('20000000-0000-4000-8000-000000000003',100000,'Prueba de ajuste')$q$;
  c text; r jsonb; waiter int; deadline timestamptz;
BEGIN
  FOREACH c IN ARRAY ARRAY['a','b'] LOOP
    PERFORM extensions.dblink_connect(c,conn);
    PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
    PERFORM extensions.dblink_exec(c,format('SET request.jwt.claims = %L',current_setting('request.jwt.claims')));
    PERFORM extensions.dblink_exec(c,'SET statement_timeout = 5000');
  END LOOP;
  SELECT pid INTO waiter FROM extensions.dblink('b','SELECT pg_backend_pid()') t(pid int);
  PERFORM extensions.dblink_exec('a','BEGIN');
  SELECT x INTO r FROM extensions.dblink('a',q) t(x jsonb);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falló ajuste AAL2: %',r; END IF;
  PERFORM extensions.dblink_send_query('b',q);
  deadline := clock_timestamp() + interval '3 seconds';
  WHILE cardinality(pg_blocking_pids(waiter)) = 0 LOOP
    IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'Sin contención'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('a','COMMIT');
  SELECT x INTO r FROM extensions.dblink_get_result('b') t(x jsonb);
  IF r->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Ajuste repetido'; END IF;
  PERFORM extensions.dblink_disconnect('a');
  PERFORM extensions.dblink_disconnect('b');
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE user_id='20000000-0000-4000-8000-000000000002') <> 1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='20000000-0000-4000-8000-000000000002') IS DISTINCT FROM 100000
    THEN RAISE EXCEPTION 'Efecto financiero incorrecto'; END IF;
END $$;
