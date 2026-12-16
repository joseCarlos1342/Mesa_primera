-- No añadir trabajo a las transacciones financieras que escriben server_alerts.
-- La supervisión agrupa críticas recientes en una transacción independiente.
CREATE TABLE public.server_alert_inbox_receipts (
  alert_id uuid PRIMARY KEY REFERENCES public.server_alerts(id) ON DELETE CASCADE
);
ALTER TABLE public.server_alert_inbox_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.server_alert_inbox_receipts FROM PUBLIC, anon, authenticated, service_role;

-- Un fallo del proveedor no debe generar nuevos envíos al mismo proveedor.
CREATE OR REPLACE TRIGGER notifications_enqueue_outbox AFTER INSERT ON public.notifications
  FOR EACH ROW WHEN (NEW.type <> 'server_alert') EXECUTE FUNCTION public.enqueue_notification_outbox();

CREATE INDEX notification_outbox_accepted_time ON public.notification_outbox(accepted_at)
  WHERE status='accepted';
CREATE INDEX notification_outbox_failed_time ON public.notification_outbox(failed_at)
  WHERE status='failed';
CREATE INDEX notification_outbox_processing_time ON public.notification_outbox(claimed_at)
  WHERE status='processing';

CREATE FUNCTION public.monitor_notification_delivery()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  cutoff timestamptz := statement_timestamp()-interval '5 minutes';
  delivery text := 'ok';
  critical boolean;
BEGIN
  IF NOT EXISTS (SELECT FROM public.notification_outbox WHERE status='accepted' AND accepted_at>=cutoff) THEN
    IF EXISTS (SELECT FROM public.notification_outbox WHERE status='pending' AND available_at<cutoff)
       OR EXISTS (SELECT FROM public.notification_outbox WHERE status='processing' AND claimed_at<cutoff) THEN
      delivery := 'stalled';
    ELSIF EXISTS (SELECT FROM public.notification_outbox WHERE status='failed' AND failed_at>=cutoff OFFSET 2) THEN
      delivery := 'failed';
    END IF;
  END IF;

  WITH fresh AS (
    INSERT INTO public.server_alert_inbox_receipts(alert_id)
    SELECT a.id FROM public.server_alerts a
    WHERE a.severity='critical' AND NOT a.resolved
      AND a.created_at>=statement_timestamp()-interval '15 minutes'
      AND NOT EXISTS (SELECT FROM public.server_alert_inbox_receipts r WHERE r.alert_id=a.id)
    ORDER BY a.id
    ON CONFLICT DO NOTHING RETURNING alert_id
  )
  SELECT EXISTS(SELECT FROM fresh) INTO critical;

  IF critical THEN
    INSERT INTO public.notifications(user_id,type,title,body)
      SELECT id,'server_alert','Alerta crítica del servidor',
        'Hay incidencias nuevas. Revisa el registro del servidor.'
      FROM public.profiles WHERE role='admin';
  END IF;
  RETURN jsonb_build_object('delivery',delivery,'critical',critical);
END $$;
REVOKE ALL ON FUNCTION public.monitor_notification_delivery() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitor_notification_delivery() TO service_role;
