-- Revocar también los permisos por columna del alta anterior.
REVOKE ALL ON public.support_tickets, public.support_messages, public.support_attachments
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.support_tickets, public.support_messages, public.support_attachments TO authenticated;
DROP POLICY "Users can create own tickets" ON public.support_tickets;
DROP POLICY "Users can update own tickets" ON public.support_tickets;
DROP POLICY "Admins can update tickets" ON public.support_tickets;
DROP POLICY "Players can insert their own messages" ON public.support_messages;
DROP POLICY "Users can add attachments to own open tickets" ON public.support_attachments;
DROP POLICY "Admins can add attachments to open tickets" ON public.support_attachments;

-- La política histórica duplicaba el acceso de admin sin MFA.
DROP POLICY "Users can view their own support messages" ON public.support_messages;
ALTER POLICY "Admins can view all tickets" ON public.support_tickets TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal' = 'aal2'));
ALTER POLICY "Admins can view all messages" ON public.support_messages TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal' = 'aal2'));
ALTER POLICY "Admins can view all attachments" ON public.support_attachments TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal' = 'aal2'));

CREATE FUNCTION public.create_support_ticket(p_ticket_id uuid, p_message text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
  body text := btrim(p_message, E' \t\n\r\f\013');
  msg uuid;
BEGIN
  IF caller IS NULL OR public.is_admin() THEN
    RAISE EXCEPTION 'Solo jugadores' USING ERRCODE='42501';
  END IF;
  IF p_ticket_id IS NULL OR body IS NULL OR length(body) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Ticket o mensaje inválido' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.support_tickets(id,user_id,last_message_preview,message_count)
    VALUES (p_ticket_id,caller,left(body,100),1);
  INSERT INTO public.support_messages(ticket_id,user_id,message,from_admin,is_resolved)
    VALUES (p_ticket_id,caller,body,false,false) RETURNING id INTO STRICT msg;
  RETURN jsonb_build_object('success',true,'ticket_id',p_ticket_id,'message_id',msg);
END $$;

-- Se mantienen las firmas para clientes existentes; el rol siempre procede de la sesión.
CREATE OR REPLACE FUNCTION public.append_support_message(
  p_ticket_id uuid, p_message text, p_from_admin boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := coalesce(public.is_admin(),false);
  sender text := CASE WHEN admin THEN 'admin' ELSE 'player' END;
  body text := btrim(p_message, E' \t\n\r\f\013');
  recipient uuid;
  msg uuid;
BEGIN
  IF caller IS NULL OR (admin AND auth.jwt()->>'aal' IS DISTINCT FROM 'aal2') THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  IF body IS NULL OR length(body) NOT BETWEEN 1 AND 5000 THEN
    RETURN jsonb_build_object('success',false,'error','Invalid message');
  END IF;
  UPDATE public.support_tickets
    SET message_count=message_count+1, last_message_at=now(), last_message_from=sender,
        last_message_preview=left(body,100), updated_at=now(),
        status=CASE WHEN admin THEN 'attended' ELSE status END
    WHERE id=p_ticket_id AND (user_id=caller OR admin) AND status IN ('pending','attended')
    RETURNING user_id INTO recipient;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Ticket unavailable'); END IF;
  INSERT INTO public.support_messages(ticket_id,user_id,message,from_admin,is_resolved)
    VALUES (p_ticket_id,recipient,body,admin,false) RETURNING id INTO STRICT msg;
  RETURN jsonb_build_object('success',true,'message_id',msg,'ticket_id',p_ticket_id,'from',sender);
END $$;

CREATE OR REPLACE FUNCTION public.close_support_ticket(p_ticket_id uuid, p_role text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := coalesce(public.is_admin(),false);
  closer text := CASE WHEN admin THEN 'admin' ELSE 'player' END;
BEGIN
  IF caller IS NULL OR (admin AND auth.jwt()->>'aal' IS DISTINCT FROM 'aal2') THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  UPDATE public.support_tickets
    SET status='finalized', closed_at=now(), closed_by=caller, closed_by_role=closer, updated_at=now()
    WHERE id=p_ticket_id AND (user_id=caller OR admin) AND status IN ('pending','attended');
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Ticket unavailable'); END IF;
  RETURN jsonb_build_object('success',true,'ticket_id',p_ticket_id,'closed_by_role',closer);
END $$;

CREATE INDEX support_attachments_storage_path_idx ON public.support_attachments USING hash(storage_path);
CREATE FUNCTION public.register_support_attachment(p_ticket_id uuid, p_storage_path text, p_file_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
  admin boolean := coalesce(public.is_admin(),false);
  meta jsonb;
  attachment public.support_attachments;
BEGIN
  IF caller IS NULL OR (admin AND auth.jwt()->>'aal' IS DISTINCT FROM 'aal2') THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  IF p_ticket_id IS NULL OR p_storage_path IS NULL OR
     p_storage_path !~ ('^'||caller||'/'||p_ticket_id||'/[a-f0-9-]{1,36}[.](jpg|png|webp|gif|pdf)$')
     OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 255
     OR p_file_name ~ '[[:cntrl:]/]' OR strpos(p_file_name,chr(92))>0 THEN
    RAISE EXCEPTION 'Adjunto inválido' USING ERRCODE='22023';
  END IF;
  -- El bloqueo común con cierre y respuestas serializa registros del mismo ticket.
  PERFORM FROM public.support_tickets WHERE id=p_ticket_id AND (user_id=caller OR admin)
    AND status IN ('pending','attended') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ticket no disponible' USING ERRCODE='42501'; END IF;
  SELECT metadata INTO meta FROM storage.objects
    WHERE bucket_id='support-attachments' AND name=p_storage_path AND owner_id=caller::text;
  IF NOT FOUND THEN RAISE EXCEPTION 'Objeto no disponible' USING ERRCODE='42501'; END IF;
  IF (meta->>'size')::bigint NOT BETWEEN 1 AND 10485760 OR meta->>'size' IS NULL OR
     meta->>'mimetype' IS DISTINCT FROM (CASE split_part(p_storage_path,'.',2)
       WHEN 'jpg' THEN 'image/jpeg' WHEN 'png' THEN 'image/png' WHEN 'webp' THEN 'image/webp'
       WHEN 'gif' THEN 'image/gif' WHEN 'pdf' THEN 'application/pdf' END) THEN
    RAISE EXCEPTION 'Metadatos inválidos' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT FROM public.support_attachments WHERE storage_path=p_storage_path) THEN
    RAISE EXCEPTION 'Adjunto duplicado' USING ERRCODE='23505';
  END IF;
  INSERT INTO public.support_attachments(ticket_id,uploaded_by,storage_path,file_name,mime_type,size_bytes)
    VALUES (p_ticket_id,caller,p_storage_path,p_file_name,meta->>'mimetype',(meta->>'size')::integer)
    RETURNING * INTO STRICT attachment;
  UPDATE public.support_tickets SET attachment_count=attachment_count+1, updated_at=now() WHERE id=p_ticket_id;
  RETURN to_jsonb(attachment);
END $$;

REVOKE ALL ON FUNCTION public.create_support_ticket(uuid,text), public.append_support_message(uuid,text,boolean),
  public.close_support_ticket(uuid,text), public.register_support_attachment(uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_support_ticket(uuid,text), public.append_support_message(uuid,text,boolean),
  public.close_support_ticket(uuid,text), public.register_support_attachment(uuid,text,text) TO authenticated;

DROP POLICY IF EXISTS "Users can upload support attachments" ON storage.objects;
DROP POLICY IF EXISTS "Users can view own support attachments" ON storage.objects;
DROP POLICY IF EXISTS "Admins can view all support attachments" ON storage.objects;
CREATE POLICY "Users can upload support attachments" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='support-attachments' AND EXISTS (
    SELECT FROM public.support_tickets t WHERE t.id::text=split_part(name,'/',2)
      AND t.status IN ('pending','attended')
      AND name ~ ('^'||auth.uid()||'/'||t.id||'/[a-f0-9-]{1,36}[.](jpg|png|webp|gif|pdf)$')
  ));
-- SELECT de Storage autoriza la firma. La RLS del ticket permite al jugador
-- descargar también respuestas del administrador y mantiene el historial cerrado.
CREATE POLICY "Lectura de adjuntos de soporte registrados" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='support-attachments' AND EXISTS (
    SELECT FROM public.support_attachments a
    WHERE a.storage_path=name AND a.uploaded_by::text=owner_id
      AND split_part(name,'/',1)=a.uploaded_by::text AND split_part(name,'/',2)=a.ticket_id::text
  ));
