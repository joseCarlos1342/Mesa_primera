-- Solo beta1-demo. El pago de cada pozo y la actualización del replay se
-- confirman por separado. Validar el total al cerrar, bajo el bloqueo de la mano.
BEGIN;
CREATE FUNCTION public.beta_guard_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- El UPDATE ya excluye los FOR SHARE de beta_guard_game_entry. Tras esperar
  -- necesitamos una nueva instantánea, igual que en cancel_active_hand.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'El cierre requiere una lectura actualizada' USING ERRCODE='55000';
  END IF;
  -- El pozo debe cuadrar y nadie puede recuperar más que su aporte propio.
  IF (SELECT coalesce(sum(net),0)<>0 OR coalesce(bool_or(refunds>bets),false)
      FROM (
        SELECT coalesce(sum(amount_cents::numeric) FILTER (WHERE type='bet'),0) AS bets,
               coalesce(sum(amount_cents::numeric) FILTER (WHERE type='refund'),0) AS refunds,
               sum(CASE type WHEN 'bet' THEN amount_cents::numeric ELSE -amount_cents::numeric END) AS net
          FROM public.ledger WHERE game_id=NEW.id AND type IN ('bet','refund','win')
          GROUP BY user_id
      ) AS contributions) THEN
    -- Al vencer la recuperación, expire_game_recovery_incident congela la mano
    -- para revisión. No simular un reembolso ni ocultar el descuadre al conciliar.
    IF NOT EXISTS (SELECT FROM public.game_recovery_incidents i
        WHERE i.game_id=NEW.id AND i.status='manual_review'
          AND i.resolution_reason='financial_evidence_insufficient'
          AND i.recovery_deadline_at<=i.resolved_at AND i.resolved_at=now()) THEN
      RAISE EXCEPTION 'Liquidación de mano incompleta' USING ERRCODE='23514';
    END IF;
  END IF;
  NEW.finished_at:=coalesce(NEW.finished_at,OLD.finished_at,clock_timestamp());
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_settlement() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_beta_settlement BEFORE UPDATE OF status ON public.games
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM 'finished' AND NEW.status='finished')
  EXECUTE FUNCTION public.beta_guard_settlement();

