\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('70000000-0000-4000-8100-000000000001'),('70000000-0000-4000-8100-000000000002');
INSERT INTO public.profiles(id,username,role) VALUES
 ('70000000-0000-4000-8100-000000000001','adminqa','admin'),
 ('70000000-0000-4000-8100-000000000002','playerqa','player')
 ON CONFLICT (id) DO UPDATE SET role=excluded.role;
INSERT INTO public.broadcast_messages(id,admin_id,type,title,body,audience_count,created_at) VALUES
 ('70000000-0000-4000-8100-000000000011','70000000-0000-4000-8100-000000000001','promo','Anterior','Uno',1,now()-interval '1 day'),
 ('70000000-0000-4000-8100-000000000012','70000000-0000-4000-8100-000000000001','promo','Reciente','Dos',1,now());

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  admin_id uuid := '70000000-0000-4000-8100-000000000001';
  jugador_id uuid := '70000000-0000-4000-8100-000000000002';
  anterior uuid := '70000000-0000-4000-8100-000000000011';
BEGIN
  IF has_function_privilege('anon','public.admin_broadcast_history(integer,uuid)','EXECUTE')
     OR has_function_privilege('service_role','public.admin_broadcast_history(integer,uuid)','EXECUTE')
  THEN RAISE EXCEPTION 'El filtro expone el historial a otro rol'; END IF;
  PERFORM set_config('request.jwt.claim.sub',jugador_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',jugador_id,'aal','aal2')::text,true);
  BEGIN
    PERFORM public.admin_broadcast_history(1,anterior);
    RAISE EXCEPTION 'Un jugador consultó avisos administrativos';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'aal','aal1')::text,true);
  BEGIN
    PERFORM public.admin_broadcast_history(1,anterior);
    RAISE EXCEPTION 'Se aceptó un administrador sin segundo factor';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'aal','aal2')::text,true);
  IF (SELECT title FROM public.admin_broadcast_history(1)) IS DISTINCT FROM 'Reciente'
     OR (SELECT title FROM public.admin_broadcast_history(1,anterior)) IS DISTINCT FROM 'Anterior'
     OR EXISTS(SELECT 1 FROM public.admin_broadcast_history(50,jugador_id))
  THEN RAISE EXCEPTION 'El filtro debe preceder al límite y no sustituir avisos ausentes'; END IF;
END $$;
ROLLBACK;
