-- Deriva remota: 20260310000010 y 20260328000000 constan como aplicadas, pero
-- get_active_users_count, get_table_financials y v_table_financials no existen.
-- Se recrean las dos RPC que usa el panel admin, ahora exigiendo admin con AAL2.
-- La vista no se recrea: su GRANT SELECT a authenticated exponía agregados
-- financieros por mesa a cualquier sesión. Solo agregados (Admin Blindness).

CREATE OR REPLACE FUNCTION public.get_active_users_count()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT COALESCE(public.is_admin(), false) OR COALESCE(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT count(*)::integer FROM auth.users
          WHERE last_sign_in_at >= now() - interval '24 hours');
END;
$$;

CREATE OR REPLACE FUNCTION public.get_table_financials()
RETURNS TABLE (
  table_id uuid,
  table_name text,
  game_type text,
  total_games bigint,
  unique_players bigint,
  total_winnings_cents bigint,
  total_rake_cents bigint,
  total_bets_cents bigint,
  total_credits_cents bigint,
  total_debits_cents bigint,
  last_activity timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT COALESCE(public.is_admin(), false) OR COALESCE(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.game_type,
         count(DISTINCT l.game_id), count(DISTINCT l.user_id),
         COALESCE(sum(l.amount_cents) FILTER (WHERE l.type = 'win'), 0)::bigint,
         COALESCE(sum(l.amount_cents) FILTER (WHERE l.type = 'rake'), 0)::bigint,
         COALESCE(sum(l.amount_cents) FILTER (WHERE l.type = 'bet'), 0)::bigint,
         COALESCE(sum(l.amount_cents) FILTER (WHERE l.direction = 'credit'), 0)::bigint,
         COALESCE(sum(l.amount_cents) FILTER (WHERE l.direction = 'debit'), 0)::bigint,
         max(l.created_at)
  FROM public.tables t
  LEFT JOIN public.ledger l ON l.table_id = t.id
  GROUP BY t.id, t.name, t.game_type
  ORDER BY max(l.created_at) DESC NULLS LAST;
END;
$$;

REVOKE ALL ON FUNCTION public.get_active_users_count(), public.get_table_financials() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_active_users_count(), public.get_table_financials() TO authenticated;
