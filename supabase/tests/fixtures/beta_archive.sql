-- Exclusivo del ensayo. Función temporal sin privilegios ni exposición por API.
CREATE FUNCTION pg_temp.beta_ready_for_archive() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM public.beta_campaign WHERE target='local' AND NOT enabled)
    AND NOT EXISTS (SELECT FROM public.games WHERE status IS DISTINCT FROM 'finished')
    AND NOT EXISTS (SELECT FROM public.table_seats)
    AND NOT EXISTS (SELECT FROM public.pique_banda_debts d WHERE NOT EXISTS
      (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id=d.id))
    AND NOT EXISTS (SELECT FROM public.game_recovery_incidents WHERE status IN ('manual_review','recovery_pending'))
    AND NOT EXISTS (SELECT FROM public.game_recovery_refunds WHERE status<>'completed')
    AND NOT EXISTS (SELECT FROM public.server_alerts WHERE NOT resolved
      AND category IN ('discrepancy','integrity_error','recovery_checkpoint'))
    AND NOT EXISTS (SELECT FROM public.transactions)
    AND NOT EXISTS (SELECT FROM public.deposit_requests)
    AND NOT EXISTS (SELECT FROM public.withdrawal_requests)
    AND r @> '{"invalid_accounts":0,"invalid_entries":0,"invalid_credits":0,
      "invalid_transfers":0,"invalid_games":0,"difference_cents":0}'
    AND r->'accounts'=r->'checked' AND r->'ledger_entries'=r->'checked_entries'
    AND r->'wallet_cents'=r->'ledger_cents'
  FROM public.beta_reconcile_ledger() r;
$$;
