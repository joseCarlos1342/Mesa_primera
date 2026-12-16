-- AUTH-02: persistir nombre y avatar desde el alta inicial y completar campos
-- faltantes al confirmar el teléfono tras el OTP (sin confiar en el rol del cliente).
CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_username text := COALESCE(
    NULLIF(left(btrim(NEW.raw_user_meta_data->>'username'), 30), ''),
    NEW.phone,
    NEW.email,
    'user_' || substr(NEW.id::text, 1, 8)
  );
  v_full_name text := NULLIF(left(btrim(NEW.raw_user_meta_data->>'full_name'), 120), '');
  v_avatar_url text := NULLIF(left(btrim(NEW.raw_user_meta_data->>'avatar_url'), 255), '');
BEGIN
  INSERT INTO public.profiles (id, username, full_name, avatar_url, role)
  VALUES (NEW.id, v_username, v_full_name, v_avatar_url, 'player')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.wallets (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.player_stats (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_my_auth_profile(p_confirm_pin boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.profiles p
     SET phone = '+' || ltrim(u.phone, '+'),
         full_name = COALESCE(
           NULLIF(btrim(p.full_name), ''),
           NULLIF(left(btrim(u.raw_user_meta_data->>'full_name'), 120), '')
         ),
         avatar_url = COALESCE(
           NULLIF(btrim(p.avatar_url), ''),
           NULLIF(left(btrim(u.raw_user_meta_data->>'avatar_url'), 255), ''),
           'as-oros'
         ),
         has_pin = CASE WHEN p_confirm_pin THEN true ELSE p.has_pin END
    FROM auth.users u
   WHERE p.id = auth.uid() AND u.id = p.id AND p.role = 'player'
     AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[0-9]{7,15}$'
     AND (NOT p_confirm_pin OR nullif(u.encrypted_password, '') IS NOT NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Identidad no confirmada' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_my_auth_profile(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_my_auth_profile(boolean) TO authenticated;
