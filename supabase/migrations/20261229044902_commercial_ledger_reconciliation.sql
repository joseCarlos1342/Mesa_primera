-- Conciliación comercial. Un solo corte MVCC para los totales, las cuentas,
-- las operaciones entre jugadores y los premios. Nunca se leen cartas.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'La conciliación de la campaña utiliza otro protocolo';
  END IF;
END $$;

-- Solo la auditoría de sistema utiliza la lista interna de discrepancias.
CREATE FUNCTION public.commercial_ledger_report()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- El recibo anterior a los premios brutos era un único crédito neto.
  -- Reconstruir el pozo solo cuando coincide con el contrato de award_pot
  -- histórico. La comisión implícita no cambia el saldo de la cuenta.
  WITH historical AS (
    SELECT l.id,g.id AS original_game,v.fee
    FROM public.ledger l
    JOIN public.games g ON g.id=CASE WHEN l.reference_id ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      THEN l.reference_id::uuid END
    CROSS JOIN LATERAL (SELECT CASE WHEN l.metadata->>'rake_cents' ~ '^[0-9]{1,19}$'
      THEN (l.metadata->>'rake_cents')::numeric END AS fee) v
    WHERE l.type='win' AND l.direction='credit' AND l.status='completed'
      AND (l.game_id=g.id OR l.game_id IS NULL) AND l.amount_cents>0
      AND l.balance_after_cents>=l.amount_cents AND v.fee<=9223372036854775807
      AND l.metadata=jsonb_build_object('game_id',g.id,'rake_cents',v.fee,'gross_pot',l.amount_cents+v.fee)
      AND NOT EXISTS (SELECT FROM public.ledger other WHERE other.id<>l.id
        AND (other.reference_id=l.reference_id OR (other.game_id=g.id AND other.type IN ('win','rake'))))
  ), entries AS MATERIALIZED (
    SELECT l.id,user_id,coalesce(game_id,h.original_game) AS game_id,h.fee AS historical_fee,
      counterpart_id,approved_by,type,direction,status,reference_id,created_at,sequence,
      amount_cents AS amount,balance_before_cents,balance_after_cents,
      CASE WHEN status='completed' THEN CASE direction WHEN 'credit' THEN amount_cents::numeric
        WHEN 'debit' THEN -amount_cents::numeric ELSE 0 END ELSE 0 END AS delta,
      lag(balance_after_cents,1,0::bigint) OVER movement AS previous_balance,
      lead(sequence) OVER movement IS NULL AS is_last,
      count(*) OVER (PARTITION BY user_id,reference_id) AS occurrences,
      CASE WHEN type IN ('win','rake') THEN metadata END AS receipt
    FROM public.ledger l LEFT JOIN historical h ON h.id=l.id
    WINDOW movement AS (PARTITION BY user_id ORDER BY sequence)
  ), balances AS (
    SELECT user_id,count(*) AS movements,sum(delta) AS net,
      max(balance_after_cents) FILTER (WHERE is_last) AS last_balance,
      sum(CASE WHEN type='rake' AND direction='debit' AND status='completed' THEN amount ELSE coalesce(historical_fee,0) END) AS rake,
      sum(amount) FILTER (WHERE type='bet' AND direction='debit' AND status='completed'
        AND created_at>statement_timestamp()-interval '24 hours' AND created_at<=statement_timestamp()) AS bets,
      -- Las referencias opcionales de cobros históricos pueden ser nulas.
      -- Una referencia existente sí debe identificar un solo movimiento.
      count(*) FILTER (WHERE (
        user_id IS NOT NULL AND status='completed' AND amount>0
        AND (reference_id IS NULL OR (btrim(reference_id)<>'' AND occurrences=1))
        AND balance_before_cents=previous_balance AND previous_balance>=0
        AND balance_after_cents=previous_balance+delta AND balance_after_cents>=0
        AND CASE
          WHEN type IN ('deposit','bonus') THEN direction='credit'
          WHEN type='withdrawal' THEN direction='debit'
          WHEN type IN ('bet','rake') THEN game_id IS NOT NULL AND direction='debit'
          WHEN type IN ('win','refund') THEN game_id IS NOT NULL AND direction='credit'
          WHEN type IN ('transfer','adjustment') THEN direction IN ('credit','debit')
          ELSE false END
      ) IS NOT TRUE) AS bad_entries
    FROM entries GROUP BY user_id
  ), accounts AS (
    SELECT id FROM public.profiles WHERE role='player'
    UNION SELECT user_id FROM public.wallets
    UNION SELECT user_id FROM balances WHERE user_id IS NOT NULL
  ), comparisons AS (
    SELECT a.id,w.balance_cents AS wallet,coalesce(b.net,0) AS net,
      CASE WHEN b.user_id IS NULL THEN 0 ELSE b.last_balance END AS last_balance
    FROM accounts a LEFT JOIN public.wallets w ON w.user_id=a.id
    LEFT JOIN balances b ON b.user_id=a.id
  ), coverage AS (
    SELECT count(*) AS checked,coalesce(sum(wallet),0) AS wallets,
      coalesce(jsonb_agg(to_jsonb(c) ORDER BY id) FILTER (
        WHERE wallet IS DISTINCT FROM net OR wallet IS DISTINCT FROM last_balance),'[]'::jsonb) AS affected
    FROM comparisons c
  ), totals AS (
    SELECT coalesce(sum(movements),0) AS checked_entries,coalesce(sum(net),0) AS ledger,
      coalesce(sum(bad_entries),0) AS bad_entries,coalesce(sum(rake),0) AS rake,coalesce(sum(bets),0) AS bets
    FROM balances
  ), requests AS (
    -- La RPC de aprobación usa el UUID de la solicitud como referencia,
    -- sin prefijo. Una colisión entre los dos tipos también exige revisión.
    SELECT r.*,count(*) OVER (PARTITION BY ref) AS uses
    FROM (
      SELECT id::text AS ref,'deposit' AS kind,user_id,amount_cents,status,reviewed_by,reviewed_at
      FROM public.deposit_requests
      UNION ALL
      SELECT id::text,'withdrawal',user_id,amount_cents,status,reviewed_by,reviewed_at
      FROM public.withdrawal_requests
    ) r
  ), bad_requests AS (
    SELECT DISTINCT coalesce(r.ref,e.reference_id,'asiento-'||e.id) AS ref
    FROM requests r FULL JOIN (SELECT * FROM entries WHERE type IN ('deposit','withdrawal')) e
      ON e.reference_id=r.ref
    WHERE (CASE
      -- Los movimientos directos sin aprobador pueden no tener solicitud.
      WHEN r.ref IS NULL THEN e.approved_by IS NULL
      WHEN r.status='approved' THEN r.uses=1 AND e.occurrences=1
        AND e.type=r.kind AND e.user_id=r.user_id AND e.amount=r.amount_cents
        AND e.approved_by=r.reviewed_by AND r.reviewed_at IS NOT NULL
        AND e.status='completed' AND e.direction=CASE r.kind WHEN 'deposit' THEN 'credit' ELSE 'debit' END
      ELSE r.uses=1 AND r.status IN ('pending','rejected') AND e.id IS NULL
    END) IS NOT TRUE
  ), sends AS (
    SELECT * FROM entries WHERE type='transfer'
  ), recorded_entries AS (
    SELECT debit_ledger_id AS id FROM public.player_transfers
    UNION ALL SELECT credit_ledger_id FROM public.player_transfers
  ), bad_transfers AS (
    SELECT t.operation_id::text FROM public.player_transfers t
    LEFT JOIN sends d ON d.id=t.debit_ledger_id
    LEFT JOIN sends c ON c.id=t.credit_ledger_id
    WHERE (d.direction='debit' AND c.direction='credit' AND d.sequence<c.sequence
      AND d.user_id=t.sender_id AND d.counterpart_id=t.recipient_id
      AND c.user_id=t.recipient_id AND c.counterpart_id=t.sender_id
      AND d.amount=t.amount_cents AND c.amount=t.amount_cents
      AND t.sender_balance_after=d.balance_after_cents AND d.status='completed' AND c.status='completed'
      AND d.reference_id='transfer:'||t.operation_id||':debit'
      AND c.reference_id='transfer:'||t.operation_id||':credit') IS NOT TRUE
    UNION
    -- Un envío sin recibo deja dos asientos. Contarlo una sola vez por
    -- operación, incluso si también se detectó en el sentido anterior.
    SELECT CASE WHEN e.reference_id ~ '^transfer:[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}:(debit|credit)$'
      THEN split_part(e.reference_id,':',2) ELSE 'asiento-'||e.id END
    FROM sends e WHERE NOT EXISTS (SELECT FROM recorded_entries r WHERE r.id=e.id)
  ), contributions AS (
    SELECT game_id,user_id,sum(CASE WHEN type='bet' THEN amount ELSE 0 END) AS bets,
      sum(CASE WHEN type='refund' THEN amount ELSE 0 END) AS refunds,
      sum(CASE WHEN type='win' THEN amount+coalesce(historical_fee,0) ELSE 0 END) AS gross
    FROM entries WHERE type IN ('bet','refund','win','rake') GROUP BY game_id,user_id
  ), bad_games AS (
    -- El premio es bruto. Restar otra vez la comisión ocultaría una liquidación incompleta.
    SELECT c.game_id FROM contributions c LEFT JOIN public.games g ON g.id=c.game_id
    GROUP BY c.game_id,g.status
    HAVING (bool_and(c.refunds<=c.bets) AND CASE
      WHEN g.status='finished' THEN sum(c.bets)=sum(c.refunds+c.gross)
      WHEN g.status IN ('waiting','in_progress') THEN sum(c.bets)>=sum(c.refunds+c.gross)
      ELSE false END) IS NOT TRUE
    UNION
    SELECT coalesce(w.game_id,f.game_id)
    FROM (SELECT * FROM entries WHERE type='win') w FULL JOIN (SELECT * FROM entries WHERE type='rake') f
      ON w.user_id=f.user_id AND w.game_id=f.game_id AND f.reference_id='rake-'||(w.receipt->>'settlement_operation_id')
    WHERE (w.id IS NOT NULL AND CASE
      WHEN w.historical_fee IS NOT NULL THEN f.id IS NULL
      WHEN w.receipt->>'reason' IN ('banda_payout','banda_pending_payout') THEN f.id IS NULL
      ELSE w.reference_id='pot-win-'||(w.receipt->>'settlement_operation_id')
        AND w.receipt->'payout_gross'=to_jsonb(w.amount)
        AND w.receipt->'payout_net'=to_jsonb(w.amount-coalesce(f.amount,0))
        AND (f.id IS NULL OR (f.amount<w.amount AND f.sequence>w.sequence
          AND f.receipt->>'settlement_operation_id'=w.receipt->>'settlement_operation_id'))
      END) IS NOT TRUE
  )
  SELECT jsonb_build_object(
    'accounts',(SELECT count(*) FROM accounts),'checked',c.checked,'ledger_entries',(SELECT count(*) FROM public.ledger),
    'checked_entries',t.checked_entries,'invalid_accounts',jsonb_array_length(c.affected),'affected',c.affected,
    'invalid_entries',t.bad_entries,'invalid_requests',(SELECT count(*) FROM bad_requests),
    'invalid_transfers',(SELECT count(*) FROM bad_transfers),
    'invalid_games',(SELECT count(*) FROM bad_games),'wallet_cents',c.wallets,'ledger_cents',t.ledger,
    'difference_cents',t.ledger-c.wallets,'rake_cents',t.rake,'volume_24h_cents',t.bets)
  FROM coverage c CROSS JOIN totals t;
