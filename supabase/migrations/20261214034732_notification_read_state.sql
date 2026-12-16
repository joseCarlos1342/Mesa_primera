-- NOTIF-02: read_at conserva la primera lectura y alimenta la bandera legacy.
-- Si solo se conoce la bandera, la fecha es la de conciliación, no la del envío.
UPDATE public.notifications
SET read_at = CASE WHEN is_read THEN coalesce(read_at, statement_timestamp()) ELSE read_at END,
    is_read = (read_at IS NOT NULL OR is_read IS TRUE)
WHERE is_read IS DISTINCT FROM (read_at IS NOT NULL);

CREATE FUNCTION public.sync_notification_read_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.read_at IS NOT NULL THEN
    NEW.read_at := OLD.read_at;
  ELSIF NEW.read_at IS NOT NULL OR NEW.is_read IS TRUE THEN
    NEW.read_at := statement_timestamp();
  END IF;
  NEW.is_read := NEW.read_at IS NOT NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sync_notification_read_state() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER sync_notification_read_state
  BEFORE INSERT OR UPDATE OF read_at, is_read ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.sync_notification_read_state();

ALTER TABLE public.notifications ADD CONSTRAINT notifications_read_state_consistent
  CHECK (is_read IS NOT DISTINCT FROM (read_at IS NOT NULL));
