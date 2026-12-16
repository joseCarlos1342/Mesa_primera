-- SEG-03. La sesión web y el acceso directo por PostgREST comparten el límite.
REVOKE ALL ON public.broadcast_messages, public.broadcast_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.broadcast_messages, public.broadcast_deliveries TO authenticated;
ALTER POLICY "Admins can create broadcast messages" ON public.broadcast_messages TO authenticated
  WITH CHECK (admin_id = auth.uid() AND public.is_admin() AND auth.jwt()->>'aal' = 'aal2');
ALTER POLICY "Admins can create broadcast deliveries" ON public.broadcast_deliveries TO authenticated
  WITH CHECK (public.is_admin() AND auth.jwt()->>'aal' = 'aal2');
ALTER POLICY "Admins can view broadcast history" ON public.broadcast_messages TO authenticated
  USING (public.is_admin() AND auth.jwt()->>'aal' = 'aal2');
ALTER POLICY "Admins can view delivery details" ON public.broadcast_deliveries TO authenticated
  USING (public.is_admin() AND auth.jwt()->>'aal' = 'aal2');

-- Las notificaciones sociales usan notify_social_user o triggers, no INSERT libre.
REVOKE ALL ON public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE, UPDATE(read_at,is_read) ON public.notifications TO authenticated;
DROP POLICY "Users can insert notifications for their friends" ON public.notifications;
ALTER POLICY "Admins can create notifications for broadcasts" ON public.notifications TO authenticated
  WITH CHECK (public.is_admin() AND auth.jwt()->>'aal' = 'aal2');
-- INSERT ... RETURNING de la web necesita ver las filas de la difusión, no mensajes privados.
CREATE POLICY broadcast_receipts_aal2 ON public.notifications FOR SELECT TO authenticated
  USING (broadcast_id IS NOT NULL AND public.is_admin() AND auth.jwt()->>'aal' = 'aal2');

-- SEG-04. Conservar exactamente la transacción financiera y su bloqueo de ticket.
ALTER FUNCTION public.resolve_support_issue_adjustment(uuid,integer,text)
  RENAME TO apply_support_adjustment_internal;
REVOKE ALL ON FUNCTION public.apply_support_adjustment_internal(uuid,integer,text)
  FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.apply_support_adjustment_internal(uuid,integer,text) SET search_path = '';

CREATE FUNCTION public.resolve_support_issue_adjustment(p_ticket_id uuid, p_delta_cents integer, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF p_ticket_id IS NULL OR p_delta_cents IS NULL OR p_reason IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','Ajuste inválido');
  END IF;
  RETURN public.apply_support_adjustment_internal(p_ticket_id,p_delta_cents,p_reason);
END $$;
REVOKE ALL ON FUNCTION public.resolve_support_issue_adjustment(uuid,integer,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_support_issue_adjustment(uuid,integer,text) TO authenticated;