-- El mismo comprobante respalda el crédito al confirmar y al conciliar.
-- Las bandas pendientes, los reinicios y la RPC original tienen recibos distintos.
CREATE FUNCTION public.beta_banda_receipt_valid(p_credit uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN w.metadata->>'reason'='banda_pending_payout' THEN EXISTS (
      SELECT FROM public.pique_banda_debt_collections c
      JOIN public.pique_banda_debts d ON d.id=c.debt_id
      JOIN public.ledger b ON b.id=c.debit_ledger_id
      WHERE c.credit_ledger_id=w.id AND c.amount_cents=d.pending_cents
        AND c.payer_id=d.payer_id AND c.creditor_id=d.creditor_id
        AND b.game_id=d.game_id AND w.game_id=d.game_id
        AND b.amount_cents=d.pending_cents AND w.amount_cents=d.pending_cents
        AND b.user_id=d.payer_id AND w.user_id=d.creditor_id
        AND b.counterpart_id=d.creditor_id AND w.counterpart_id=d.payer_id
        AND b.type='bet' AND b.direction='debit' AND b.metadata->>'reason'='banda_pending'
        AND b.reference_id='pique-debt:'||d.id||':debit'
        AND w.reference_id='pique-debt:'||d.id||':credit'
        AND b.metadata->>'debt_id'=d.id::text AND w.metadata->>'debt_id'=d.id::text
        AND b.metadata->>'operation_id'=c.operation_id::text
        AND w.metadata->>'operation_id'=c.operation_id::text)
    WHEN w.metadata->>'reason'='banda_payout' AND w.reference_id LIKE 'pique:%' THEN EXISTS (
      SELECT FROM public.pique_restart_settlements s
      WHERE s.game_id=w.game_id AND s.winner_id=w.user_id AND s.banda_total_cents=w.amount_cents
        AND s.operation_id::text=w.metadata->>'operation_id' AND s.round_no::text=w.metadata->>'round_no'
        AND w.reference_id='pique:'||s.game_id||':'||s.round_no||':banda:credit'
        AND w.amount_cents=(SELECT sum(b.amount_cents) FROM public.ledger b
          WHERE b.game_id=s.game_id AND b.type='bet' AND b.direction='debit' AND b.counterpart_id=s.winner_id
            AND b.metadata->>'reason'='banda' AND b.metadata->>'operation_id'=s.operation_id::text
            AND b.reference_id='pique:'||s.game_id||':'||s.round_no||':banda:debit'))
    WHEN w.metadata->>'reason'='banda_payout' AND w.reference_id='banda-transfer-'||(w.metadata->>'transfer_id')||'-winner'
      THEN w.metadata->'banda_payload'->>'winner_id'=w.user_id::text
        AND w.metadata->'banda_payload'->>'game_id'=w.game_id::text
        AND (SELECT sum(b.amount_cents)=w.amount_cents AND
           jsonb_agg(jsonb_build_object('user_id',b.user_id,'amount_cents',b.amount_cents) ORDER BY b.user_id::text)
             =w.metadata->'banda_payload'->'losers'
           FROM public.ledger b WHERE b.game_id=w.game_id AND b.type='bet' AND b.direction='debit'
             AND b.user_id<>w.user_id AND b.metadata->>'reason'='banda'
             AND b.metadata->>'transfer_id'=w.metadata->>'transfer_id'
             AND b.reference_id='banda-transfer-'||(w.metadata->>'transfer_id')||'-loser-'||b.user_id)
    ELSE false END
  FROM public.ledger w WHERE w.id=p_credit AND w.type='win' AND w.direction='credit' AND w.metadata->>'rake'='0';
$$;
REVOKE ALL ON FUNCTION public.beta_banda_receipt_valid(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.beta_guard_banda_credit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.beta_banda_receipt_valid(NEW.id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Banda sin recibo completo' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_banda_credit() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER guard_beta_banda_credit AFTER INSERT ON public.ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.type='win' AND NEW.metadata->>'reason' IN ('banda_payout','banda_pending_payout'))
  EXECUTE FUNCTION public.beta_guard_banda_credit();

-- Mantener el control de acceso, el contrato agregado y la instantánea de la RPC.
CREATE OR REPLACE FUNCTION public.beta_reconcile_ledger()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  report jsonb;
BEGIN
  IF (auth.role()='service_role' OR
      (auth.role()='authenticated' AND public.is_admin() AND auth.jwt()->>'aal'='aal2')) IS NOT TRUE
  THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;

  WITH entries AS (
    SELECT id, user_id, game_id, counterpart_id, type, direction, status, reference_id,
           amount_cents::numeric AS amount, balance_before_cents, balance_after_cents,
           CASE direction WHEN 'credit' THEN amount_cents::numeric
                          WHEN 'debit' THEN -amount_cents::numeric ELSE 0 END AS delta,
           -- No se exige una secuencia contigua. Los rollbacks pueden dejar huecos.
           lag(balance_after_cents,1,0::bigint) OVER movement AS previous_balance,
           lead(sequence) OVER movement IS NULL AS is_last,
           row_number() OVER movement AS position,
           count(*) OVER (PARTITION BY user_id,reference_id) AS occurrences,
           CASE WHEN type IN ('demo_welcome','demo_recharge','win','rake') THEN metadata END AS receipt
      FROM public.ledger
      WINDOW movement AS (PARTITION BY user_id ORDER BY sequence)
  ),
  balances AS (
    SELECT user_id, count(*) AS movements, sum(delta) AS net,
           max(balance_after_cents) FILTER (WHERE is_last) AS last_balance,
           count(*) FILTER (WHERE type='demo_welcome') AS welcomes,
           count(*) FILTER (WHERE (
             user_id IS NOT NULL AND status='completed' AND amount>0
             AND nullif(btrim(reference_id),'') IS NOT NULL AND occurrences=1
             AND balance_before_cents=previous_balance AND previous_balance>=0
             AND balance_after_cents=previous_balance+delta AND balance_after_cents>=0
             AND CASE
               WHEN type IN ('demo_welcome','demo_recharge') THEN game_id IS NULL AND direction='credit'
               WHEN type='demo_transfer' THEN game_id IS NULL AND direction IN ('credit','debit')
               WHEN type IN ('bet','rake') THEN game_id IS NOT NULL AND direction='debit'
               WHEN type IN ('win','refund') THEN game_id IS NOT NULL AND direction='credit'
               ELSE false END
           ) IS NOT TRUE) AS bad_entries,
           -- El asiento de emisión es también el recibo inmutable de claim_beta_credit.
           count(*) FILTER (WHERE type IN ('demo_welcome','demo_recharge') AND (
             user_id IS NOT NULL AND amount=1600000000 AND direction='credit' AND status='completed'
             AND game_id IS NULL AND counterpart_id IS NULL AND receipt->>'campaign'='beta1-demo'
             AND CASE type WHEN 'demo_welcome' THEN
               position=1 AND reference_id='beta1:welcome:'||user_id AND receipt->'operation_id'='null'::jsonb
             ELSE
               position>1 AND reference_id='beta1:recharge:'||user_id
               AND receipt->>'operation_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             END
           ) IS NOT TRUE) AS bad_credits
      FROM entries GROUP BY user_id
  ),
  -- Se incluyen perfiles sin billetera, billeteras vacías y asientos huérfanos.
  accounts AS (
    SELECT id FROM public.profiles WHERE role='player'
    UNION SELECT user_id FROM public.wallets
    UNION SELECT user_id FROM balances WHERE user_id IS NOT NULL
  ),
  coverage AS (
    SELECT count(*) AS checked,
           count(*) FILTER (WHERE w.currency IS DISTINCT FROM 'DEMO'
             OR w.balance_cents IS DISTINCT FROM coalesce(b.net,0)
             OR w.balance_cents IS DISTINCT FROM coalesce(b.last_balance,0)
             -- Una cuenta sin movimientos puede esperar el primer OTP con saldo cero.
             OR (b.user_id IS NOT NULL AND b.welcomes<>1)) AS bad_accounts,
           coalesce(sum(w.balance_cents),0) AS wallets
      FROM accounts a LEFT JOIN public.wallets w ON w.user_id=a.id
      LEFT JOIN balances b ON b.user_id=a.id
  ),
  totals AS (
    SELECT coalesce(sum(movements),0) AS checked_entries, coalesce(sum(net),0) AS ledger,
           coalesce(sum(bad_entries),0) AS bad_entries, coalesce(sum(bad_credits),0) AS bad_credits
      FROM balances
  ),
  -- Conciliar en ambos sentidos. Otra pareja del mismo importe no cubre un recibo perdido.
  transfers AS (
    SELECT * FROM entries WHERE type='demo_transfer'
  ),
  bad_transfers AS (
    SELECT t.operation_id FROM public.player_transfers t
      LEFT JOIN transfers d ON d.id=t.debit_ledger_id
      LEFT JOIN transfers c ON c.id=t.credit_ledger_id
      WHERE (d.direction='debit' AND c.direction='credit'
        AND d.user_id=t.sender_id AND d.counterpart_id=t.recipient_id
        AND c.user_id=t.recipient_id AND c.counterpart_id=t.sender_id
        AND d.amount=t.amount_cents AND c.amount=t.amount_cents
        AND t.amount_cents BETWEEN 100000 AND 5000000 AND t.amount_cents%100000=0
        AND t.sender_balance_after=d.balance_after_cents
        AND d.reference_id='beta1:transfer:'||t.operation_id AND c.reference_id=d.reference_id
      ) IS NOT TRUE
    UNION ALL
    SELECT e.id FROM transfers e WHERE NOT EXISTS (
      SELECT FROM public.player_transfers t
      WHERE 'beta1:transfer:'||t.operation_id=e.reference_id AND e.id IN (t.debit_ledger_id,t.credit_ledger_id)
    )
  ),
  contributions AS (
    SELECT game_id,user_id,
           sum(CASE WHEN type='bet' THEN amount ELSE 0 END) AS bets,
           sum(CASE WHEN type='refund' THEN amount ELSE 0 END) AS refunds,
           sum(CASE WHEN type='win' THEN amount ELSE 0 END) AS gross
      FROM entries WHERE type IN ('bet','refund','win','rake')
      GROUP BY game_id,user_id
  ),
  -- Las bandas y los cobros de deudas se saldan entre jugadores sin comisión.
  -- award_pot registra el premio bruto y solo debita una comisión si es positiva.
  wins AS (SELECT * FROM entries WHERE type='win'),
  fees AS (SELECT * FROM entries WHERE type='rake'),
  bad_games AS (
    SELECT c.game_id FROM contributions c LEFT JOIN public.games g ON g.id=c.game_id
      GROUP BY c.game_id,g.status
      HAVING (bool_and(c.refunds<=c.bets AND c.bets<=10000000)
        AND CASE WHEN g.status='finished' THEN sum(c.bets)=sum(c.refunds+c.gross)
                 WHEN g.status IN ('waiting','in_progress') THEN sum(c.bets)>=sum(c.refunds+c.gross)
                 ELSE false END) IS NOT TRUE
    UNION
    SELECT coalesce(w.game_id,f.game_id) FROM wins w FULL JOIN fees f
      ON w.game_id=f.game_id AND w.user_id=f.user_id
        AND f.reference_id='rake-'||(w.receipt->>'settlement_operation_id')
      WHERE (w.id IS NOT NULL AND CASE
        WHEN w.receipt->>'reason' IN ('banda_payout','banda_pending_payout')
          THEN f.id IS NULL AND public.beta_banda_receipt_valid(w.id)
        WHEN w.reference_id LIKE 'pot-win-%' THEN
          w.reference_id='pot-win-'||(w.receipt->>'settlement_operation_id')
          AND w.receipt->'payout_gross'=to_jsonb(w.amount)
          AND w.receipt->'payout_net'=to_jsonb(w.amount-coalesce(f.amount,0))
          AND (f.id IS NULL OR (f.amount<w.amount
            AND f.receipt->>'settlement_operation_id'=w.receipt->>'settlement_operation_id'))
        ELSE false
        END) IS NOT TRUE
  )
  SELECT jsonb_build_object(
    'accounts',(SELECT count(*) FROM accounts),'checked',c.checked,
    'ledger_entries',(SELECT count(*) FROM public.ledger),'checked_entries',t.checked_entries,
    'invalid_accounts',c.bad_accounts,'invalid_entries',t.bad_entries,'invalid_credits',t.bad_credits,
    'invalid_transfers',(SELECT count(*) FROM bad_transfers),'invalid_games',(SELECT count(*) FROM bad_games),
    'wallet_cents',c.wallets,'ledger_cents',t.ledger,'difference_cents',t.ledger-c.wallets)
    INTO report FROM coverage c CROSS JOIN totals t;
  RETURN report;
END $$;

REVOKE ALL ON FUNCTION public.beta_reconcile_ledger() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.beta_reconcile_ledger() TO authenticated, service_role;
COMMIT;
