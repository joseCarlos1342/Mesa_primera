-- No conceder acceso a filas privadas para resolver apodos de terceros.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can search other profiles" ON public.profiles;
DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
CREATE POLICY "Admins can view all profiles" ON public.profiles
  FOR SELECT TO authenticated USING (
    (SELECT public.is_admin()) AND (SELECT auth.jwt()->>'aal') = 'aal2'
  );

-- Un alta incompleta puede tener el correo o teléfono como username provisional.
CREATE FUNCTION public.visible_player_alias(p_alias text, p_phone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_alias LIKE '%@%' OR p_alias LIKE '+%' THEN NULL
    WHEN p_alias ~ '^[0-9]{7,}$' AND
      (nullif(p_phone,'') IS NULL OR right(p_phone,length(p_alias)) = p_alias) THEN NULL
    ELSE p_alias END
$$;
REVOKE ALL ON FUNCTION public.visible_player_alias(text,text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.search_player_aliases(p_query text)
RETURNS TABLE(id uuid, username text, avatar_url text, level integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.username, p.avatar_url, p.level
  FROM public.profiles p
  WHERE p.role = 'player' AND p.id <> auth.uid()
    AND char_length(btrim(p_query)) BETWEEN 3 AND 20
    AND strpos(lower(p.username), lower(btrim(p_query))) > 0
    AND public.visible_player_alias(p.username,p.phone) IS NOT NULL
  ORDER BY p.username, p.id LIMIT 10
$$;
REVOKE ALL ON FUNCTION public.search_player_aliases(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_player_aliases(text) TO authenticated;

CREATE FUNCTION public.my_player_friendships()
RETURNS TABLE(friendship_id uuid, status text, outgoing boolean, nickname text,
              id uuid, username text, avatar_url text, level integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id, f.status, f.user_id = auth.uid(),
    CASE WHEN f.user_id = auth.uid() THEN f.nickname_for_friend ELSE f.nickname_for_user END,
    p.id, coalesce(public.visible_player_alias(p.username,p.phone),'Jugador'), p.avatar_url, p.level
  FROM public.friendships f
  JOIN public.profiles p ON p.id = CASE WHEN f.user_id = auth.uid() THEN f.friend_id ELSE f.user_id END
  WHERE (f.user_id = auth.uid() OR f.friend_id = auth.uid())
    AND f.status IN ('pending','accepted') AND p.role = 'player'
$$;
REVOKE ALL ON FUNCTION public.my_player_friendships() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_player_friendships() TO authenticated;

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE(username, full_name, avatar_url) ON public.profiles TO authenticated;

CREATE FUNCTION public.touch_profile_timestamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.touch_profile_timestamp() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER profile_timestamp BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_profile_timestamp();

-- El cliente no elige ni el teléfono ni el estado de las credenciales.
CREATE FUNCTION public.sync_my_auth_profile(p_confirm_pin boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.profiles p
     SET phone = '+' || ltrim(u.phone, '+'),
         has_pin = CASE WHEN p_confirm_pin THEN true ELSE p.has_pin END
    FROM auth.users u
   WHERE p.id = auth.uid() AND u.id = p.id AND p.role = 'player'
     AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[0-9]{7,15}$'
     AND (NOT p_confirm_pin OR nullif(u.encrypted_password, '') IS NOT NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Identidad no confirmada' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.sync_my_auth_profile(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_my_auth_profile(boolean) TO authenticated;

CREATE FUNCTION public.rotate_my_profile_device() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_device uuid := gen_random_uuid();
BEGIN
  UPDATE public.profiles SET last_device_id = v_device::text, is_online = true
   WHERE id = auth.uid() AND (role = 'player' OR auth.jwt()->>'aal' = 'aal2');
  IF NOT FOUND THEN RAISE EXCEPTION 'Sesión inválida' USING ERRCODE = '42501'; END IF;
  RETURN v_device;
END $$;
REVOKE ALL ON FUNCTION public.rotate_my_profile_device() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_my_profile_device() TO authenticated;

CREATE FUNCTION public.set_player_ban(p_user_id uuid, p_banned boolean, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF p_banned IS NULL OR (p_banned AND coalesce(length(btrim(p_reason)),0) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'Bloqueo inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles
     SET is_banned = p_banned, ban_reason = CASE WHEN p_banned THEN btrim(p_reason) END,
         banned_at = CASE WHEN p_banned THEN now() END,
         banned_by = CASE WHEN p_banned THEN auth.uid() END
   WHERE id = p_user_id AND role = 'player';
  IF NOT FOUND THEN RAISE EXCEPTION 'Jugador no encontrado'; END IF;
  INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,details)
  VALUES (auth.uid(), CASE WHEN p_banned THEN 'user_banned' ELSE 'user_unbanned' END,
          'user',p_user_id::text,jsonb_build_object('is_banned',p_banned,
          'ban_reason',CASE WHEN p_banned THEN btrim(p_reason) END));
END $$;
REVOKE ALL ON FUNCTION public.set_player_ban(uuid,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_player_ban(uuid,boolean,text) TO authenticated;
