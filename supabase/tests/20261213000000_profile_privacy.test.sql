-- Solo en el PostgreSQL desechable del ensayo.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_setting('listen_addresses') <> '' THEN RAISE EXCEPTION 'Se requiere aislamiento sin TCP'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
-- El bootstrap de ensayo solo reproduce una parte de Auth.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
INSERT INTO auth.users(id) SELECT ('10000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,6) n;
INSERT INTO public.profiles(id,username,role,phone,full_name) VALUES
 ('10000000-0000-4000-8000-000000000001','aliasUno','player',NULL,NULL),
 ('10000000-0000-4000-8000-000000000002','aliasDos','player','+570000000000','NombrePrivado'),
 ('10000000-0000-4000-8000-000000000003','aliasAdmin','admin',NULL,NULL),
 ('10000000-0000-4000-8000-000000000004','alias@example.invalid','player',NULL,NULL),
 ('10000000-0000-4000-8000-000000000005','1234567890','player','+573000000005','Jugador'),
 ('10000000-0000-4000-8000-000000000006','573000000006','player',NULL,NULL);
INSERT INTO public.friendships(user_id,friend_id,status,nickname_for_friend)
VALUES ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','accepted','Amigo');
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid, created_at timestamptz);
INSERT INTO auth.sessions(id,user_id,created_at) VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now());
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","session_id":"20000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}';
DO $$ DECLARE col text; BEGIN
  FOREACH col IN ARRAY ARRAY['is_banned','level','id','role','ban_reason','banned_by','banned_at',
    'phone','has_pin','last_device_id','is_online','created_at','updated_at'] LOOP
    BEGIN
      EXECUTE format('UPDATE public.profiles SET %I = %I WHERE id=auth.uid()',col,col);
      RAISE EXCEPTION 'Escritura directa permitida: %',col;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM public.sync_my_auth_profile();
    RAISE EXCEPTION 'Sincronización de teléfono no confirmado';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_player_ban('10000000-0000-4000-8000-000000000002',true,'prueba');
    RAISE EXCEPTION 'Jugador modifica sanciones';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
UPDATE auth.users SET phone='573000000001',phone_confirmed_at=now(),encrypted_password='fixture'
  WHERE id='10000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ DECLARE device uuid; BEGIN
  PERFORM public.sync_my_auth_profile(true);
  device := public.rotate_my_profile_device();
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id=auth.uid() AND phone='+573000000001'
    AND has_pin AND last_device_id=device::text AND is_online)
    THEN RAISE EXCEPTION 'Sincronización de Auth o sesión fallida'; END IF;
  UPDATE public.profiles SET username='otro' WHERE username='aliasDos';
  IF FOUND THEN RAISE EXCEPTION 'Modificó un perfil ajeno'; END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE id <> auth.uid()) THEN
    RAISE EXCEPTION 'Un jugador ve el perfil privado de otro'; END IF;
  UPDATE public.profiles SET avatar_url='as-oros' WHERE id=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'No puede editar su avatar'; END IF;
  IF (SELECT count(*) FROM public.search_player_aliases('ALIas')) <> 1
    OR NOT EXISTS (SELECT FROM public.search_player_aliases('alias') WHERE username='aliasDos')
    OR EXISTS (SELECT FROM public.search_player_aliases('NombrePrivado'))
    OR EXISTS (SELECT FROM public.search_player_aliases('0000'))
    OR NOT EXISTS (SELECT FROM public.search_player_aliases('12345') WHERE username='1234567890')
    OR EXISTS (SELECT FROM public.search_player_aliases('al'))
    OR EXISTS (SELECT FROM public.search_player_aliases('alias') p
      WHERE to_jsonb(p) - ARRAY['id','username','avatar_url','level'] <> '{}'::jsonb)
    THEN RAISE EXCEPTION 'Proyección social incorrecta'; END IF;
  IF NOT EXISTS (SELECT FROM public.my_player_friendships() WHERE username='aliasDos' AND nickname='Amigo' AND outgoing)
    THEN RAISE EXCEPTION 'Amistad propia no visible'; END IF;
  IF has_function_privilege('anon','public.search_player_aliases(text)','EXECUTE')
    OR has_function_privilege('anon','public.my_player_friendships()','EXECUTE')
    THEN RAISE EXCEPTION 'Directorio anónimo'; END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal1"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE id <> auth.uid()) OR EXISTS (SELECT FROM public.my_player_friendships())
    THEN RAISE EXCEPTION 'Admin AAL1 con acceso ajeno'; END IF;
  BEGIN
    PERFORM public.rotate_my_profile_device();
    RAISE EXCEPTION 'Admin AAL1 rota dispositivo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.set_player_ban('10000000-0000-4000-8000-000000000002',true,'prueba');
    RAISE EXCEPTION 'Admin AAL1 modifica sanciones';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal2"}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE username='aliasDos' AND phone IS NOT NULL)
    THEN RAISE EXCEPTION 'Falta lectura administrativa AAL2'; END IF;
  PERFORM public.rotate_my_profile_device();
  PERFORM public.set_player_ban('10000000-0000-4000-8000-000000000002',true,'prueba');
  IF NOT EXISTS (SELECT FROM public.profiles WHERE username='aliasDos' AND is_banned AND banned_by=auth.uid())
    THEN RAISE EXCEPTION 'No aplicó el bloqueo'; END IF;
  PERFORM public.set_player_ban('10000000-0000-4000-8000-000000000002',false,NULL);
  IF NOT EXISTS (SELECT FROM public.profiles WHERE username='aliasDos' AND NOT is_banned AND banned_by IS NULL)
    THEN RAISE EXCEPTION 'No levantó el bloqueo'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.admin_audit_log WHERE target_id='10000000-0000-4000-8000-000000000002'
      AND admin_id=auth.uid() AND action IN ('user_banned','user_unbanned')) <> 2
    THEN RAISE EXCEPTION 'Falta auditoría transaccional'; END IF;
END $$;
ROLLBACK;
