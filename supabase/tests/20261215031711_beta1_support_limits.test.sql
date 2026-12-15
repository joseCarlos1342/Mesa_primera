\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'beta_support' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon aislado beta_support'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('43000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('43000000-0000-4000-8000-000000000001','AnaPrueba','player'),
 ('43000000-0000-4000-8000-000000000002','LuisPrueba','player'),
 ('43000000-0000-4000-8000-000000000003','AdminPrueba','admin');
INSERT INTO public.table_seats(user_id,room_id,last_seen_at) VALUES
 ('43000000-0000-4000-8000-000000000001','mesa1',now()),
 ('43000000-0000-4000-8000-000000000002','mesa1',now()-interval '3 minutes');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"43000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ DECLARE t uuid := gen_random_uuid(); receipt jsonb;
BEGIN
  BEGIN
    INSERT INTO public.table_help_requests(user_id,room_id,reason) VALUES(auth.uid(),'otra','technical');
    RAISE EXCEPTION 'Ayuda sin asiento';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.table_help_requests(user_id,room_id,reason,status) VALUES(auth.uid(),'mesa1','technical','resolved');
    RAISE EXCEPTION 'Estado creado por jugador';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.table_help_requests(user_id,room_id,reason,message) VALUES(auth.uid(),'mesa1','other',repeat('x',501));
    RAISE EXCEPTION 'Mensaje demasiado largo';
  EXCEPTION WHEN check_violation THEN NULL; END;
  INSERT INTO public.table_help_requests(user_id,room_id,reason,message) VALUES(auth.uid(),'mesa1','technical',repeat('x',500));
  BEGIN
    INSERT INTO public.table_help_requests(user_id,room_id,reason) VALUES(auth.uid(),'mesa1','other');
    RAISE EXCEPTION 'Solicitud duplicada';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  FOR i IN 1..3 LOOP PERFORM public.create_support_issue('other','Consulta de prueba '||i); END LOOP;
  BEGIN
    PERFORM public.create_support_issue('table_error','Cuarta consulta',NULL,'mesa1');
    RAISE EXCEPTION 'Sin límite de consultas';
  EXCEPTION WHEN SQLSTATE 'P0429' THEN NULL; END;
  receipt:=public.create_support_ticket(t,'Mensaje inicial');
  PERFORM public.create_support_ticket(gen_random_uuid(),'Segundo');
  PERFORM public.create_support_ticket(gen_random_uuid(),'Tercero');
  BEGIN
    PERFORM public.create_support_ticket(gen_random_uuid(),'Cuarto');
    RAISE EXCEPTION 'Sin límite de tickets';
  EXCEPTION WHEN SQLSTATE 'P0429' THEN NULL; END;
  IF public.create_support_ticket(t,'Mensaje inicial') IS DISTINCT FROM receipt THEN
    RAISE EXCEPTION 'Reintento sin recibo'; END IF;
  FOR i IN 1..27 LOOP PERFORM public.append_support_message(t,'Mensaje'); END LOOP;
  BEGIN
    PERFORM public.append_support_message(t,'Mensaje adicional');
    RAISE EXCEPTION 'Sin límite de mensajes';
  EXCEPTION WHEN SQLSTATE 'P0429' THEN NULL; END;
  IF (SELECT message_count FROM public.support_tickets WHERE id=t)<>28 THEN
    RAISE EXCEPTION 'Actualización parcial'; END IF;
END $$;
SET request.jwt.claims='{"sub":"43000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  IF EXISTS(SELECT FROM public.table_help_requests) THEN RAISE EXCEPTION 'Ayuda de otro jugador'; END IF;
  BEGIN
    INSERT INTO public.table_help_requests(user_id,room_id,reason) VALUES(auth.uid(),'mesa1','other');
    RAISE EXCEPTION 'Asiento vencido';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET request.jwt.claims='{"sub":"43000000-0000-4000-8000-000000000003","aal":"aal1"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.issue_tickets) OR EXISTS (SELECT FROM public.issue_ticket_messages)
    THEN RAISE EXCEPTION 'Admin sin MFA leyó consultas'; END IF;
  UPDATE public.table_help_requests SET status='attending';
  IF FOUND OR EXISTS(SELECT FROM public.table_help_requests) THEN RAISE EXCEPTION 'Admin AAL1'; END IF;
END $$;
SET request.jwt.claims='{"sub":"43000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.issue_tickets)<>3 OR (SELECT count(*) FROM public.issue_ticket_messages)<>3
    THEN RAISE EXCEPTION 'Faltan consultas autorizadas'; END IF;
  UPDATE public.table_help_requests SET status='attending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin AAL2'; END IF;
  BEGIN
    UPDATE public.table_help_requests SET message='alterado';
    RAISE EXCEPTION 'El admin cambió el texto del jugador';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  UPDATE public.table_help_requests SET status='resolved';
END $$;
RESET ROLE;

DO $$ DECLARE t public.support_tickets%ROWTYPE;
BEGIN
  SELECT * INTO STRICT t FROM public.support_tickets WHERE message_count=28;
  INSERT INTO public.support_attachments(ticket_id,uploaded_by,storage_path,file_name,mime_type,size_bytes)
    SELECT t.id,t.user_id,n||'.png','prueba.png','image/png',8 FROM generate_series(1,10) n;
  BEGIN
    INSERT INTO public.support_attachments(ticket_id,uploaded_by,storage_path,file_name,mime_type,size_bytes)
      VALUES (t.id,t.user_id,'extra.png','prueba.png','image/png',8);
    RAISE EXCEPTION 'Sin límite de adjuntos';
  EXCEPTION WHEN SQLSTATE 'P0429' THEN NULL; END;
END $$;
