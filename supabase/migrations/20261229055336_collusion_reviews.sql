-- Una resolución previa sin clasificación no equivale a descartar indicios.
ALTER TABLE public.server_alerts
  ADD COLUMN review_outcome text,
  ADD COLUMN review_case_id uuid REFERENCES public.admin_dispute_cases(id) ON DELETE RESTRICT,
  ADD CONSTRAINT server_alert_review_consistent CHECK (
    (review_outcome IS NULL AND review_case_id IS NULL) OR
    (review_outcome IS NOT NULL AND category='collusion' AND resolved AND resolved_at IS NOT NULL
     AND review_outcome IN ('no_evidence','insufficient','investigation')
     AND (review_outcome='investigation')=(review_case_id IS NOT NULL))
  );
CREATE INDEX server_alerts_collusion_window ON public.server_alerts(created_at) WHERE category='collusion';

-- El navegador solo elige el aviso y la decisión. El expediente se abre con
-- referencias validadas en el servidor. No se copia el mensaje ni el estado de juego.
CREATE FUNCTION public.admin_review_collusion(p_alert_id uuid,p_outcome text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid:=auth.uid();
  notice public.server_alerts%ROWTYPE;
  subjects uuid[];
  opened jsonb;
  case_id uuid;
BEGIN
  IF actor IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('no_evidence','insufficient','investigation') THEN
    RAISE EXCEPTION 'Decisión inválida' USING ERRCODE='22023';
  END IF;
  SELECT * INTO notice FROM public.server_alerts WHERE id=p_alert_id AND category='collusion' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aviso de colusión no encontrado' USING ERRCODE='22023';
  END IF;
  IF notice.resolved THEN
    IF notice.review_outcome IS DISTINCT FROM p_outcome THEN
      RAISE EXCEPTION 'El aviso ya fue revisado' USING ERRCODE='P0409';
    END IF;
  ELSE
    IF p_outcome='investigation' THEN
      BEGIN
        subjects:=ARRAY[(notice.metadata->>'player_1')::uuid,(notice.metadata->>'player_2')::uuid];
        IF notice.metadata->>'player_3' IS NOT NULL THEN
          subjects:=array_append(subjects,(notice.metadata->>'player_3')::uuid);
        END IF;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Cuentas inválidas en el aviso' USING ERRCODE='22023';
      END;
      IF (SELECT count(*) FROM public.profiles WHERE id=ANY(subjects) AND role='player')<>cardinality(subjects) THEN
        RAISE EXCEPTION 'No se pudieron confirmar las cuentas' USING ERRCODE='22023';
      END IF;
      opened:=public.create_admin_investigation(
        'collusion','Revisión de coincidencias entre cuentas',
        'Consulta el aviso y los movimientos de las cuentas vinculadas antes de sacar conclusiones.',
        CASE WHEN notice.severity='critical' THEN 'critical' ELSE 'high' END,
        'server_alert',subjects,notice.game_id,NULL,
        jsonb_build_array(jsonb_build_object('entity','alert','entity_id',notice.id,'label','Aviso de colusión')));
      case_id:=(opened->>'id')::uuid;
      IF opened->>'success' IS DISTINCT FROM 'true' OR case_id IS NULL THEN
        RAISE EXCEPTION 'No se pudo abrir la investigación con esa evidencia' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
      VALUES(actor,'admin','dispute_created','disputes','dispute',case_id::text,
        jsonb_build_object('source','server_alert','investigation_type','collusion','alert_id',notice.id,'evidence_count',1));
    END IF;

    UPDATE public.server_alerts SET resolved=true,resolved_by=actor,resolved_at=clock_timestamp(),
      review_outcome=p_outcome,review_case_id=case_id WHERE id=p_alert_id RETURNING * INTO notice;
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(actor,'admin','alert_resolved','alerts','server_alert',notice.id::text,
      jsonb_strip_nulls(jsonb_build_object('outcome',p_outcome,'case_id',case_id)));
  END IF;
  RETURN jsonb_build_object('outcome',notice.review_outcome,'case_id',notice.review_case_id,'resolved_at',notice.resolved_at);
END $$;
REVOKE ALL ON FUNCTION public.admin_review_collusion(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_review_collusion(uuid,text) TO authenticated;

-- La misma página incluye el enlace al expediente y, al abrir la categoría
-- sin más filtros, una síntesis de treinta días. Ambos usan la misma instantánea.
CREATE OR REPLACE FUNCTION public.admin_alert_feed(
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
      a.resolved,a.resolved_at,a.resolved_by,a.review_outcome,a.review_case_id,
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
  IF p_category='collusion' AND p_severity='all' AND term='' AND p_before_at IS NULL THEN
    -- Una alerta puede tener varias señales. Solo la fila global las cuenta una vez.
    WITH observations AS (
      SELECT CASE WHEN NOT resolved THEN 'pending' ELSE coalesce(review_outcome,'unclassified') END AS decision,
        ARRAY['all',
          CASE WHEN metadata @> '{"frequent":true}' THEN 'frequent' END,
          CASE WHEN metadata @> '{"frequent":true}' AND metadata->'games_together'=metadata->'full_table_games'
            THEN 'full_table' END,
          CASE WHEN metadata @> '{"device_overlap":true}' THEN 'device' END,
          CASE WHEN jsonb_typeof(metadata->'one_way_wins')='number' AND metadata->'one_way_wins'>='3'::jsonb
            THEN 'one_way' END,
          CASE WHEN jsonb_typeof(metadata->'transfers')='number' AND metadata->'transfers'>'0'::jsonb
            THEN 'direct' END,
          CASE WHEN metadata->>'player_3' IS NOT NULL THEN 'indirect' END] AS signals
      FROM public.server_alerts
      WHERE category='collusion' AND created_at>statement_timestamp()-interval '30 days'
        AND created_at<=statement_timestamp()
    ), counts AS (
      SELECT signal,count(*) FILTER (WHERE decision='pending') AS pending,
        count(*) FILTER (WHERE decision='no_evidence') AS no_evidence,
        count(*) FILTER (WHERE decision='insufficient') AS insufficient,
        count(*) FILTER (WHERE decision='investigation') AS investigation,
        count(*) FILTER (WHERE decision='unclassified') AS unclassified
      FROM (VALUES ('all'),('frequent'),('full_table'),('device'),('one_way'),('direct'),('indirect')) labels(signal)
      LEFT JOIN observations ON signal=ANY(signals) GROUP BY signal
    )
    SELECT result||jsonb_build_object('review_summary',jsonb_object_agg(signal,to_jsonb(c)-'signal'))
      INTO result FROM counts c;
  END IF;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid) TO authenticated;
