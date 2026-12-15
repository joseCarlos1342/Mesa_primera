-- Solo beta1-demo. La misma cuenta no puede recargar entre la lectura
-- del saldo de entrada y el momento en que se considera sentada.
BEGIN;
REVOKE ALL ON FUNCTION public.cancel_admin_investigation_compensation(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Una salida tardía de la misma sala tampoco libera una reserva posterior.
ALTER TABLE public.table_seats ADD COLUMN beta_lease_id uuid DEFAULT gen_random_uuid() NOT NULL;
REVOKE ALL ON public.table_seats FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, DELETE ON public.table_seats TO service_role;

CREATE FUNCTION public.reserve_beta_seat(
  p_user_id uuid, p_room_id text, p_target text, p_min_entry bigint, p_lease_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  campaign public.beta_campaign%ROWTYPE;
  funds bigint;
  latest public.ledger%ROWTYPE;
  stamp timestamptz;
BEGIN
  IF p_user_id IS NULL OR p_lease_id IS NULL OR nullif(btrim(p_room_id),'') IS NULL
    OR length(p_room_id)>80 OR p_min_entry IS NULL OR p_min_entry<5000000
  THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.profiles
    WHERE id=p_user_id AND role='player' AND is_banned IS FALSE AND has_pin FOR SHARE;
  IF NOT FOUND OR public.check_account_eligibility(p_user_id) IS NOT NULL THEN RETURN NULL; END IF;

  -- Misma clave y orden de bloqueo que claim_beta_credit. Una recarga que
  -- obtuvo el turno antes ya figura en el cursor que devolveremos.
  PERFORM pg_advisory_xact_lock(('x'||left(replace(p_user_id::text,'-',''),16))::bit(64)::bigint);
  SELECT * INTO campaign FROM public.beta_campaign WHERE target=p_target AND enabled FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM public.ledger WHERE user_id=p_user_id
        AND type='demo_welcome' AND reference_id='beta1:welcome:'||p_user_id)
    OR EXISTS (SELECT FROM public.game_recovery_checkpoints c JOIN public.games g ON g.id=c.game_id
        WHERE g.status='in_progress' AND p_user_id=ANY(c.roster_user_ids))
  THEN RETURN NULL; END IF;
  SELECT balance_cents INTO funds FROM public.wallets
    WHERE user_id=p_user_id AND currency='DEMO' FOR UPDATE;
  IF funds IS NULL OR funds < p_min_entry THEN RETURN NULL; END IF;
  SELECT * INTO latest FROM public.ledger WHERE user_id=p_user_id ORDER BY sequence DESC LIMIT 1;
  IF latest.sequence IS NULL OR latest.balance_after_cents IS DISTINCT FROM funds
    OR funds IS DISTINCT FROM (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END)
      FROM public.ledger WHERE user_id=p_user_id)
  THEN RETURN NULL; END IF;

  stamp := clock_timestamp();
  IF stamp<campaign.starts_at OR stamp>=campaign.ends_at THEN RETURN NULL; END IF;
  INSERT INTO public.table_seats AS s(user_id,room_id,seated_at,last_seen_at,beta_lease_id)
    VALUES(p_user_id,p_room_id,stamp,stamp,p_lease_id)
    ON CONFLICT(user_id) DO UPDATE SET
      room_id=p_room_id, beta_lease_id=p_lease_id, last_seen_at=stamp,
      seated_at=CASE WHEN s.beta_lease_id=p_lease_id THEN s.seated_at ELSE stamp END
    WHERE (s.room_id=p_room_id AND s.beta_lease_id=p_lease_id)
      OR s.last_seen_at<=stamp-interval '2 minutes';
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('user_id',p_user_id,'room_id',p_room_id,'lease_id',p_lease_id,
    'balance_cents',funds,'cursor',latest.sequence);
END $$;
REVOKE ALL ON FUNCTION public.reserve_beta_seat(uuid,text,text,bigint,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_beta_seat(uuid,text,text,bigint,uuid) TO service_role;

-- Un heartbeat tardío no puede crear un asiento, reactivarlo tras caducar
-- ni quitárselo a otra sala. El servidor de PostgreSQL proporciona el reloj.
CREATE FUNCTION public.renew_beta_seats(p_room_id text,p_user_ids uuid[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  stamp timestamptz := clock_timestamp();
  renewed integer;
BEGIN
  IF p_room_id IS NULL OR coalesce(cardinality(p_user_ids),0)=0 THEN RETURN false; END IF;
  UPDATE public.table_seats SET last_seen_at=greatest(last_seen_at,stamp)
    WHERE room_id=p_room_id AND user_id=ANY(p_user_ids)
      AND last_seen_at>stamp-interval '2 minutes';
  GET DIAGNOSTICS renewed = ROW_COUNT;
  RETURN renewed=cardinality(p_user_ids);
END $$;
REVOKE ALL ON FUNCTION public.renew_beta_seats(text,uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.renew_beta_seats(text,uuid[]) TO service_role;
COMMIT;
