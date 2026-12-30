-- Solo la edición comercial registra pares de dispositivos de confianza.
BEGIN;
CREATE INDEX profiles_admin_directory ON public.profiles(created_at DESC NULLS LAST,id DESC);

-- La tabla de pares es privada. Exponer únicamente los titulares que el
-- administrador puede revisar, sin los vínculos ni los datos del dispositivo.
CREATE FUNCTION public.admin_shared_device_users()
RETURNS TABLE (user_id uuid) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF (auth.uid() IS NOT NULL AND auth.role()='authenticated' AND public.is_admin()
      AND auth.jwt()->>'aal'='aal2') IS NOT TRUE THEN
    RAISE EXCEPTION 'Se requiere administrador con segundo factor' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    WITH recent AS (
      SELECT d.player_1,d.player_2 FROM public.integrity_device_pairs d
      JOIN public.profiles a ON a.id=d.player_1 AND a.role='player'
      JOIN public.profiles b ON b.id=d.player_2 AND b.role='player'
      WHERE d.last_seen_at>statement_timestamp()-interval '30 days'
        AND d.last_seen_at<=statement_timestamp()
    )
    SELECT player_1 FROM recent UNION SELECT player_2 FROM recent;
END $$;

CREATE FUNCTION public.admin_shared_device_count()
RETURNS bigint LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT count(*) FROM public.admin_shared_device_users()
$$;

-- Los perfiles, estadísticas y saldos siguen sujetos a las políticas de la sesión.
CREATE FUNCTION public.admin_user_directory(
  p_query text DEFAULT '', p_shared_only boolean DEFAULT false,
  p_before_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  term text := lower(btrim(p_query));
  result jsonb;
BEGIN
  IF (auth.uid() IS NOT NULL AND auth.role()='authenticated' AND public.is_admin()
      AND auth.jwt()->>'aal'='aal2') IS NOT TRUE THEN
    RAISE EXCEPTION 'Se requiere administrador con segundo factor' USING ERRCODE='42501';
  END IF;
  IF p_query IS NULL OR length(p_query)>160 OR p_shared_only IS NULL
     OR (p_before_at IS NOT NULL AND p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Filtros de usuarios inválidos' USING ERRCODE='22023';
  END IF;

  WITH shared AS MATERIALIZED (
    SELECT user_id FROM public.admin_shared_device_users()
  ), batch AS MATERIALIZED (
    SELECT p.id,p.created_at FROM public.profiles p
    WHERE (NOT p_shared_only OR p.id IN (SELECT user_id FROM shared))
      AND CASE WHEN left(term,1)='@' THEN lower(p.username)=substr(term,2)
        ELSE term='' OR strpos(lower(p.full_name),term)>0 OR strpos(lower(p.username),term)>0
          OR strpos(p.phone,term)>0 OR strpos(p.id::text,term)>0 END
      AND (p_before_id IS NULL
        OR (p_before_at IS NOT NULL AND (p.created_at IS NULL OR (p.created_at,p.id)<(p_before_at,p_before_id)))
        OR (p_before_at IS NULL AND p.created_at IS NULL AND p.id<p_before_id))
    ORDER BY p.created_at DESC NULLS LAST,p.id DESC LIMIT 51
  ), page AS (
    SELECT id FROM batch ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 50
  ), items AS (
    SELECT p.id,p.created_at,p.role,coalesce(p.username,'') AS username,
      coalesce(nullif(p.full_name,''),nullif(p.username,''),'Desconocido') AS display_name,
      coalesce(p.phone,'') AS phone,coalesce(p.is_banned,false) AS is_banned,p.ban_reason,
      w.balance_cents,p.id IN (SELECT user_id FROM shared) AS "sharesDevice",
      coalesce(s.games_played,0) AS games_played
    FROM page l JOIN public.profiles p ON p.id=l.id
    LEFT JOIN public.wallets w ON w.user_id=l.id
    LEFT JOIN public.player_stats s ON s.user_id=l.id
  )
  SELECT jsonb_build_object(
    'items',coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.created_at DESC NULLS LAST,i.id DESC),'[]'::jsonb),
    'more',EXISTS(SELECT FROM batch OFFSET 50))
  INTO result FROM items i;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.admin_shared_device_users(), public.admin_shared_device_count(),
  public.admin_user_directory(text,boolean,timestamptz,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_shared_device_users(), public.admin_shared_device_count(),
  public.admin_user_directory(text,boolean,timestamptz,uuid) TO authenticated;
COMMIT;
