-- La cuota de registros no alcanza a los objetos que se suben sin registrar.
-- Comprobar también esos archivos antes de aceptar otra carga directa.
CREATE FUNCTION public.beta_support_upload_available() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid:=auth.uid();
BEGIN
  IF actor IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('beta:upload:'||actor,0));
  RETURN NOT EXISTS (
    SELECT FROM storage.objects
     WHERE bucket_id IN ('support-attachments','issue-attachments')
       AND owner_id=actor::text AND created_at>clock_timestamp()-interval '10 minutes'
     OFFSET 9
  );
END $$;
REVOKE ALL ON FUNCTION public.beta_support_upload_available() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.beta_support_upload_available() TO authenticated;

CREATE POLICY beta_support_upload_limit ON storage.objects AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (
    CASE WHEN bucket_id IN ('support-attachments','issue-attachments')
      THEN owner_id=auth.uid()::text AND public.beta_support_upload_available()
      ELSE true END
  );
