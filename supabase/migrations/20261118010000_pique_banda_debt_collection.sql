-- Cobro de banda pendiente (pique_banda_debts) cuando el pagador vuelve a
-- tener saldo, normalmente tras una recarga aprobada.
--
-- Reglas:
-- - Cada deuda se cobra completa una sola vez (UNIQUE debt_id); nunca parcial.
-- - Débito al pagador y crédito íntegro al acreedor original (sin comisión),
--   ambos vinculados a la deuda por reference_id 'pique-debt:<debt>:...'.
-- - Orden de antigüedad; si una deuda no cabe en el saldo, se detiene y el
--   resto queda pendiente para revisión.
-- - Reintento con el mismo operation_id devuelve el mismo resultado.
-- - Resultado: success=true confirmado; success=false con error_code es
--   rechazo sin escrituras; cualquier otra respuesta es incierta (reintentar
--   con la misma operación).
-- Rollback lógico: REVOKE EXECUTE a service_role; la evidencia se conserva.

CREATE TABLE public.pique_banda_debt_collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL,
  debt_id uuid NOT NULL UNIQUE REFERENCES public.pique_banda_debts(id) ON DELETE RESTRICT,
  payer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  creditor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  debit_ledger_id uuid NOT NULL REFERENCES public.ledger(id) ON DELETE RESTRICT,
  credit_ledger_id uuid NOT NULL REFERENCES public.ledger(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pique_banda_debt_collections_operation_idx ON public.pique_banda_debt_collections (operation_id);
ALTER TABLE public.pique_banda_debt_collections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pique_banda_debt_collections FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER pique_banda_debt_collections_immutable BEFORE UPDATE OR DELETE ON public.pique_banda_debt_collections
  FOR EACH ROW EXECUTE FUNCTION public.reject_pique_settlement_mutation();
CREATE TRIGGER pique_banda_debt_collections_no_truncate BEFORE TRUNCATE ON public.pique_banda_debt_collections
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_pique_settlement_mutation();

CREATE FUNCTION public.collect_pique_banda_debts(p_payer_id uuid, p_operation_id uuid)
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

REVOKE ALL ON FUNCTION public.collect_pique_banda_debts(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collect_pique_banda_debts(uuid, uuid) TO service_role;
