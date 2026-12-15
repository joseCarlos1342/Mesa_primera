-- Solo para el proyecto exclusivo de Beta 1. La campaña nace sin activar.
BEGIN;
CREATE TABLE public.beta_campaign (
  campaign text PRIMARY KEY DEFAULT 'beta1-demo' CHECK (campaign = 'beta1-demo'),
  target text NOT NULL CHECK (target IN ('local','beta1-demo')),
  enabled boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  CHECK (isfinite(starts_at) AND isfinite(ends_at) AND starts_at < ends_at)
);
ALTER TABLE public.beta_campaign ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_campaign FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.beta_campaign_active(p_target text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT FROM public.beta_campaign WHERE target=p_target AND enabled
    AND starts_at <= statement_timestamp() AND ends_at > statement_timestamp());
$$;
REVOKE ALL ON FUNCTION public.beta_campaign_active(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.beta_campaign_active(text) TO service_role;

-- Examinar el resultado del upsert. Reanudar una mano ya iniciada y
-- finalizarla siguen siendo posibles después de pausar o cerrar la campaña.
CREATE FUNCTION public.beta_guard_new_game() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE campaign public.beta_campaign%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' AND OLD.status='in_progress' THEN RETURN NEW; END IF;
  SELECT * INTO campaign FROM public.beta_campaign FOR SHARE;
  IF NOT FOUND OR NOT campaign.enabled OR clock_timestamp()<campaign.starts_at
    OR clock_timestamp()>=campaign.ends_at THEN
    RAISE EXCEPTION 'Beta 1 cerrada para nuevas manos' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_new_game() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER beta_guard_new_game AFTER INSERT OR UPDATE OF status ON public.games
  FOR EACH ROW WHEN (NEW.status='in_progress') EXECUTE FUNCTION public.beta_guard_new_game();

-- El privilegio BYPASSRLS no permite saltarse los permisos de tabla.
REVOKE ALL ON public.wallets, public.ledger, public.transactions, public.deposit_requests,
  public.withdrawal_requests, public.player_transfers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.wallets, public.ledger, public.transactions, public.deposit_requests,
  public.withdrawal_requests, public.player_transfers TO authenticated, service_role;
REVOKE ALL ON SEQUENCE public.ledger_sequence_seq FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS "Users can update own wallet (via triggers only)" ON public.wallets;
DROP POLICY IF EXISTS "Admins can insert transactions (deposits/withdrawals)" ON public.transactions;
DROP POLICY IF EXISTS "Users can insert own transactions" ON public.transactions;
DROP POLICY IF EXISTS "Users can insert their own deposit requests" ON public.deposit_requests;
DROP POLICY IF EXISTS "Users can insert their own withdrawal requests" ON public.withdrawal_requests;
DROP POLICY IF EXISTS "Admins can manage deposit requests" ON public.deposit_requests;
DROP POLICY IF EXISTS "Admins can manage withdrawal requests" ON public.withdrawal_requests;

-- Una política permisiva anterior no debe reabrir la carga de comprobantes.
CREATE POLICY beta_no_deposit_files ON storage.objects AS RESTRICTIVE
  FOR ALL TO anon, authenticated USING (bucket_id <> 'deposits') WITH CHECK (bucket_id <> 'deposits');

REVOKE ALL ON FUNCTION
  public.admin_adjust_user_balance(uuid,integer,text),
  public.approve_admin_investigation_compensation(uuid),
  public.propose_admin_investigation_compensation(uuid,uuid,integer,text),
  public.resolve_support_issue_adjustment(uuid,integer,text),
  public.process_admin_transaction(uuid,text),
  public.claim_bonus(integer),
  public.record_ledger_entry(uuid,bigint,text,text,uuid),
  public.award_pot(uuid,bigint,bigint,uuid),
  public.transfer_between_players(uuid,integer,text,uuid),
  public.transfer_from_table(uuid,uuid,text,uuid,bigint),
  public.transfer_from_wallet(uuid,uuid,bigint)
FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.wallets ALTER COLUMN currency SET DEFAULT 'DEMO';
-- Una sola campaña. Cambiar las fechas o pausar no renueva los cupos.
CREATE UNIQUE INDEX beta_one_credit_per_player ON public.ledger(user_id,type)
  WHERE type IN ('demo_welcome','demo_recharge');

-- Conservar la RPC atómica del motor como implementación interna. La interfaz
-- pública ya no puede emitir depósitos, transferencias ni ajustes.
ALTER FUNCTION public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  RENAME TO beta_post_internal;
ALTER FUNCTION public.beta_post_internal(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  SET search_path = '';
REVOKE ALL ON FUNCTION public.beta_post_internal(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.process_ledger_entry(
  p_user_id uuid, p_amount_cents integer, p_type text, p_direction text,
  p_game_id uuid DEFAULT NULL, p_table_id uuid DEFAULT NULL, p_description text DEFAULT NULL,
  p_reference_id text DEFAULT NULL, p_counterpart_id uuid DEFAULT NULL,
  p_approved_by uuid DEFAULT NULL, p_metadata jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_game_id IS NULL OR nullif(btrim(p_reference_id),'') IS NULL
     OR p_reference_id LIKE 'beta1:%'
     OR ((p_type IN ('bet','rake') AND p_direction='debit')
      OR (p_type IN ('win','refund') AND p_direction='credit')) IS NOT TRUE
     OR NOT EXISTS (SELECT FROM public.ledger WHERE user_id=p_user_id AND type='demo_welcome')
  THEN RAISE EXCEPTION 'Movimiento ajeno al juego de Beta 1' USING ERRCODE='42501'; END IF;
  RETURN public.beta_post_internal(p_user_id,p_amount_cents,p_type,p_direction,p_game_id,p_table_id,
    p_description,p_reference_id,p_counterpart_id,p_approved_by,p_metadata);
END $$;
REVOKE ALL ON FUNCTION public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  TO service_role;

-- RPC financiera exclusiva de emisión. La sesión fija la identidad, la base
-- fija la cuantía y el asiento inmutable es también el recibo de la operación.
CREATE FUNCTION public.claim_beta_credit(p_kind text, p_operation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  amount constant integer := 1600000000;
  entry public.ledger%ROWTYPE;
  funds bigint;
  expected bigint;
  start_time timestamptz;
  end_time timestamptz;
BEGIN
  IF player IS NULL OR auth.role() IS DISTINCT FROM 'authenticated'
     OR p_kind IS NULL OR p_kind NOT IN ('welcome','recharge')
     OR (p_kind='welcome') IS DISTINCT FROM (p_operation_id IS NULL) THEN
    RAISE EXCEPTION 'Solicitud de fichas inválida' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.profiles p JOIN auth.users u ON u.id=p.id
    WHERE p.id=player AND p.role='player' AND p.is_banned IS FALSE AND p.has_pin
      AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[0-9]{7,15}$'
      AND p.phone='+'||ltrim(u.phone,'+') AND nullif(u.encrypted_password,'') IS NOT NULL
    FOR SHARE OF p;
  IF NOT FOUND OR public.check_account_eligibility(player) IS NOT NULL THEN
    RAISE EXCEPTION 'Cuenta no habilitada para Beta 1' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(('x'||left(replace(player::text,'-',''),16))::bit(64)::bigint);
  SELECT * INTO entry FROM public.ledger WHERE user_id=player AND type='demo_'||p_kind;
  IF FOUND THEN
    IF entry.metadata->>'operation_id' IS DISTINCT FROM p_operation_id::text THEN
      RAISE EXCEPTION 'Ya utilizaste tu recarga de Beta 1' USING ERRCODE='42501';
    END IF;
  ELSE
    SELECT starts_at,ends_at INTO start_time,end_time FROM public.beta_campaign WHERE enabled FOR SHARE;
    IF NOT FOUND OR public.is_user_seated(player)
       OR EXISTS (SELECT FROM public.game_recovery_checkpoints c JOIN public.games g ON g.id=c.game_id
         WHERE g.status='in_progress' AND player=ANY(c.roster_user_ids))
    THEN
      RAISE EXCEPTION 'Abono no disponible' USING ERRCODE='42501';
    END IF;
    SELECT balance_cents INTO funds FROM public.wallets
      WHERE user_id=player AND currency='DEMO' FOR UPDATE;
    IF funds IS NULL OR (p_kind='welcome' AND EXISTS (SELECT FROM public.ledger WHERE user_id=player))
      OR (p_kind='recharge' AND NOT EXISTS (
        SELECT FROM public.ledger WHERE user_id=player AND type='demo_welcome')) THEN
      RAISE EXCEPTION 'Billetera no habilitada para este abono' USING ERRCODE='42501';
    END IF;
    SELECT coalesce(sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END),0)
      INTO expected FROM public.ledger WHERE user_id=player;
    IF funds <> expected OR funds IS DISTINCT FROM coalesce((SELECT balance_after_cents
        FROM public.ledger WHERE user_id=player ORDER BY sequence DESC LIMIT 1),0) THEN
      RAISE EXCEPTION 'Saldo no conciliado' USING ERRCODE='55000';
    END IF;
    IF clock_timestamp() < start_time OR clock_timestamp() >= end_time THEN
      RAISE EXCEPTION 'Campaña fuera de plazo' USING ERRCODE='42501';
    END IF;
    INSERT INTO public.ledger(user_id,amount_cents,type,direction,balance_before_cents,
        balance_after_cents,reference_id,description,metadata)
      VALUES(player,amount,'demo_'||p_kind,'credit',funds,funds+amount,'beta1:'||p_kind||':'||player,
        CASE p_kind WHEN 'welcome' THEN 'Bienvenida a Beta 1' ELSE 'Recarga gratuita de Beta 1' END,
        jsonb_build_object('campaign','beta1-demo','operation_id',p_operation_id))
      RETURNING * INTO entry;
    UPDATE public.wallets SET balance_cents=entry.balance_after_cents,updated_at=now()
      WHERE user_id=player AND balance_cents=funds;
    IF NOT FOUND THEN RAISE EXCEPTION 'No se confirmó el abono' USING ERRCODE='55000'; END IF;
  END IF;
  RETURN jsonb_build_object('success',true,'ledger_id',entry.id,'amount_cents',entry.amount_cents,
    'balance_after',entry.balance_after_cents,'reference_id',entry.reference_id,'operation_id',p_operation_id);
END $$;
REVOKE ALL ON FUNCTION public.claim_beta_credit(text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_beta_credit(text,uuid) TO authenticated;

-- La función de alta existente sincroniza estos campos tras verificar OTP y PIN.
CREATE FUNCTION public.beta_welcome_on_profile_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.id=auth.uid() AND NEW.role='player' AND NEW.has_pin AND NEW.is_banned IS FALSE
     AND EXISTS (SELECT FROM public.beta_campaign WHERE enabled
       AND starts_at<=now() AND ends_at>now()) THEN
    PERFORM public.claim_beta_credit('welcome');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.beta_welcome_on_profile_sync() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER beta_profile_ready AFTER UPDATE OF has_pin,phone ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.beta_welcome_on_profile_sync();
COMMIT;
