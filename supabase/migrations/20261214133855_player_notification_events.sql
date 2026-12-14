-- La fila única por operation_id cubre tanto la mesa como la billetera.
-- No se consulta el ledger ni se transmite importe, origen o contraparte.
CREATE FUNCTION public.notify_transfer_received() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.notifications(user_id,type,title,body,data)
  VALUES(NEW.recipient_id,'transfer_received','Transferencia recibida',
         'Recibiste una transferencia. Consulta tu billetera.','{"url":"/wallet"}');
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_transfer_received() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER transfer_received_notification AFTER INSERT ON public.player_transfers
  FOR EACH ROW EXECUTE FUNCTION public.notify_transfer_received();

-- El primer mensaje de la web aún se inserta directamente. Las respuestas de
-- administración solo entran por append_support_message, que deriva el rol.
REVOKE ALL ON public.support_messages, public.support_tickets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT(user_id,message,from_admin,ticket_id,is_resolved)
  ON public.support_messages TO authenticated;
GRANT SELECT, INSERT(id,user_id,status,last_message_from,last_message_preview,message_count),
  UPDATE(attachment_count,updated_at) ON public.support_tickets TO authenticated;
DROP POLICY "Admins can insert replies" ON public.support_messages;
ALTER POLICY "Players can insert their own messages" ON public.support_messages TO authenticated
  WITH CHECK (user_id=auth.uid() AND NOT from_admin AND is_resolved IS FALSE AND
    EXISTS (SELECT FROM public.support_tickets t WHERE t.id=ticket_id
      AND t.user_id=auth.uid() AND t.status='pending'));
ALTER POLICY "Users can create own tickets" ON public.support_tickets TO authenticated
  WITH CHECK (user_id=auth.uid() AND status='pending' AND last_message_from='player'
    AND message_count=1);

CREATE FUNCTION public.notify_support_reply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE recipient uuid; kind text;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Administración con MFA requerida' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='support_messages' THEN
    SELECT user_id INTO STRICT recipient FROM public.support_tickets WHERE id=NEW.ticket_id;
    kind := 'support_reply';
  ELSE
    SELECT user_id INTO STRICT recipient FROM public.issue_tickets WHERE id=NEW.ticket_id;
    kind := 'issue_reply';
  END IF;
  INSERT INTO public.notifications(user_id,type,title,body)
  VALUES(recipient,kind,'Actualización de soporte',
    CASE WHEN kind='support_reply' THEN 'Tienes una respuesta en el chat de soporte.'
         ELSE 'Hay una actualización en tu caso de soporte.' END);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_support_reply() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER support_reply_notification AFTER INSERT ON public.support_messages
  FOR EACH ROW WHEN (NEW.from_admin) EXECUTE FUNCTION public.notify_support_reply();
CREATE TRIGGER issue_reply_notification AFTER INSERT ON public.issue_ticket_messages
  FOR EACH ROW WHEN (NEW.from_admin) EXECUTE FUNCTION public.notify_support_reply();

REVOKE ALL ON public.user_sanctions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT(user_id,sanction_type,reason,applied_by,source_room_id,expires_at,metadata),
  UPDATE(revoked_at,revoked_by) ON public.user_sanctions TO authenticated;
ALTER POLICY "Admins can create sanctions" ON public.user_sanctions TO authenticated
  WITH CHECK (public.is_admin() AND auth.jwt()->>'aal'='aal2' AND applied_by=auth.uid());
ALTER POLICY "Admins can update sanctions" ON public.user_sanctions TO authenticated
  USING (public.is_admin() AND auth.jwt()->>'aal'='aal2' AND revoked_at IS NULL)
  WITH CHECK (public.is_admin() AND auth.jwt()->>'aal'='aal2' AND revoked_by=auth.uid() AND revoked_at IS NOT NULL);

CREATE FUNCTION public.notify_account_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE recipient uuid; kind text;
BEGIN
  IF TG_TABLE_NAME='profiles' THEN
    recipient := NEW.id;
    kind := CASE WHEN NEW.is_banned THEN 'account_banned' ELSE 'account_unbanned' END;
  ELSE
    recipient := NEW.user_id;
    kind := CASE WHEN TG_OP='INSERT' THEN 'sanction_applied' ELSE 'sanction_revoked' END;
  END IF;
  INSERT INTO public.notifications(user_id,type,title,body)
  VALUES(recipient,kind,'Actualización de cuenta',
    CASE kind WHEN 'account_banned' THEN 'Se bloqueó el acceso a tu cuenta.'
              WHEN 'account_unbanned' THEN 'Se retiró el bloqueo de tu cuenta.'
              WHEN 'sanction_applied' THEN 'Se aplicó una sanción a tu cuenta.'
              ELSE 'Se revocó una sanción de tu cuenta.' END);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_account_change() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER account_ban_notification AFTER UPDATE OF is_banned ON public.profiles
  FOR EACH ROW WHEN (coalesce(OLD.is_banned,false) <> coalesce(NEW.is_banned,false))
  EXECUTE FUNCTION public.notify_account_change();
