-- NOTIF-08/09. La bandeja no se filtra. Sin preferencias se conserva el envío
-- habitual, sujeto al permiso y la suscripción del dispositivo.
CREATE TABLE public.push_preferences (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN
    ('invites','friends','messages','wallet','support','account','admin','promotions','announcements','other')),
  enabled boolean NOT NULL,
  enabled_since timestamptz NOT NULL DEFAULT '-infinity',
  PRIMARY KEY(user_id,category)
);
ALTER TABLE public.push_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT(user_id,category,enabled), UPDATE(user_id,category,enabled)
  ON public.push_preferences TO authenticated;
CREATE POLICY own_push_preferences ON public.push_preferences TO authenticated
  USING (user_id=(SELECT auth.uid())) WITH CHECK (user_id=(SELECT auth.uid()));

-- Un aviso creado antes de reactivar una categoría nunca se recupera al
-- volver a encenderla, aunque el dispatcher estuviera apagado todo el tiempo.
CREATE FUNCTION public.stamp_push_preference() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (OLD.user_id,OLD.category) IS DISTINCT FROM (NEW.user_id,NEW.category) THEN
    RAISE EXCEPTION 'Preferencia no transferible' USING ERRCODE='42501';
  END IF;
  IF NEW.enabled AND NOT OLD.enabled THEN NEW.enabled_since := statement_timestamp(); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.stamp_push_preference() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER stamp_push_preference BEFORE UPDATE ON public.push_preferences
  FOR EACH ROW EXECUTE FUNCTION public.stamp_push_preference();

ALTER TABLE public.notifications
  ALTER COLUMN created_at SET DEFAULT statement_timestamp();
ALTER TABLE public.notification_outbox
  DROP CONSTRAINT notification_outbox_status_check,
  ADD CONSTRAINT notification_outbox_status_check CHECK (status IN ('pending','processing','accepted','failed','skipped')),
  ALTER COLUMN created_at SET DEFAULT statement_timestamp();

CREATE FUNCTION public.push_category(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN kind='game_invite' THEN 'invites'
    WHEN kind IN ('friend_request','friend_accepted','friend_removed') THEN 'friends'
    WHEN kind='direct_message' THEN 'messages'
    WHEN kind IN ('wallet_update','balance_adjustment','transfer_received','withdraw_success')
      OR kind ~ '^(deposit|withdrawal)_' THEN 'wallet'
    WHEN kind IN ('support_reply','issue_reply') THEN 'support'
    WHEN kind IN ('sanction_applied','sanction_revoked','account_banned','account_unbanned','security') THEN 'account'
    WHEN kind='admin_message' THEN 'admin'
    WHEN kind='promo' THEN 'promotions'
    WHEN kind IN ('system_announcement','maintenance') THEN 'announcements'
    ELSE 'other' END
$$;
REVOKE ALL ON FUNCTION public.push_category(text) FROM PUBLIC, anon, authenticated;

-- Un lote acotado por llamada. Omitir es terminal, sin consumir intentos ni
-- tocar reservas vigentes. Las filas omitidas no se devuelven al dispatcher.
CREATE OR REPLACE FUNCTION public.claim_notification_outbox(p_limit integer DEFAULT 50)
RETURNS TABLE(id uuid,notification_id uuid,user_id uuid,title text,body text,data jsonb,attempts integer,claim_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT o.id, CASE
      WHEN least(o.created_at,n.created_at) <= statement_timestamp() -
        CASE WHEN n.type='game_invite' THEN interval '15 minutes' ELSE interval '24 hours' END
        THEN 'expired'
      WHEN NOT p.enabled OR least(o.created_at, n.created_at) < p.enabled_since THEN 'muted'
    END AS skip_reason
    FROM public.notification_outbox o
    JOIN public.notifications n ON n.id=o.notification_id AND n.user_id=o.user_id
    LEFT JOIN public.push_preferences p ON p.user_id=o.user_id AND p.category=public.push_category(n.type)
    WHERE (o.status='pending' AND o.available_at<=statement_timestamp())
       OR (o.status='processing' AND o.claimed_at<statement_timestamp()-interval '5 minutes')
    ORDER BY o.created_at,o.id FOR UPDATE OF o SKIP LOCKED LIMIT least(greatest(p_limit,1),200)
  ), claimed AS (
    UPDATE public.notification_outbox o SET
      status=CASE WHEN c.skip_reason IS NULL THEN 'processing' ELSE 'skipped' END,
      claimed_at=CASE WHEN c.skip_reason IS NULL THEN statement_timestamp() END,
      claim_token=CASE WHEN c.skip_reason IS NULL THEN gen_random_uuid() END,
      attempts=o.attempts + CASE WHEN c.skip_reason IS NULL THEN 1 ELSE 0 END,
      last_error=c.skip_reason, updated_at=statement_timestamp()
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
  FROM claimed c JOIN public.notifications n ON n.id=c.notification_id
  WHERE c.status='processing';
END $$;
REVOKE ALL ON FUNCTION public.claim_notification_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox(integer) TO service_role;
