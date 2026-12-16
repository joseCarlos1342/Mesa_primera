BEGIN;
-- Auth elimina sesiones al salir. Conservar solo la fecha de la última
-- sesión aceptada para que una anterior no pueda recuperar el control.
CREATE TABLE public.beta_session_fence (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  session_started_at timestamptz NOT NULL
);
ALTER TABLE public.beta_session_fence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_session_fence FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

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
    IF v_created IS NULL THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501'; END IF;
    v_device := substr(encode(sha256(convert_to('mesa-b1:' || v_user || ':' || v_session, 'UTF8')), 'hex'), 1, 32)::uuid;
    -- Una renovación conserva su fecha y su huella. Ante un empate entre
    -- sesiones diferentes prevalece la primera aceptada bajo el bloqueo del perfil.
    INSERT INTO public.beta_session_fence AS fence(user_id, session_started_at)
    VALUES (v_user, v_created)
    ON CONFLICT (user_id) DO UPDATE SET session_started_at = EXCLUDED.session_started_at
    WHERE fence.session_started_at < EXCLUDED.session_started_at
       OR (fence.session_started_at = EXCLUDED.session_started_at AND v_profile.last_device_id = v_device::text);
    IF NOT FOUND THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501'; END IF;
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
COMMIT;