CREATE TRIGGER sanction_notification AFTER INSERT ON public.user_sanctions
  FOR EACH ROW WHEN (NEW.revoked_at IS NULL) EXECUTE FUNCTION public.notify_account_change();
CREATE TRIGGER sanction_revocation_notification AFTER UPDATE OF revoked_at ON public.user_sanctions
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.notify_account_change();

-- Solo el destinatario ve el contenido. No aceptar enlaces ni suplantar otros eventos.
CREATE OR REPLACE FUNCTION public.notify_user(p_user_id uuid,p_type text,p_title text,p_body text,p_data jsonb DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE notice uuid;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Administración con MFA requerida' USING ERRCODE='42501';
  END IF;
  IF p_type IS DISTINCT FROM 'admin_message' OR p_data IS NOT NULL OR
     coalesce(length(btrim(p_title)),0) NOT BETWEEN 1 AND 100 OR
     coalesce(length(btrim(p_body)),0) NOT BETWEEN 1 AND 1000 OR
     NOT EXISTS (SELECT FROM public.profiles WHERE id=p_user_id AND role='player') THEN
    RAISE EXCEPTION 'Mensaje no válido' USING ERRCODE='22023';
  END IF;
  -- Serializar por administrador, incluso si hay varios procesos web.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('admin_message:'||auth.uid()::text,0));
  IF EXISTS (SELECT FROM public.admin_audit_log
             WHERE admin_id=auth.uid() AND action='admin_message_sent'
               AND created_at>clock_timestamp()-interval '1 minute'
             HAVING count(*)>=10 OR bool_or(target_id=p_user_id::text)) THEN
    RAISE EXCEPTION 'Espera antes de enviar otro mensaje' USING ERRCODE='54000';
  END IF;
  INSERT INTO public.notifications(user_id,type,title,body)
    VALUES(p_user_id,p_type,btrim(p_title),btrim(p_body)) RETURNING id INTO notice;
  INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,details)
    VALUES(auth.uid(),'admin_message_sent','user',p_user_id::text,jsonb_build_object('notificationId',notice));
  RETURN notice;
END $$;
REVOKE ALL ON FUNCTION public.notify_user(uuid,text,text,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.notify_user(uuid,text,text,text,jsonb) TO authenticated;
ALTER POLICY "Admins can create notifications for broadcasts" ON public.notifications TO authenticated
  WITH CHECK (public.is_admin() AND auth.jwt()->>'aal'='aal2' AND type <> 'admin_message');

-- La RPC histórica para el equipo tampoco debe eludir MFA ni simular un mensaje individual.
CREATE OR REPLACE FUNCTION public.notify_admins(p_type text,p_title text,p_body text,p_data jsonb DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE inserted_count integer;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
    OR p_type='admin_message' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.notifications(user_id,type,title,body,data)
    SELECT id,p_type,p_title,p_body,p_data FROM public.profiles WHERE role='admin';
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN inserted_count;
END $$;
REVOKE ALL ON FUNCTION public.notify_admins(text,text,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.notify_admins(text,text,text,jsonb) TO authenticated;

-- Conservar el contrato del dispatcher y el bloqueo concurrente. No enviar el
-- contenido del mensaje privado ni el detalle de los ajustes al proveedor.
CREATE OR REPLACE FUNCTION public.claim_notification_outbox(p_limit integer DEFAULT 50)
RETURNS TABLE(id uuid,notification_id uuid,user_id uuid,title text,body text,data jsonb,attempts integer,claim_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT o.id FROM public.notification_outbox o
    WHERE (o.status='pending' AND o.available_at<=now())
       OR (o.status='processing' AND o.claimed_at<now()-interval '5 minutes')
    ORDER BY o.created_at FOR UPDATE SKIP LOCKED LIMIT least(greatest(p_limit,1),200)
  ), claimed AS (
    UPDATE public.notification_outbox o SET status='processing', claimed_at=now(),
      claim_token=gen_random_uuid(), attempts=o.attempts+1, updated_at=now()
    FROM candidates c WHERE o.id=c.id RETURNING o.*
  )
  SELECT c.id,c.notification_id,c.user_id,
    CASE n.type WHEN 'admin_message' THEN 'Mensaje de administración'
                WHEN 'balance_adjustment' THEN 'Actualización de saldo' ELSE n.title END,
    CASE n.type WHEN 'admin_message' THEN 'Tienes un mensaje en tu bandeja.'
                WHEN 'balance_adjustment' THEN 'Consulta tu billetera para ver el detalle.' ELSE n.body END,
    CASE n.type WHEN 'admin_message' THEN NULL::jsonb
                WHEN 'balance_adjustment' THEN '{"url":"/wallet"}'::jsonb ELSE n.data END,
    c.attempts,c.claim_token
  FROM claimed c JOIN public.notifications n ON n.id=c.notification_id;
END $$;
REVOKE ALL ON FUNCTION public.claim_notification_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox(integer) TO service_role;
