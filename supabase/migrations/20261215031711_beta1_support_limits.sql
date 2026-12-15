-- Solo beta. Las solicitudes de ayuda no exponen al panel ninguna fila de juego.
BEGIN;
-- La lectura del panel requiere la misma garantía que las acciones de soporte.
ALTER POLICY "Admins view issue tickets" ON public.issue_tickets TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal'='aal2'));
ALTER POLICY "Admins view issue messages" ON public.issue_ticket_messages TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal'='aal2'));
ALTER POLICY "Admins view issue attachments" ON public.issue_ticket_attachments TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal'='aal2'));
ALTER POLICY "Admins view issue adjustments" ON public.issue_ticket_adjustments TO authenticated
  USING ((SELECT public.is_admin() AND auth.jwt()->>'aal'='aal2'));
CREATE POLICY beta_issue_files_mfa ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
  USING (bucket_id<>'issue-attachments' OR (SELECT public.is_admin() IS FALSE OR auth.jwt()->>'aal'='aal2'));

REVOKE ALL ON public.table_help_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT(user_id,room_id,reason,message), UPDATE(status,resolved_at,admin_notes)
  ON public.table_help_requests TO authenticated;
ALTER POLICY "Admins can view all help requests" ON public.table_help_requests TO authenticated
  USING ((SELECT public.is_admin()) AND (SELECT auth.jwt()->>'aal')='aal2');
ALTER POLICY "Admins can update help requests" ON public.table_help_requests TO authenticated
  USING ((SELECT public.is_admin()) AND (SELECT auth.jwt()->>'aal')='aal2')
  WITH CHECK ((SELECT public.is_admin()) AND (SELECT auth.jwt()->>'aal')='aal2');
-- Si hay duplicados históricos, detener la migración y revisar sin borrar solicitudes.
CREATE UNIQUE INDEX beta_help_one_open ON public.table_help_requests(user_id,room_id)
  WHERE status IN ('pending','attending');
CREATE INDEX beta_support_attachments_user_time ON public.support_attachments(uploaded_by,created_at);

CREATE FUNCTION public.beta_validate_help() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
       OR OLD.status NOT IN ('pending','attending') OR NEW.status NOT IN ('attending','resolved','dismissed')
    THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
    IF NEW.status IN ('resolved','dismissed') THEN
      NEW.resolved_at:=clock_timestamp();
      NEW.resolved_by:=auth.uid();
    ELSE
      NEW.resolved_at:=NULL;
      NEW.resolved_by:=NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM NEW.user_id OR NEW.status IS DISTINCT FROM 'pending'
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id=auth.uid() AND role='player' AND is_banned IS FALSE)
  THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  PERFORM FROM public.table_seats WHERE user_id=auth.uid() AND room_id=NEW.room_id
    AND last_seen_at>clock_timestamp()-interval '2 minutes' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Asiento no disponible' USING ERRCODE='42501'; END IF;
  IF char_length(NEW.message)>500 THEN RAISE EXCEPTION 'Máximo 500 caracteres' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.beta_validate_help() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER beta_validate_help BEFORE INSERT OR UPDATE ON public.table_help_requests
  FOR EACH ROW EXECUTE FUNCTION public.beta_validate_help();

-- AFTER INSERT deja pasar un reintento ON CONFLICT DO NOTHING sin gastar otra
-- plaza. El bloqueo por autor serializa tickets distintos y escrituras directas por RPC.
CREATE FUNCTION public.beta_support_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; amount integer; max_count integer;
BEGIN
  IF TG_TABLE_NAME='support_attachments' THEN
    actor:=NEW.uploaded_by;
  ELSE
    IF TG_TABLE_NAME='support_messages' THEN
      IF NEW.from_admin THEN RETURN NULL; END IF;
    END IF;
    actor:=NEW.user_id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME||':'||actor,0));
  CASE TG_TABLE_NAME
    WHEN 'issue_tickets' THEN
      max_count:=3;
      SELECT count(*) INTO amount FROM public.issue_tickets
        WHERE user_id=actor AND category<>'beta_bug' AND created_at>=now()-interval '10 minutes';
    WHEN 'table_help_requests' THEN
      max_count:=3;
      SELECT count(*) INTO amount FROM public.table_help_requests
        WHERE user_id=actor AND created_at>=now()-interval '10 minutes';
    WHEN 'support_tickets' THEN
      max_count:=3;
      SELECT count(*) INTO amount FROM public.support_tickets
        WHERE user_id=actor AND created_at>=now()-interval '10 minutes';
    WHEN 'support_messages' THEN
      max_count:=30;
      SELECT count(*) INTO amount FROM public.support_messages
        WHERE user_id=actor AND NOT from_admin AND created_at>=now()-interval '1 minute';
    WHEN 'support_attachments' THEN
      max_count:=10;
      SELECT count(*) INTO amount FROM public.support_attachments
        WHERE uploaded_by=actor AND created_at>=now()-interval '10 minutes';
  END CASE;
  IF amount>max_count THEN RAISE EXCEPTION 'beta_limit' USING ERRCODE='P0429'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.beta_support_quota() FROM PUBLIC, anon, authenticated, service_role;
-- Los informes de texto y de voz ya comparten su propia cuota y recibos.
CREATE TRIGGER beta_issue_quota AFTER INSERT ON public.issue_tickets
  FOR EACH ROW WHEN (NEW.category<>'beta_bug') EXECUTE FUNCTION public.beta_support_quota();
CREATE TRIGGER beta_help_quota AFTER INSERT ON public.table_help_requests
  FOR EACH ROW EXECUTE FUNCTION public.beta_support_quota();
CREATE TRIGGER beta_ticket_quota AFTER INSERT ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.beta_support_quota();
CREATE TRIGGER beta_message_quota AFTER INSERT ON public.support_messages
  FOR EACH ROW EXECUTE FUNCTION public.beta_support_quota();
CREATE TRIGGER beta_attachment_quota AFTER INSERT ON public.support_attachments
  FOR EACH ROW EXECUTE FUNCTION public.beta_support_quota();
COMMIT;
