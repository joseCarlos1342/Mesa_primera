\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'player_events_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth, extensions TO authenticated;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
INSERT INTO auth.users(id) SELECT ('50000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,2) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('50000000-0000-4000-8000-000000000001','adminEvents','admin'),
 ('50000000-0000-4000-8000-000000000002','playerEvents','player');
INSERT INTO public.issue_tickets(id,user_id,category,description,transaction_reference)
VALUES ('50000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002','deposit_missing','Prueba','ref');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.notify_user(auth.uid(),'admin_message','título','falso');
    RAISE EXCEPTION 'El jugador puede enviar mensajes administrativos';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT public.create_support_ticket(auth.uid(),'inicio');
DO $$ BEGIN
  BEGIN
    INSERT INTO public.support_messages(user_id,ticket_id,message,from_admin) VALUES(auth.uid(),auth.uid(),'falso',true);
    RAISE EXCEPTION 'El jugador puede suplantar al soporte';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.append_support_message(auth.uid(),'respuesta del jugador',true)->>'from' IS DISTINCT FROM 'player'
    THEN RAISE EXCEPTION 'Remitente no derivado de sesión'; END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ DECLARE player uuid := '50000000-0000-4000-8000-000000000002'; BEGIN
  BEGIN
    PERFORM public.notify_admins('system_announcement','título','privado');
    RAISE EXCEPTION 'La RPC masiva permite enviar sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.notify_user(player,'admin_message','título','privado');
    RAISE EXCEPTION 'Mensaje sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.append_support_message(player,'privado',true);
    RAISE EXCEPTION 'Respuesta sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.user_sanctions(user_id,sanction_type,applied_by) VALUES(player,'game_suspension',auth.uid());
    RAISE EXCEPTION 'Sanción sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"50000000-0000-4000-8000-000000000001","aal":"aal2"}';
DO $$ DECLARE player uuid := '50000000-0000-4000-8000-000000000002'; BEGIN
  PERFORM public.append_support_message(player,'privado',false);
  PERFORM public.append_issue_ticket_message(player,'privado',true);
  IF public.notify_admins('system_announcement','título','prueba')<>1 THEN
    RAISE EXCEPTION 'Aviso al equipo con MFA no entregado'; END IF;
  INSERT INTO public.user_sanctions(user_id,sanction_type,reason,applied_by)
    VALUES(player,'game_suspension','privado',auth.uid());
  UPDATE public.user_sanctions SET revoked_at=now(), revoked_by=auth.uid() WHERE user_id=player;
  PERFORM public.set_player_ban(player,true,'privado');
  PERFORM public.set_player_ban(player,true,'privado');
  PERFORM public.set_player_ban(player,false,NULL);
  BEGIN
    PERFORM public.notify_user(player,'admin_message','privado','privado','{"url":"https://example.org"}');
    RAISE EXCEPTION 'La RPC acepta datos arbitrarios';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  PERFORM public.notify_user(player,'admin_message','privado','privado');
  BEGIN
    PERFORM public.notify_user(player,'admin_message','privado','privado');
    RAISE EXCEPTION 'Reintento inmediato no limitado';
  EXCEPTION WHEN SQLSTATE '54000' THEN NULL; END;
END $$;
RESET ROLE;
DO $$ DECLARE kind text; player uuid := '50000000-0000-4000-8000-000000000002'; BEGIN
  FOREACH kind IN ARRAY ARRAY['support_reply','issue_reply','sanction_applied','sanction_revoked',
      'account_banned','account_unbanned','admin_message'] LOOP
    IF (SELECT count(*) FROM public.notifications n JOIN public.notification_outbox o ON o.notification_id=n.id
        WHERE n.type=kind AND n.user_id=player AND o.user_id=player AND o.status='pending') <> 1
      THEN RAISE EXCEPTION 'Aviso ausente o duplicado: %',kind; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM public.notifications WHERE type='admin_message' AND body='privado' AND user_id=player)
    OR NOT EXISTS (SELECT FROM public.admin_audit_log WHERE action='admin_message_sent' AND target_id=player::text)
    THEN RAISE EXCEPTION 'Falta mensaje privado o auditoría'; END IF;
  INSERT INTO public.notifications(user_id,type,title,body,data)
    VALUES(player,'balance_adjustment','privado','privado','{"balance_after":"privado"}');
  IF EXISTS (SELECT FROM public.claim_notification_outbox(50) c WHERE to_jsonb(c)::text LIKE '%privado%')
    THEN RAISE EXCEPTION 'Se filtró contenido privado al proveedor'; END IF;
  IF (SELECT count(*) FROM public.notification_outbox WHERE user_id=player AND status='processing')<>8
    THEN RAISE EXCEPTION 'El dispatcher no recibió los ocho avisos'; END IF;
END $$;
-- Fixtures comprometidos únicamente en el clon desechable para la segunda sesión.
INSERT INTO auth.users(id) VALUES ('50000000-0000-4000-8000-000000000003');
INSERT INTO public.profiles(id,username) VALUES ('50000000-0000-4000-8000-000000000003','playerRace');
CREATE FUNCTION public.test_notice_race() RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.notify_user('50000000-0000-4000-8000-000000000003','admin_message','Prueba','Prueba');
  RETURN true;
EXCEPTION WHEN SQLSTATE '54000' THEN RETURN false;
END $$;
COMMIT;
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  c text; waiter int; deadline timestamptz; sent boolean;
BEGIN
  FOREACH c IN ARRAY ARRAY['a','b'] LOOP
    PERFORM extensions.dblink_connect(c,conn);
    PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
    PERFORM extensions.dblink_exec(c,$q$SET request.jwt.claims='{"sub":"50000000-0000-4000-8000-000000000001","aal":"aal2"}'$q$);
    PERFORM extensions.dblink_exec(c,'SET statement_timeout=5000');
  END LOOP;
  SELECT pid INTO waiter FROM extensions.dblink('b','SELECT pg_backend_pid()') t(pid int);
  PERFORM extensions.dblink_exec('a','BEGIN');
  SELECT x INTO sent FROM extensions.dblink('a','SELECT public.test_notice_race()') t(x boolean);
  IF sent IS NOT TRUE THEN RAISE EXCEPTION 'Falló primer mensaje'; END IF;
  PERFORM extensions.dblink_send_query('b','SELECT public.test_notice_race()');
  deadline := clock_timestamp()+interval '3 seconds';
  WHILE cardinality(pg_blocking_pids(waiter))=0 LOOP
    IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'No hubo contención'; END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('a','COMMIT');
  SELECT x INTO sent FROM extensions.dblink_get_result('b') t(x boolean);
  IF sent IS NOT FALSE OR (SELECT count(*) FROM public.notification_outbox
     WHERE user_id='50000000-0000-4000-8000-000000000003')<>1 THEN RAISE EXCEPTION 'Mensaje duplicado'; END IF;
  PERFORM extensions.dblink_disconnect('a');
  PERFORM extensions.dblink_disconnect('b');
END $$;
