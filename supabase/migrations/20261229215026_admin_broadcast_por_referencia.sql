-- La búsqueda por referencia también debe encontrar avisos fuera de la página reciente.
-- El filtro se aplica antes del límite, con los mismos permisos y recuentos.
CREATE FUNCTION public.admin_broadcast_history(p_limit integer, p_id uuid)
RETURNS TABLE(id uuid,type text,title text,body text,created_at timestamptz,audience_count integer,
  read_count bigint,push_sent_count bigint,push_failed_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT b.id,b.type::text,b.title,b.body,b.created_at,b.audience_count::integer,
      count(n.read_at),count(d.push_sent_at),count(d.push_failed_at)
    FROM (SELECT m.* FROM public.broadcast_messages m
          WHERE p_id IS NULL OR m.id=p_id
          ORDER BY m.created_at DESC,m.id DESC LIMIT greatest(1,least(p_limit,100))) b
    LEFT JOIN public.broadcast_deliveries d ON d.broadcast_id=b.id
    LEFT JOIN public.notifications n ON n.id=d.notification_id AND n.user_id=d.user_id AND n.broadcast_id=b.id
    GROUP BY b.id,b.type,b.title,b.body,b.created_at,b.audience_count
    ORDER BY b.created_at DESC,b.id DESC;
END $$;
REVOKE ALL ON FUNCTION public.admin_broadcast_history(integer,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_broadcast_history(integer,uuid) TO authenticated;

-- Mantener la firma utilizada por el historial sin filtro.
CREATE OR REPLACE FUNCTION public.admin_broadcast_history(p_limit integer DEFAULT 50)
RETURNS TABLE(id uuid,type text,title text,body text,created_at timestamptz,audience_count integer,
  read_count bigint,push_sent_count bigint,push_failed_count bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT * FROM public.admin_broadcast_history(p_limit,NULL::uuid);
$$;
REVOKE ALL ON FUNCTION public.admin_broadcast_history(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_broadcast_history(integer) TO authenticated;
