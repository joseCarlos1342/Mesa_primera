-- La sesión Auth permanece estable al renovar el JWT. La huella no revela su id.
CREATE OR REPLACE FUNCTION public.rotate_my_profile_device() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_session uuid := (auth.jwt()->>'session_id')::uuid;
  v_profile public.profiles%ROWTYPE;
  v_device uuid;
  v_created timestamptz;
BEGIN
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501'; END IF;
  IF v_profile.role = 'player' THEN
    SELECT created_at INTO v_created FROM auth.sessions WHERE id = v_session AND user_id = v_user;
    -- Un JWT aún vigente de una sesión desplazada no debe recuperar el control.
    IF v_created IS NULL OR EXISTS (
      SELECT 1 FROM auth.sessions s WHERE s.user_id = v_user
        AND (s.created_at, s.id) > (v_created, v_session)
        AND substr(encode(sha256(convert_to('mesa-b1:' || v_user || ':' || s.id, 'UTF8')), 'hex'), 1, 32)::uuid::text
            = v_profile.last_device_id
    ) THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501'; END IF;
    v_device := substr(encode(sha256(convert_to('mesa-b1:' || v_user || ':' || v_session, 'UTF8')), 'hex'), 1, 32)::uuid;
  ELSIF auth.jwt()->>'aal' = 'aal2' THEN
    v_device := gen_random_uuid();
  ELSE
    RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501';
  END IF;
  UPDATE public.profiles SET last_device_id = v_device::text, is_online = true WHERE id = v_user;
  RETURN v_device;
END $$;
REVOKE ALL ON FUNCTION public.rotate_my_profile_device() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_my_profile_device() TO authenticated;
