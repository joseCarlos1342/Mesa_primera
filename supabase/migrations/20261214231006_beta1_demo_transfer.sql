-- Solo beta1-demo. Ninguna de las RPC históricas de dinero se vuelve a habilitar.
BEGIN;
-- El flujo antiguo resolvía destinatarios por teléfono, incluso desde la API.
REVOKE ALL ON FUNCTION public.lookup_user_by_phone(text) FROM PUBLIC, anon, authenticated, service_role;

-- La campaña es única aunque cambie su fecha de cierre. Recibir no consume el cupo.
CREATE UNIQUE INDEX beta_one_send_per_player ON public.ledger(user_id)
  WHERE type='demo_transfer' AND direction='debit';

-- La búsqueda conserva la visibilidad y los diez resultados de la vista social.
-- El apodo exacto debe aparecer aunque haya muchos que contengan el mismo texto.
CREATE OR REPLACE FUNCTION public.search_player_aliases(p_query text)
RETURNS TABLE(id uuid, username text, avatar_url text, level integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.username, p.avatar_url, p.level
  FROM public.profiles p
  WHERE p.role = 'player' AND p.id <> auth.uid()
    AND char_length(btrim(p_query)) BETWEEN 3 AND 20
    AND strpos(lower(p.username), lower(btrim(p_query))) > 0
    AND public.visible_player_alias(p.username,p.phone) IS NOT NULL
  ORDER BY (p.username=btrim(p_query)) DESC, p.username, p.id LIMIT 10
$$;
REVOKE ALL ON FUNCTION public.search_player_aliases(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_player_aliases(text) TO authenticated;

CREATE FUNCTION public.beta_transfer_internal(
  op uuid, sender uuid, recipient uuid, amount bigint, origin_channel text,
  room text, sender_lease uuid, recipient_lease uuid, minimum bigint, target_env text, recipient_alias text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  campaign public.beta_campaign%ROWTYPE;
  previous public.player_transfers%ROWTYPE;
  debit public.ledger%ROWTYPE;
  credit public.ledger%ROWTYPE;
  participant uuid;
  ids uuid[] := ARRAY[least(sender,recipient),greatest(sender,recipient)];
  funds bigint;
  sender_funds bigint;
  recipient_funds bigint;
  seat public.table_seats%ROWTYPE;
  stamp timestamptz;
  ref text := 'beta1:transfer:'||op;
  replay boolean;
BEGIN
  IF op IS NULL OR sender IS NULL OR recipient IS NULL OR sender=recipient
     OR amount IS NULL OR amount NOT BETWEEN 100000 AND 5000000 OR amount%100000<>0
     OR minimum IS NULL OR minimum<5000000
     OR (origin_channel='table' AND (nullif(btrim(room),'') IS NULL OR length(room)>80
       OR sender_lease IS NULL OR recipient_lease IS NULL OR target_env IS NULL))
  THEN RAISE EXCEPTION 'Solicitud inválida'; END IF;

  -- Mismo orden que bienvenida, recarga y admisión. Se comprueban ambas cuentas
  -- sin depender de la visibilidad de sanciones que tenga el emisor sobre la otra.
  FOREACH participant IN ARRAY ids LOOP
    PERFORM 1 FROM public.profiles p JOIN auth.users u ON u.id=p.id
      WHERE p.id=participant AND p.role='player' AND p.has_pin AND p.is_banned IS FALSE
        AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[0-9]{7,15}$'
        AND p.phone='+'||ltrim(u.phone,'+') AND nullif(u.encrypted_password,'') IS NOT NULL
      FOR SHARE OF p;
    IF NOT FOUND OR EXISTS (SELECT FROM public.user_sanctions s
        WHERE s.user_id=participant AND s.revoked_at IS NULL
          AND s.sanction_type IN ('full_suspension','permanent_ban')
          AND s.starts_at<=clock_timestamp() AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp()))
      OR NOT EXISTS (SELECT FROM public.ledger WHERE user_id=participant AND type='demo_welcome'
        AND reference_id='beta1:welcome:'||participant)
    THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
  END LOOP;
  FOREACH participant IN ARRAY ids LOOP
    PERFORM pg_advisory_xact_lock(('x'||left(replace(participant::text,'-',''),16))::bit(64)::bigint);
  END LOOP;

  SELECT * INTO previous FROM public.player_transfers WHERE operation_id=op;
  replay:=FOUND;
  IF replay THEN
    IF previous.sender_id<>sender OR previous.recipient_id<>recipient OR previous.amount_cents<>amount
      OR previous.origin<>origin_channel OR previous.room_id IS DISTINCT FROM room
    THEN RAISE EXCEPTION 'Operación en conflicto'; END IF;
    SELECT * INTO STRICT debit FROM public.ledger WHERE id=previous.debit_ledger_id
      AND type='demo_transfer' AND user_id=sender AND direction='debit' AND reference_id=ref AND amount_cents=amount;
    SELECT * INTO STRICT credit FROM public.ledger WHERE id=previous.credit_ledger_id
      AND type='demo_transfer' AND user_id=recipient AND direction='credit' AND reference_id=ref AND amount_cents=amount;
  ELSE
    IF EXISTS (SELECT FROM public.ledger WHERE user_id=sender AND type='demo_transfer' AND direction='debit')
    THEN RAISE EXCEPTION 'Envío ya utilizado'; END IF;
    -- El nombre de la sala viene del cliente. Antes de abonar se exige que
    -- corresponda al apodo público de la cuenta que ocupa esa plaza.
    IF origin_channel='table' AND NOT EXISTS (SELECT FROM public.profiles p
       WHERE p.id=recipient AND public.visible_player_alias(p.username,p.phone)=recipient_alias
         AND nullif(btrim(recipient_alias),'') IS NOT NULL)
    THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
    SELECT * INTO campaign FROM public.beta_campaign WHERE enabled FOR SHARE;
    IF NOT FOUND OR (origin_channel='table' AND campaign.target<>target_env)
      OR EXISTS (SELECT FROM public.game_recovery_checkpoints c JOIN public.games g ON g.id=c.game_id
          WHERE g.status='in_progress' AND c.roster_user_ids && ids)
    THEN RAISE EXCEPTION 'Envío no disponible'; END IF;

    FOREACH participant IN ARRAY ids LOOP
      SELECT balance_cents INTO funds FROM public.wallets WHERE user_id=participant AND currency='DEMO' FOR UPDATE;
      IF funds IS NULL OR funds<0 OR funds IS DISTINCT FROM
          (SELECT balance_after_cents FROM public.ledger WHERE user_id=participant ORDER BY sequence DESC LIMIT 1)
        OR funds IS DISTINCT FROM (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END)
           FROM public.ledger WHERE user_id=participant)
      THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
      IF participant=sender THEN sender_funds:=funds; ELSE recipient_funds:=funds; END IF;
    END LOOP;
    IF sender_funds-amount<minimum THEN RAISE EXCEPTION 'Saldo insuficiente'; END IF;

    -- Una baja concurrente espera hasta que el envío se confirme. Las altas
    -- también están serializadas por los dos bloqueos por cuenta.
    PERFORM 1 FROM public.table_seats WHERE user_id=ANY(ids) ORDER BY user_id FOR UPDATE;
    stamp:=clock_timestamp();
    IF stamp<campaign.starts_at OR stamp>=campaign.ends_at THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
    FOREACH participant IN ARRAY ids LOOP
      SELECT * INTO seat FROM public.table_seats
        WHERE user_id=participant AND last_seen_at>stamp-interval '2 minutes';
      IF (origin_channel='wallet' AND FOUND)
        OR (origin_channel='table' AND (NOT FOUND OR seat.room_id<>room OR
          seat.beta_lease_id IS DISTINCT FROM (CASE WHEN participant=sender THEN sender_lease ELSE recipient_lease END)))
      THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
    END LOOP;

    INSERT INTO public.ledger(user_id,counterpart_id,type,direction,amount_cents,
      balance_before_cents,balance_after_cents,reference_id,description)
      VALUES(sender,recipient,'demo_transfer','debit',amount,sender_funds,sender_funds-amount,ref,'Envío de fichas de Beta 1')
      RETURNING * INTO debit;
    INSERT INTO public.ledger(user_id,counterpart_id,type,direction,amount_cents,
      balance_before_cents,balance_after_cents,reference_id,description)
      VALUES(recipient,sender,'demo_transfer','credit',amount,recipient_funds,recipient_funds+amount,ref,'Fichas recibidas de Beta 1')
      RETURNING * INTO credit;
    UPDATE public.wallets SET balance_cents=debit.balance_after_cents,updated_at=stamp
      WHERE user_id=sender AND balance_cents=sender_funds;
    IF NOT FOUND THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
    UPDATE public.wallets SET balance_cents=credit.balance_after_cents,updated_at=stamp
      WHERE user_id=recipient AND balance_cents=recipient_funds;
    IF NOT FOUND THEN RAISE EXCEPTION 'Envío no disponible'; END IF;
    INSERT INTO public.player_transfers(operation_id,sender_id,recipient_id,amount_cents,origin,room_id,
      shared_table_recently,debit_ledger_id,credit_ledger_id,sender_balance_after)
      VALUES(op,sender,recipient,amount,origin_channel,room,origin_channel='table',debit.id,credit.id,debit.balance_after_cents);
  END IF;
  RETURN jsonb_build_object('success',true,'idempotent',replay,'operation_id',op,
    'sender_id',sender,'recipient_id',recipient,'amount_cents',amount,'sender_balance_after',debit.balance_after_cents,
    'recipient_balance_after',credit.balance_after_cents,'sender_cursor',debit.sequence,'recipient_cursor',credit.sequence);
END $$;
REVOKE ALL ON FUNCTION public.beta_transfer_internal(uuid,uuid,uuid,bigint,text,text,uuid,uuid,bigint,text,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.transfer_beta_wallet(p_operation_id uuid,p_recipient_id uuid,p_amount_cents bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.beta_transfer_internal(p_operation_id,auth.uid(),p_recipient_id,p_amount_cents,
      'wallet',NULL,NULL,NULL,5000000,NULL,NULL) - ARRAY['recipient_balance_after','sender_cursor','recipient_cursor'];
$$;
REVOKE ALL ON FUNCTION public.transfer_beta_wallet(uuid,uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_beta_wallet(uuid,uuid,bigint) TO authenticated;

CREATE FUNCTION public.transfer_beta_table(p_operation_id uuid,p_sender_id uuid,p_recipient_id uuid,p_amount_cents bigint,
  p_room_id text,p_sender_lease uuid,p_recipient_lease uuid,p_min_entry bigint,p_target text,p_recipient_alias text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.beta_transfer_internal(p_operation_id,p_sender_id,p_recipient_id,p_amount_cents,
    'table',p_room_id,p_sender_lease,p_recipient_lease,p_min_entry,p_target,p_recipient_alias);
$$;
REVOKE ALL ON FUNCTION public.transfer_beta_table(uuid,uuid,uuid,bigint,text,uuid,uuid,bigint,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_beta_table(uuid,uuid,uuid,bigint,text,uuid,uuid,bigint,text,text) TO service_role;
COMMIT;
