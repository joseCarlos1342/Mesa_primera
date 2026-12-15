-- Solo beta1-demo. Una mano ya confirmada se puede liquidar después del
-- vencimiento. Los reintentos idénticos devuelven su recibo antes del INSERT.
BEGIN;
CREATE FUNCTION public.beta_keep_game_finished() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Una mano liquidada no se puede reabrir' USING ERRCODE='42501';
END $$;
REVOKE ALL ON FUNCTION public.beta_keep_game_finished() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER keep_beta_game_finished BEFORE UPDATE OF status ON public.games
  FOR EACH ROW WHEN (OLD.status='finished' AND NEW.status IS DISTINCT FROM 'finished')
  EXECUTE FUNCTION public.beta_keep_game_finished();

CREATE FUNCTION public.beta_guard_game_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE phase text;
BEGIN
  -- Serializa con el cierre. Si hubo espera, leer el estado que se confirmó.
  SELECT status INTO phase FROM public.games WHERE id=NEW.game_id FOR SHARE;
  IF phase='in_progress' THEN RETURN NEW; END IF;

  -- Tras la liquidación solo se pueden saldar deudas de banda ya reservadas.
  -- Además se exige el recibo de ambos asientos al confirmar la transacción.
  IF phase='finished' AND NEW.reference_id LIKE 'pique-debt:%' AND EXISTS (
    SELECT FROM public.pique_banda_debts d
    WHERE d.game_id=NEW.game_id AND d.pending_cents=NEW.amount_cents
      AND d.id::text=NEW.metadata->>'debt_id'
      AND NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id=d.id)
      AND ((NEW.type='bet' AND NEW.direction='debit' AND NEW.user_id=d.payer_id
            AND NEW.counterpart_id=d.creditor_id AND NEW.metadata->>'reason'='banda_pending'
            AND NEW.reference_id='pique-debt:'||d.id||':debit')
        OR (NEW.type='win' AND NEW.direction='credit' AND NEW.user_id=d.creditor_id
            AND NEW.counterpart_id=d.payer_id AND NEW.metadata->>'reason'='banda_pending_payout'
            AND NEW.reference_id='pique-debt:'||d.id||':credit'))
  ) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'La mano no admite nuevos movimientos' USING ERRCODE='55000';
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_game_entry() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_beta_game_entry BEFORE INSERT ON public.ledger
  FOR EACH ROW WHEN (NEW.type IN ('bet','win','rake','refund'))
  EXECUTE FUNCTION public.beta_guard_game_entry();

-- El control diferido de §34 cubría solo el débito. Verificar también el
-- crédito y que el recibo enlace los dos asientos de la misma deuda.
CREATE OR REPLACE FUNCTION public.beta_guard_debt_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.pique_banda_debt_collections c
    JOIN public.pique_banda_debts d ON d.id=c.debt_id
    JOIN public.ledger debit ON debit.id=c.debit_ledger_id
    JOIN public.ledger credit ON credit.id=c.credit_ledger_id
    WHERE NEW.id IN (debit.id,credit.id) AND c.amount_cents=d.pending_cents
      AND c.payer_id=d.payer_id AND c.creditor_id=d.creditor_id
      AND debit.game_id=d.game_id AND credit.game_id=d.game_id
      AND debit.amount_cents=d.pending_cents AND credit.amount_cents=d.pending_cents
      AND debit.user_id=d.payer_id AND credit.user_id=d.creditor_id
      AND debit.type='bet' AND credit.type='win'
      AND debit.reference_id='pique-debt:'||d.id||':debit'
      AND credit.reference_id='pique-debt:'||d.id||':credit'
      AND debit.metadata->>'operation_id'=c.operation_id::text
      AND credit.metadata->>'operation_id'=c.operation_id::text
  ) THEN RAISE EXCEPTION 'Banda sin recibo completo' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_debt_receipt() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER guard_beta_debt_credit AFTER INSERT ON public.ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.type='win' AND NEW.reference_id LIKE 'pique-debt:%')
  EXECUTE FUNCTION public.beta_guard_debt_receipt();
COMMIT;
