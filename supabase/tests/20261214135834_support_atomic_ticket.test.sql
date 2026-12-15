\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'support_atomic_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('60000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('60000000-0000-4000-8000-000000000001','supportOwner','player'),
 ('60000000-0000-4000-8000-000000000002','supportOther','player'),
 ('60000000-0000-4000-8000-000000000003','supportAdmin','admin');
INSERT INTO storage.buckets(id,name) VALUES ('support-attachments','support-attachments') ON CONFLICT DO NOTHING;
-- Simula un fallo real al escribir el segundo registro.
ALTER TABLE public.support_messages ADD CONSTRAINT reject_test_message CHECK (message <> 'fallo');
-- Objetos previos a la migración: el prefijo del remitente no prueba acceso al ticket.
INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
SELECT 'support-attachments',id||'/60000000-0000-4000-8000-000000000001/6.png',id::text,
       '{"size":7,"mimetype":"image/png"}'
FROM public.profiles WHERE username IN ('supportOther','supportAdmin');
-- Un objeto histórico con dueño incorrecto no puede subirse con la política actual.
INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
SELECT 'support-attachments',id||'/'||id||'/2.png',gen_random_uuid()::text,
       '{"size":7,"mimetype":"image/png"}'
FROM public.profiles WHERE username='supportOwner';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$
DECLARE t uuid := auth.uid(); r jsonb; rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['support_tickets','support_messages','support_attachments'] LOOP
    IF has_any_column_privilege('authenticated', 'public.'||rel, 'INSERT,UPDATE')
       OR has_table_privilege('authenticated', 'public.'||rel, 'DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'Escritura directa en %',rel;
    END IF;
  END LOOP;
  BEGIN
    PERFORM public.create_support_ticket(t,'fallo');
    RAISE EXCEPTION 'No falló el primer mensaje';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF EXISTS (SELECT FROM public.support_tickets) THEN RAISE EXCEPTION 'Ticket huérfano'; END IF;
  BEGIN
    PERFORM public.create_support_ticket(t,E' \t\n');
    RAISE EXCEPTION 'Mensaje vacío';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  r := public.create_support_ticket(t,' '||repeat('a',110)||' ');
  IF (r->>'ticket_id')::uuid IS DISTINCT FROM t OR NOT EXISTS (
    SELECT FROM public.support_tickets s JOIN public.support_messages m ON m.ticket_id=s.id
    WHERE s.id=t AND s.user_id=t AND s.message_count=1 AND s.last_message_preview=repeat('a',100)
      AND m.id=(r->>'message_id')::uuid AND m.user_id=t AND NOT m.from_admin AND m.message=repeat('a',110)
  ) THEN RAISE EXCEPTION 'Alta incompleta'; END IF;
  IF public.append_support_message(t,'segunda',true)->>'from' IS DISTINCT FROM 'player' THEN
    RAISE EXCEPTION 'Suplantación de soporte'; END IF;
END $$;
INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
SELECT 'support-attachments',auth.uid()||'/'||auth.uid()||'/'||n||'.png',
       auth.uid()::text,
       jsonb_build_object('size',7,'mimetype',CASE WHEN n=5 THEN 'application/pdf' ELSE 'image/png' END)
FROM unnest(ARRAY[1,3,5]) n;
DO $$
DECLARE t uuid := auth.uid(); prefix text := t||'/'||t||'/'; path text;
BEGIN
  IF EXISTS (SELECT FROM storage.objects) THEN RAISE EXCEPTION 'Firma sin registro'; END IF;
  FOREACH path IN ARRAY ARRAY[prefix||'2.png',prefix||'4.png',prefix||'5.png',prefix||'../1.png',gen_random_uuid()||'/'||t||'/1.png'] LOOP
    BEGIN
      PERFORM public.register_support_attachment(t,path,'foto.png');
      RAISE EXCEPTION 'Ruta inválida o ajena aceptada';
    EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value THEN NULL; END;
  END LOOP;
  PERFORM public.register_support_attachment(t,prefix||'1.png','foto.png');
  BEGIN
    PERFORM public.register_support_attachment(t,prefix||'1.png','otra.png');
    RAISE EXCEPTION 'Registro duplicado';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT count(*) FROM storage.objects)<>1 OR NOT EXISTS (
    SELECT FROM public.support_attachments WHERE uploaded_by=t AND size_bytes=7 AND mime_type='image/png'
  ) OR (SELECT attachment_count FROM public.support_tickets WHERE id=t) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Adjunto o contador inconsistente';
  END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ DECLARE t uuid := '60000000-0000-4000-8000-000000000001'; BEGIN
  IF EXISTS (SELECT FROM storage.objects) THEN RAISE EXCEPTION 'Firma ajena'; END IF;
  BEGIN
    PERFORM public.register_support_attachment(t,auth.uid()||'/'||t||'/6.png','ajeno.png');
    RAISE EXCEPTION 'Registro en ticket ajeno';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('support-attachments',auth.uid()||'/'||t||'/5.png',auth.uid());
    RAISE EXCEPTION 'Subida a ticket ajeno';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000003","aal":"aal1"}';
DO $$ DECLARE t uuid := '60000000-0000-4000-8000-000000000001'; BEGIN
  IF EXISTS (SELECT FROM public.support_tickets) OR EXISTS (SELECT FROM public.support_messages)
     OR EXISTS (SELECT FROM public.support_attachments) OR EXISTS (SELECT FROM storage.objects)
    THEN RAISE EXCEPTION 'Lectura sin MFA'; END IF;
  BEGIN
    PERFORM public.register_support_attachment(t,auth.uid()||'/'||t||'/6.png','admin.png');
    RAISE EXCEPTION 'Adjunto sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.close_support_ticket(t,'player');
    RAISE EXCEPTION 'Cierre sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.append_support_message(t,'hola',false);
    RAISE EXCEPTION 'Respuesta sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ DECLARE t uuid := '60000000-0000-4000-8000-000000000001'; path text := auth.uid()||'/'||t||'/5.png'; BEGIN
  IF (SELECT count(*) FROM storage.objects)<>1 THEN RAISE EXCEPTION 'Visibilidad admin incorrecta'; END IF;
  IF public.append_support_message(t,'respuesta',false)->>'from' IS DISTINCT FROM 'admin'
     THEN RAISE EXCEPTION 'Respuesta con MFA'; END IF;
  INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
    VALUES ('support-attachments',path,auth.uid(),'{"size":9,"mimetype":"image/png"}');
  PERFORM public.register_support_attachment(t,path,'admin.png');
  IF public.close_support_ticket(t)->>'closed_by_role' IS DISTINCT FROM 'admin' THEN RAISE EXCEPTION 'Cierre'; END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ DECLARE t uuid := auth.uid(); BEGIN
  BEGIN
    PERFORM public.register_support_attachment(t,t||'/'||t||'/3.png','tarde.png');
    RAISE EXCEPTION 'Registro tras el cierre';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF (SELECT count(*) FROM storage.objects)<>2 OR
     (SELECT attachment_count FROM public.support_tickets WHERE id=t) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Historial o contador tras el cierre';
  END IF;
END $$;
ROLLBACK;
