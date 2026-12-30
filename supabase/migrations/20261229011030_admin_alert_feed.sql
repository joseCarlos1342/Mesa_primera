-- Los avisos de un mismo barrido comparten created_at. El id deshace el empate
-- incluso si otro operador resuelve el último aviso entre dos consultas.
CREATE INDEX server_alerts_page_order ON public.server_alerts(created_at DESC,id DESC);
CREATE INDEX server_alerts_pending_order ON public.server_alerts(created_at DESC,id DESC) WHERE NOT resolved;

CREATE FUNCTION public.admin_alert_feed(
  p_query text DEFAULT '', p_severity text DEFAULT 'all', p_category text DEFAULT 'all',
  p_resolved boolean DEFAULT false, p_before_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  term text := lower(btrim(p_query));
  result jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_query IS NULL OR length(p_query)>160 OR p_category IS NULL OR length(p_category) NOT BETWEEN 1 AND 64
     OR p_severity IS NULL OR p_severity NOT IN ('all','critical','warning','info') OR p_resolved IS NULL
     OR (p_before_at IS NULL)<>(p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Filtros de alertas inválidos' USING ERRCODE='22023';
  END IF;

  WITH batch AS MATERIALIZED (
    SELECT a.id,a.created_at,a.severity,a.category,a.title,a.message,a.room_id,a.game_id,a.player_id,
      a.resolved,a.resolved_at,a.resolved_by,
      CASE WHEN a.category='collusion' THEN jsonb_strip_nulls(jsonb_build_object(
        'player_1',a.metadata->>'player_1','player_2',a.metadata->>'player_2','player_3',a.metadata->>'player_3'
      )) ELSE '{}'::jsonb END AS metadata
    FROM public.server_alerts a
    WHERE (p_resolved OR NOT a.resolved)
      AND (p_severity='all' OR a.severity=p_severity)
      AND (p_category='all' OR a.category=p_category)
      AND (p_before_at IS NULL OR (a.created_at,a.id)<(p_before_at,p_before_id))
      AND (term='' OR strpos(lower(a.title),term)>0 OR strpos(lower(a.message),term)>0
        OR strpos(lower(a.category),term)>0 OR term IN (a.id::text,a.game_id::text,a.player_id::text,lower(a.room_id))
        OR (a.category='collusion' AND term IN (lower(a.metadata->>'player_1'),lower(a.metadata->>'player_2'),
                                               lower(a.metadata->>'player_3'))))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 51
  ), page AS (
    SELECT * FROM batch ORDER BY created_at DESC,id DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'items',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC,p.id DESC) FROM page p),'[]'::jsonb),
    'more',EXISTS(SELECT FROM batch OFFSET 50),
    'categories',ARRAY(SELECT DISTINCT category FROM public.server_alerts WHERE length(category) BETWEEN 1 AND 64 ORDER BY category)
  ) INTO result;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid) TO authenticated;
