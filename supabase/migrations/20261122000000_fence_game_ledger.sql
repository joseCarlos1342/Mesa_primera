-- Los cuatro tipos de dinero de mesa deben llevar game_id. El mismo lock
-- compartido y la misma comprobación post-espera usados por el checkpoint
-- serializan cada INSERT con la apertura del incidente. Un recibo idéntico
-- que process_ledger_entry ya confirmó no hace INSERT y sigue siendo legible.
CREATE TRIGGER guard_unfenced_game_money BEFORE INSERT ON public.ledger
  FOR EACH ROW WHEN (NEW.type IN ('bet','win','rake','refund'))
  EXECUTE FUNCTION public.guard_legacy_game_write();

-- Compatibilidad con la firma bigint anterior: guardaba la partida solo en
-- la referencia y metadata. Conservar contrato y referencia histórica; no
-- inferir nunca game_id de metadata suministrada por el cliente.
CREATE OR REPLACE FUNCTION public.award_pot(
  p_winner_id uuid, p_payout_cents bigint, p_rake_cents bigint, p_game_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE wallet public.wallets%ROWTYPE; balance bigint; entry_id uuid;
BEGIN
  -- Mismo lock por usuario y mismo orden (antes de la wallet) que
  -- process_ledger_entry. Sin él una apuesta concurrente ve el saldo anterior.
  PERFORM pg_advisory_xact_lock(('x'||left(replace(p_winner_id::text,'-',''),16))::bit(64)::bigint);
  SELECT * INTO wallet FROM public.wallets WHERE user_id=p_winner_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Wallet not found for user '||p_winner_id); END IF;
  balance:=wallet.balance_cents+p_payout_cents;
  UPDATE public.wallets SET balance_cents=balance,updated_at=now() WHERE id=wallet.id;
  INSERT INTO public.ledger(user_id,game_id,amount_cents,type,direction,balance_after_cents,reference_id,metadata)
    VALUES(p_winner_id,p_game_id,p_payout_cents,'win','credit',balance,p_game_id::text,
      jsonb_build_object('game_id',p_game_id,'rake_cents',p_rake_cents,'gross_pot',p_payout_cents+p_rake_cents))
    RETURNING id INTO entry_id;
  RETURN jsonb_build_object('success',true,'ledger_id',entry_id,'new_balance_cents',balance);
EXCEPTION WHEN OTHERS THEN
  -- Incluye el UPDATE previo de la wallet: se deshace con el INSERT fallido.
  RETURN jsonb_build_object('error',SQLERRM);
END $$;
REVOKE ALL ON FUNCTION public.award_pot(uuid,bigint,bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.award_pot(uuid,bigint,bigint,uuid) TO service_role;

-- Misma RPC y permisos. Conserva las comprobaciones y los recibos del ledger.
CREATE OR REPLACE FUNCTION public.collect_pique_banda_debts(p_payer_id uuid, p_operation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_debt public.pique_banda_debts%ROWTYPE;
  v_user uuid;
  v_last bigint;
  v_wallet bigint;
  v_balance bigint;
  v_debit jsonb;
  v_credit jsonb;
  v_code text;
  v_idempotent boolean := false;
  v_collected jsonb;
  v_remaining bigint;
BEGIN
  IF p_payer_id IS NULL OR p_operation_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Datos inválidos');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('pique-debt-op'), pg_catalog.hashtext(p_operation_id::text));
  IF EXISTS (SELECT FROM public.pique_banda_debt_collections WHERE operation_id = p_operation_id AND payer_id <> p_payer_id) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'operation_conflict', 'error', 'La operación pertenece a otro pagador');
  END IF;

  -- Mismo orden global de locks por usuario que process_ledger_entry y settle_pique_restart.
  FOR v_user IN
    SELECT id FROM (
      SELECT p_payer_id AS id
      UNION SELECT creditor_id FROM public.pique_banda_debts WHERE payer_id = p_payer_id
    ) u ORDER BY ('x' || left(replace(id::text, '-', ''), 16))::bit(64)::bigint, id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(('x' || left(replace(v_user::text, '-', ''), 16))::bit(64)::bigint);
  END LOOP;

  IF EXISTS (SELECT FROM public.pique_banda_debt_collections WHERE operation_id = p_operation_id) THEN
    v_idempotent := true;
  ELSE
    SELECT balance_after_cents INTO v_last FROM public.ledger WHERE user_id = p_payer_id ORDER BY sequence DESC LIMIT 1;
    SELECT balance_cents INTO v_wallet FROM public.wallets WHERE user_id = p_payer_id;
    IF v_last IS NULL OR v_wallet IS NULL OR v_last <> v_wallet THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'balance_not_verifiable', 'error', 'Saldo no verificable');
    END IF;
    v_balance := v_wallet;

    BEGIN
      FOR v_debt IN
        SELECT d.* FROM public.pique_banda_debts d
        WHERE d.payer_id = p_payer_id
          AND NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id = d.id)
        ORDER BY d.seq
      LOOP
        EXIT WHEN v_debt.pending_cents > v_balance;
        -- El incidente usa FOR NO KEY UPDATE en esta misma partida. Tras
        -- adquirir el lock, la siguiente consulta ve su commit en READ COMMITTED.
        -- No saltar la deuda retenida ni deshacer el prefijo ya cobrado.
        PERFORM FROM public.games WHERE id=v_debt.game_id FOR SHARE;
        EXIT WHEN NOT FOUND OR EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=v_debt.game_id);

        v_debit := public.process_ledger_entry(p_payer_id, v_debt.pending_cents, 'bet', 'debit', v_debt.game_id, NULL,
          'Banda pendiente cobrada', 'pique-debt:' || v_debt.id::text || ':debit', v_debt.creditor_id, NULL,
          jsonb_build_object('operation_id', p_operation_id, 'debt_id', v_debt.id, 'reason', 'banda_pending',
            'round_no', v_debt.round_no, 'settlement_operation_id', v_debt.operation_id));
        IF v_debit ? 'error' OR COALESCE((v_debit->>'idempotent')::boolean, false) THEN
          RAISE EXCEPTION 'ledger:%', COALESCE(v_debit->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
        END IF;
        v_credit := public.process_ledger_entry(v_debt.creditor_id, v_debt.pending_cents, 'win', 'credit', v_debt.game_id, NULL,
          'Banda pendiente recibida', 'pique-debt:' || v_debt.id::text || ':credit', p_payer_id, NULL,
          jsonb_build_object('operation_id', p_operation_id, 'debt_id', v_debt.id, 'reason', 'banda_pending_payout', 'rake', 0));
        IF v_credit ? 'error' OR COALESCE((v_credit->>'idempotent')::boolean, false) THEN
          RAISE EXCEPTION 'ledger:%', COALESCE(v_credit->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
        END IF;
        INSERT INTO public.pique_banda_debt_collections(operation_id, debt_id, payer_id, creditor_id, amount_cents, debit_ledger_id, credit_ledger_id)
        VALUES (p_operation_id, v_debt.id, p_payer_id, v_debt.creditor_id, v_debt.pending_cents,
          (v_debit->>'ledger_id')::uuid, (v_credit->>'ledger_id')::uuid);
        v_balance := v_balance - v_debt.pending_cents;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE;
      RETURN jsonb_build_object('success', false, 'error_code', 'ledger_rejected', 'error', 'El ledger rechazó el cobro', 'sqlstate', v_code);
    END;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('debt_id', d.id, 'creditor_id', c.creditor_id, 'amount_cents', c.amount_cents,
           'game_id', d.game_id, 'round_no', d.round_no) ORDER BY d.seq), '[]'::jsonb)
    INTO v_collected
    FROM public.pique_banda_debt_collections c JOIN public.pique_banda_debts d ON d.id = c.debt_id
    WHERE c.operation_id = p_operation_id;
  SELECT COALESCE(sum(d.pending_cents), 0) INTO v_remaining FROM public.pique_banda_debts d
    WHERE d.payer_id = p_payer_id AND NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id = d.id);

  RETURN jsonb_build_object('success', true, 'idempotent', v_idempotent, 'operation_id', p_operation_id,
    'collected', v_collected, 'remaining_cents', v_remaining);
END $$;
