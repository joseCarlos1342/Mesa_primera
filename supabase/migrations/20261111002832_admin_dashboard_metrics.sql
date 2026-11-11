-- Métricas agregadas del dashboard admin (solo lectura).
-- Admin Blindness: solo devuelve agregados; nunca cartas, manos ni estado de mesa.

CREATE OR REPLACE FUNCTION public.get_admin_dashboard_metrics(p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz constant text := 'America/Bogota';
  v_today date := (now() AT TIME ZONE v_tz)::date;
  v_start date;
  v_prev_start date;
  v_series jsonb;
  v_current jsonb;
  v_previous jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF p_days IS NULL OR p_days NOT IN (7, 30) THEN
    RAISE EXCEPTION 'p_days debe ser 7 o 30' USING ERRCODE = '22023';
  END IF;

  v_start := v_today - (p_days - 1);
  v_prev_start := v_start - p_days;

  WITH days AS (
    SELECT generate_series(v_prev_start, v_today, interval '1 day')::date AS day
  ),
  rake AS (
    SELECT (created_at AT TIME ZONE v_tz)::date AS day, SUM(amount_cents)::bigint AS value
    FROM ledger
    WHERE type = 'rake' AND status = 'completed'
      AND created_at >= (v_prev_start::timestamp AT TIME ZONE v_tz)
    GROUP BY 1
  ),
  volume AS (
    SELECT (created_at AT TIME ZONE v_tz)::date AS day, SUM(amount_cents)::bigint AS value
    FROM ledger
    WHERE type = 'bet' AND status = 'completed'
      AND created_at >= (v_prev_start::timestamp AT TIME ZONE v_tz)
    GROUP BY 1
  ),
  played AS (
    SELECT (finished_at AT TIME ZONE v_tz)::date AS day, COUNT(*)::bigint AS value
    FROM games
    WHERE status = 'finished'
      AND finished_at >= (v_prev_start::timestamp AT TIME ZONE v_tz)
    GROUP BY 1
  ),
  signups AS (
    SELECT (created_at AT TIME ZONE v_tz)::date AS day, COUNT(*)::bigint AS value
    FROM profiles
    WHERE role IS DISTINCT FROM 'admin'
      AND created_at >= (v_prev_start::timestamp AT TIME ZONE v_tz)
    GROUP BY 1
  ),
  daily AS (
    SELECT d.day,
           COALESCE(r.value, 0) AS rake,
           COALESCE(v.value, 0) AS volume,
           COALESCE(p.value, 0) AS games,
           COALESCE(s.value, 0) AS signups
    FROM days d
    LEFT JOIN rake r ON r.day = d.day
    LEFT JOIN volume v ON v.day = d.day
    LEFT JOIN played p ON p.day = d.day
    LEFT JOIN signups s ON s.day = d.day
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'day', day, 'rake', rake, 'volume', volume, 'games', games, 'signups', signups
    ) ORDER BY day) FILTER (WHERE day >= v_start), '[]'::jsonb),
    jsonb_build_object(
      'rake', COALESCE(SUM(rake) FILTER (WHERE day >= v_start), 0),
      'volume', COALESCE(SUM(volume) FILTER (WHERE day >= v_start), 0),
      'games', COALESCE(SUM(games) FILTER (WHERE day >= v_start), 0),
      'signups', COALESCE(SUM(signups) FILTER (WHERE day >= v_start), 0)
    ),
    jsonb_build_object(
      'rake', COALESCE(SUM(rake) FILTER (WHERE day < v_start), 0),
      'volume', COALESCE(SUM(volume) FILTER (WHERE day < v_start), 0),
      'games', COALESCE(SUM(games) FILTER (WHERE day < v_start), 0),
      'signups', COALESCE(SUM(signups) FILTER (WHERE day < v_start), 0)
    )
  INTO v_series, v_current, v_previous
  FROM daily;

  RETURN jsonb_build_object(
    'days', p_days,
    'series', v_series,
    'current', v_current,
    'previous', v_previous,
    'rake24h', (
      SELECT COALESCE(SUM(amount_cents), 0) FROM ledger
      WHERE type = 'rake' AND status = 'completed' AND created_at >= now() - interval '24 hours'
    ),
    'volume24h', (
      SELECT COALESCE(SUM(amount_cents), 0) FROM ledger
      WHERE type = 'bet' AND status = 'completed' AND created_at >= now() - interval '24 hours'
    ),
    'totalRake', (
      SELECT COALESCE(SUM(amount_cents), 0) FROM ledger WHERE type = 'rake' AND status = 'completed'
    ),
    'oldestPendingDepositAt', (SELECT MIN(created_at) FROM deposit_requests WHERE status = 'pending'),
    'oldestPendingWithdrawalAt', (SELECT MIN(created_at) FROM withdrawal_requests WHERE status = 'pending'),
    'avgDepositResolutionMinutes', (
      SELECT ROUND(AVG(EXTRACT(EPOCH FROM (updated_at - created_at)) / 60)::numeric, 1)
      FROM deposit_requests
      WHERE status IN ('approved', 'rejected')
        AND updated_at >= (v_start::timestamp AT TIME ZONE v_tz)
    ),
    'avgWithdrawalResolutionMinutes', (
      SELECT ROUND(AVG(EXTRACT(EPOCH FROM (updated_at - created_at)) / 60)::numeric, 1)
      FROM withdrawal_requests
      WHERE status IN ('approved', 'rejected')
        AND updated_at >= (v_start::timestamp AT TIME ZONE v_tz)
    ),
    'playersAtTables', (
      SELECT COUNT(DISTINCT gp.user_id)
      FROM game_participants gp
      JOIN games g ON g.id = gp.game_id
      WHERE gp.left_at IS NULL AND g.status IN ('waiting', 'in_progress')
    ),
    'openDisputes', (SELECT COUNT(*) FROM admin_dispute_cases WHERE status IN ('open', 'investigating')),
    'openIssues', (SELECT COUNT(*) FROM issue_tickets WHERE status IN ('open', 'investigating')),
    'openRecoveryIncidents', (
      SELECT COUNT(*) FROM game_recovery_incidents WHERE status IN ('recovery_pending', 'manual_review')
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_metrics(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_metrics(integer) TO authenticated;

COMMENT ON FUNCTION public.get_admin_dashboard_metrics(integer) IS
  'Métricas agregadas del dashboard admin (7 o 30 días). Solo admins; sin estado de juego activo.';
