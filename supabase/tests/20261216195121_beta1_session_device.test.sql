-- Solo en el PostgreSQL desechable del ensayo.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_setting('listen_addresses') <> '' THEN RAISE EXCEPTION 'Se requiere aislamiento sin TCP'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid, created_at timestamptz);
INSERT INTO auth.users(id) VALUES ('10000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username,role) VALUES ('10000000-0000-4000-8000-000000000001','sesionUno','player');
INSERT INTO auth.sessions(id,user_id,created_at) VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now() - interval '1 minute'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',now());
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}';
DO $$ DECLARE claims jsonb := current_setting('request.jwt.claims')::jsonb; actual uuid; BEGIN
  BEGIN
    PERFORM public.rotate_my_profile_device();
    RAISE EXCEPTION 'Rotación sin sesión';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',(claims || '{"session_id":"20000000-0000-4000-8000-000000000001"}')::text,true);
  IF public.rotate_my_profile_device() IS DISTINCT FROM '3d6ed8e3-ff7b-6033-ac48-c21b12e4e0f5'::uuid THEN
    RAISE EXCEPTION 'Huella distinta del motor';
  END IF;
  PERFORM set_config('request.jwt.claims',(claims || '{"session_id":"20000000-0000-4000-8000-000000000002"}')::text,true);
  actual := public.rotate_my_profile_device();
  IF actual IS NULL OR actual = '3d6ed8e3-ff7b-6033-ac48-c21b12e4e0f5' OR actual IS DISTINCT FROM public.rotate_my_profile_device() THEN
    RAISE EXCEPTION 'Rotación o renovación inconsistente';
  END IF;
  PERFORM set_config('request.jwt.claims',(claims || '{"session_id":"20000000-0000-4000-8000-000000000001"}')::text,true);
  BEGIN
    PERFORM public.rotate_my_profile_device();
    RAISE EXCEPTION 'Una sesión desplazada volvió a tomar el control';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Auth elimina la fila de la sesión ganadora al cerrar sesión en ese dispositivo.
RESET ROLE;
DELETE FROM auth.sessions WHERE id='20000000-0000-4000-8000-000000000002';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.rotate_my_profile_device();
    RAISE EXCEPTION 'La sesión anterior recuperó el control tras cerrar la más reciente';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO auth.sessions(id,user_id,created_at) VALUES
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001',now() + interval '1 minute');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","session_id":"20000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal1"}';
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM public.beta_session_fence;
    RAISE EXCEPTION 'Lectura de la fecha de sesión permitida';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    DELETE FROM public.beta_session_fence;
    RAISE EXCEPTION 'Borrado de la fecha de sesión permitido';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.rotate_my_profile_device() IS NULL THEN RAISE EXCEPTION 'No pudo entrar una sesión posterior'; END IF;
END $$;
ROLLBACK;
