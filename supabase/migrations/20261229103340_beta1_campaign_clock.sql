-- Solo Beta 1. Estado informativo de la portada sin permisos sobre la tabla.
-- Las altas, fichas y partidas siguen usando sus propias comprobaciones.
BEGIN;
CREATE FUNCTION public.beta_campaign_clock(p_target text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN instant >= c.ends_at THEN jsonb_build_object('phase','ended')
    ELSE jsonb_build_object(
      'phase',CASE WHEN instant < c.starts_at THEN 'upcoming'
                   WHEN c.enabled THEN 'open' ELSE 'paused' END,
      'next_ms',ceil(extract(epoch FROM
        (CASE WHEN instant < c.starts_at THEN c.starts_at ELSE c.ends_at END - instant))*1000))
    END
  FROM public.beta_campaign c
  CROSS JOIN (SELECT statement_timestamp() AS instant) t
  WHERE c.target=p_target;
$$;
REVOKE ALL ON FUNCTION public.beta_campaign_clock(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.beta_campaign_clock(text) TO service_role;
COMMIT;
