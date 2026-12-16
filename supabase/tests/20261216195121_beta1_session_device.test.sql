-- Solo en el PostgreSQL desechable del ensayo.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_setting('listen_addresses') <> '' THEN RAISE EXCEPTION 'Se requiere aislamiento sin TCP'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid, created_at timestamptz);
INSERT INTO auth.users(id) VALUES ('10000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username,role,is_banned) VALUES ('10000000-0000-4000-8000-000000000001','sesionUno','player',false);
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
RESET ROLE;
DO $$
DECLARE
  u uuid := '10000000-0000-4000-8000-000000000001';
  lease uuid := gen_random_uuid();
  d text;
BEGIN
  IF has_function_privilege('authenticated','public.recover_beta_seat(uuid,text,uuid,text)','EXECUTE')
     OR has_function_privilege('anon','public.recover_beta_seat(uuid,text,uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.recover_beta_seat(uuid,text,uuid,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Privilegios de recuperación incorrectos'; END IF;
  SELECT last_device_id INTO STRICT d FROM public.profiles WHERE id=u;
  INSERT INTO public.table_seats(user_id,room_id,beta_lease_id,last_seen_at)
    VALUES(u,'sala',lease,now()-interval '3 minutes');
  IF public.renew_beta_seats('sala',ARRAY[u]) IS NOT FALSE
     OR public.recover_beta_seat(u,'sala',lease,'anterior') IS NOT FALSE
     OR public.recover_beta_seat(u,'otra',lease,d) IS NOT FALSE
     OR public.is_user_seated(u) THEN RAISE EXCEPTION 'Reserva no confirmada'; END IF;
  IF public.recover_beta_seat(u,'sala',lease,d) IS NOT TRUE
    THEN RAISE EXCEPTION 'La reserva vencida no se recuperó'; END IF;
  IF NOT public.is_user_seated(u) THEN RAISE EXCEPTION 'La plaza sigue vencida'; END IF;
  UPDATE public.table_seats SET beta_lease_id=gen_random_uuid(),last_seen_at=now()-interval '3 minutes' WHERE user_id=u;
  IF public.recover_beta_seat(u,'sala',lease,d) IS NOT FALSE OR public.is_user_seated(u)
    THEN RAISE EXCEPTION 'Se renovó una reserva posterior'; END IF;
  DELETE FROM public.table_seats WHERE user_id=u;
  IF public.recover_beta_seat(u,'sala',lease,d) IS NOT FALSE THEN RAISE EXCEPTION 'Se creó una plaza'; END IF;
END $$;
ROLLBACK;
