-- Solo beta1-demo. STABLE comparte la instantánea de la llamada entre todos
-- los controles. Los resultados son agregados y no identifican manos ni personas.
BEGIN;
CREATE FUNCTION public.beta_reconcile_ledger()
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
             OR b.welcomes<>1) AS bad_accounts,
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
      WHERE (w.id IS NOT NULL AND CASE WHEN w.reference_id LIKE 'pot-win-%' THEN
          w.reference_id='pot-win-'||(w.receipt->>'settlement_operation_id')
          AND w.receipt->'payout_gross'=to_jsonb(w.amount)
          AND w.receipt->'payout_net'=to_jsonb(w.amount-coalesce(f.amount,0))
          AND (f.id IS NULL OR (f.amount<w.amount
            AND f.receipt->>'settlement_operation_id'=w.receipt->>'settlement_operation_id'))
        ELSE f.id IS NULL AND w.receipt->>'reason' IN ('banda_payout','banda_pending_payout')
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
-- Evitar que las consultas anteriores aludan al rol admin sin exigir AAL2.
REVOKE EXECUTE ON FUNCTION public.get_total_users_balance(), public.get_ledger_net_balance() FROM authenticated;
COMMIT;
