-- Restaura GRANT EXECUTE a service_role en get_total_users_balance()
-- y endurece get_ledger_net_balance() (SECURITY DEFINER, search_path vacío,
-- revocado para anon/PUBLIC y restringido a admin o service_role).

CREATE OR REPLACE FUNCTION public.get_total_users_balance()
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total bigint;
BEGIN
  IF NOT (COALESCE((SELECT public.is_admin()), false) OR auth.role() = 'service_role') THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(SUM(balance_cents), 0) INTO v_total FROM public.wallets;
  RETURN v_total;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_ledger_net_balance()
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_credits bigint;
  v_total_debits bigint;
BEGIN
  IF NOT (COALESCE((SELECT public.is_admin()), false) OR auth.role() = 'service_role') THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_total_credits
  FROM public.ledger
  WHERE direction = 'credit';

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_total_debits
  FROM public.ledger
  WHERE direction = 'debit';

  RETURN v_total_credits - v_total_debits;
END;
$$;

REVOKE ALL ON FUNCTION public.get_total_users_balance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_total_users_balance() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_ledger_net_balance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ledger_net_balance() TO authenticated, service_role;