$$;

CREATE FUNCTION public.commercial_ledger_snapshot()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (auth.role()='authenticated' AND public.is_admin() AND auth.jwt()->>'aal'='aal2') IS NOT TRUE THEN
    RAISE EXCEPTION 'Se requiere administrador con segundo factor' USING ERRCODE='42501';
  END IF;
  RETURN public.commercial_ledger_report()-'affected';
END $$;

-- Aviso y auditoría se confirman en la misma transacción. Por cada hora UTC
-- se conserva una incidencia por cuenta y otra por anomalías de operaciones.
CREATE FUNCTION public.audit_commercial_ledger()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  report jsonb := public.commercial_ledger_report();
  summary jsonb := report-'affected';
  bucket text := to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24');
  created bigint;
BEGIN
  WITH issues AS (
    SELECT (account->>'id')::uuid AS player_id,'Discrepancia entre billetera y movimientos' AS title,
      'Revisar el saldo de la cuenta y su último asiento.' AS message,account AS evidence
    FROM jsonb_array_elements(report->'affected') account
    UNION ALL
    SELECT NULL,'Revisar conciliación del libro mayor',
      format('Diferencia de %s centavos. Revisar asientos (%s), recargas y retiros (%s), transferencias (%s) y partidas (%s).',
        summary->>'difference_cents',summary->>'invalid_entries',summary->>'invalid_requests',
        summary->>'invalid_transfers',summary->>'invalid_games'),
      summary
    WHERE NOT summary @> '{"difference_cents":0,"invalid_entries":0,"invalid_requests":0,"invalid_transfers":0,"invalid_games":0}'
  ), inserted AS (
    INSERT INTO public.server_alerts(severity,category,title,message,player_id,metadata,dedupe_key)
    SELECT 'critical','discrepancy',title,message,player_id,evidence,
      concat_ws(':','commercial-ledger',bucket,coalesce(player_id::text,'global'))
    FROM issues ORDER BY player_id
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id,player_id,metadata
  ), audited AS (
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,actor_label,action,details)
    SELECT NULL,'system','conciliación','SYSTEM_INTEGRITY_ALERT',
      metadata||jsonb_build_object('alert_id',id,'player_id',player_id,'discrepancy_cents',summary->'difference_cents')
    FROM inserted RETURNING id
  ) SELECT count(*) INTO created FROM audited;
  RETURN summary||jsonb_build_object('alerts_created',created);
END $$;

REVOKE ALL ON FUNCTION public.commercial_ledger_report(),public.commercial_ledger_snapshot(),
  public.audit_commercial_ledger() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_ledger_snapshot() TO authenticated;
GRANT EXECUTE ON FUNCTION public.audit_commercial_ledger() TO service_role;
COMMIT;
