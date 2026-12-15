-- Solo beta1-demo. Storage conserva el audio fuera de las tablas de soporte
-- y de la publicación Realtime. El servidor valida el WAV antes de subirlo.
BEGIN;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  VALUES ('beta-voice','beta-voice',false,2880044,ARRAY['audio/wav']);
CREATE POLICY beta_voice_private_objects ON storage.objects AS RESTRICTIVE
  FOR ALL TO anon, authenticated USING (bucket_id <> 'beta-voice') WITH CHECK (bucket_id <> 'beta-voice');
CREATE POLICY beta_voice_private_bucket ON storage.buckets AS RESTRICTIVE
  FOR ALL TO anon, authenticated USING (id <> 'beta-voice') WITH CHECK (id <> 'beta-voice');

CREATE TABLE public.beta_voice_reports (
  ticket_id uuid PRIMARY KEY REFERENCES public.issue_tickets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id),
  operation_id uuid NOT NULL,
  storage_path text NOT NULL UNIQUE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 46 AND 2880044 AND size_bytes%2=0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(user_id,operation_id)
);
ALTER TABLE public.beta_voice_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_voice_reports FROM PUBLIC, anon, authenticated, service_role;

-- El texto conserva la RPC, sus comprobaciones y la deduplicación por contenido.
-- La etiqueta que activa el reproductor queda reservada a las notas de voz.
ALTER FUNCTION public.create_support_issue(text,text,text,text,timestamptz)
  RENAME TO beta_create_text_issue_internal;
REVOKE ALL ON FUNCTION public.beta_create_text_issue_internal(text,text,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.create_support_issue(
  p_category text, p_message text, p_transaction_reference text DEFAULT NULL,
  p_table_reference text DEFAULT NULL, p_occurred_at timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  IF p_category='beta_bug' AND p_message ~ '^[[:space:]]*\[Voz beta · ' THEN
    RETURN jsonb_build_object('success',false,'error','Datos del reclamo inválidos');
  END IF;
  RETURN public.beta_create_text_issue_internal(
    p_category,p_message,p_transaction_reference,p_table_reference,p_occurred_at
  );
END $$;
REVOKE ALL ON FUNCTION public.create_support_issue(text,text,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_support_issue(text,text,text,text,timestamptz) TO authenticated;

-- Cada intento tiene un archivo nuevo. Solo el primero confirmado queda vinculado.
CREATE FUNCTION public.create_beta_voice_issue(
  p_user_id uuid, p_operation_id uuid, p_message text, p_path text, p_sha256 text, p_size integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  invalid CONSTANT jsonb := '{"success":false,"code":"invalid"}';
  previous public.beta_voice_reports%ROWTYPE;
  ticket uuid;
BEGIN
  IF (p_message ~ '^\[Voz beta · (Inicio|Lobby|Mesa)\] [^[:space:]]'
      AND char_length(p_message)<=2000 AND p_sha256 ~ '^[0-9a-f]{64}$'
      AND p_size BETWEEN 46 AND 2880044 AND p_size%2=0
      AND p_path ~ ('^'||p_user_id||'/'||p_operation_id
                    ||'/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.wav$')) IS NOT TRUE
    THEN RETURN invalid; END IF;

  PERFORM 1 FROM public.profiles
    WHERE id=p_user_id AND role='player' AND is_banned IS FALSE FOR SHARE;
  IF NOT FOUND OR EXISTS (
    SELECT FROM public.user_sanctions s WHERE s.user_id=p_user_id
      AND s.sanction_type IN ('full_suspension','permanent_ban') AND s.revoked_at IS NULL
      AND s.starts_at<=clock_timestamp() AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp())
  ) THEN RETURN invalid; END IF;

  -- Mismo candado y ventana que beta_create_text_issue_internal. Los reintentos
  -- idénticos devuelven la referencia original incluso al agotar la cuota.
  PERFORM pg_advisory_xact_lock(hashtextextended('beta_bug:'||p_user_id,0));
  SELECT * INTO previous FROM public.beta_voice_reports
    WHERE user_id=p_user_id AND operation_id=p_operation_id;
  IF FOUND THEN
    IF previous.sha256<>p_sha256 OR previous.size_bytes<>p_size OR NOT EXISTS (
      SELECT FROM public.issue_tickets WHERE id=previous.ticket_id AND user_id=p_user_id AND description=p_message
    ) THEN RETURN invalid; END IF;
    RETURN jsonb_build_object('success',true,'ticket_id',previous.ticket_id,'path',previous.storage_path);
  END IF;
  IF (SELECT count(*) FROM public.issue_tickets
        WHERE user_id=p_user_id AND category='beta_bug' AND created_at>=now()-interval '10 minutes')>=3
    THEN RETURN jsonb_build_object('success',false,'code','beta_limit'); END IF;

  IF NOT EXISTS (
    SELECT FROM storage.objects WHERE bucket_id='beta-voice' AND name=p_path
      AND metadata->>'mimetype'='audio/wav' AND metadata->>'size'=p_size::text
      AND created_at>clock_timestamp()-interval '1 hour' AND created_at<=clock_timestamp()
  ) THEN RETURN invalid; END IF;
  INSERT INTO public.issue_tickets(user_id,category,description,occurred_at)
    VALUES (p_user_id,'beta_bug',p_message,now()) RETURNING id INTO STRICT ticket;
  INSERT INTO public.issue_ticket_messages(ticket_id,author_id,from_admin,message)
    VALUES (ticket,p_user_id,false,p_message);
  INSERT INTO public.beta_voice_reports(ticket_id,user_id,operation_id,storage_path,sha256,size_bytes)
    VALUES (ticket,p_user_id,p_operation_id,p_path,p_sha256,p_size);
  RETURN jsonb_build_object('success',true,'ticket_id',ticket,'path',p_path);
END $$;
REVOKE ALL ON FUNCTION public.create_beta_voice_issue(uuid,uuid,text,text,text,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_beta_voice_issue(uuid,uuid,text,text,text,integer) TO service_role;

-- El JWT original es imprescindible. La ruta por sí sola no concede descarga.
CREATE FUNCTION public.get_beta_voice_path(p_ticket_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT FROM public.issue_tickets t
    WHERE t.id=p_ticket_id AND t.category='beta_bug'
      AND ((public.is_admin() AND auth.jwt()->>'aal'='aal2')
        OR (t.user_id=auth.uid() AND public.is_admin() IS FALSE))
  ) THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  RETURN (SELECT storage_path FROM public.beta_voice_reports
    WHERE ticket_id=p_ticket_id AND created_at>statement_timestamp()-interval '30 days');
END $$;
REVOKE ALL ON FUNCTION public.get_beta_voice_path(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_beta_voice_path(uuid) TO authenticated;

-- El trabajador borra por la API de Storage. Un objeto huérfano ya no puede
-- asociarse a una nota nueva cuando pasa a ser candidato para la limpieza.
CREATE FUNCTION public.list_expired_beta_voice()
RETURNS TABLE(path text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.name FROM storage.objects o
    LEFT JOIN public.beta_voice_reports v ON v.storage_path=o.name
  WHERE o.bucket_id='beta-voice'
    AND o.name ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){2}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.wav$'
    AND ((v.ticket_id IS NULL AND o.created_at<=statement_timestamp()-interval '2 hours')
      OR v.created_at<=statement_timestamp()-interval '30 days')
  ORDER BY o.created_at,o.name LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.list_expired_beta_voice() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_expired_beta_voice() TO service_role;
COMMIT;
