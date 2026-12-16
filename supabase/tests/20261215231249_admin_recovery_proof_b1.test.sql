\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('70000000-0000-4000-8100-000000000001'),('70000000-0000-4000-8100-000000000002');
INSERT INTO public.profiles(id,username,role) VALUES
 ('70000000-0000-4000-8100-000000000001','adminqa','admin'),
 ('70000000-0000-4000-8100-000000000002','playerqa','player')
 ON CONFLICT (id) DO UPDATE SET role=excluded.role;

SET LOCAL ROLE service_role;
DO $$
BEGIN
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified('70000000-0000-4000-8100-000000000001',gen_random_uuid(),
     ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n));
   RAISE EXCEPTION 'Se aceptó una rotación sin verificación del administrador';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_table_privilege('service_role','public.admin_mfa_recovery_codes','INSERT,DELETE,UPDATE,TRUNCATE')
 OR has_column_privilege('service_role','public.admin_mfa_recovery_codes','code_hash','SELECT')
 OR has_table_privilege('service_role','public.admin_recovery_proofs','SELECT,INSERT,DELETE,UPDATE')
 OR has_function_privilege('service_role','public.admin_approve_recovery_batch(uuid,text[])','EXECUTE')
 OR has_function_privilege('anon','public.admin_approve_recovery_batch(uuid,text[])','EXECUTE')
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.admin_recovery_proofs'::regclass)
 THEN RAISE EXCEPTION 'Acceso directo a material de recuperación'; END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE
 a uuid:='70000000-0000-4000-8100-000000000001';
 p uuid:='70000000-0000-4000-8100-000000000002';
 b uuid:='70000000-0000-4000-8100-000000000003';
 h text[]:=ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n);
 ts bigint:=floor(extract(epoch FROM clock_timestamp()));
 claims jsonb;
BEGIN
 FOR claims IN SELECT * FROM (VALUES
   (jsonb_build_object('sub',p,'aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',ts)))),
   (jsonb_build_object('sub',a,'aal','aal1','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',ts)))),
   (jsonb_build_object('sub',a,'aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','password','timestamp',ts)))),
   (jsonb_build_object('sub',a,'aal','aal2','amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',ts-300))))
 ) AS denied(c) LOOP
   PERFORM set_config('request.jwt.claims',claims::text,true);
   BEGIN
     PERFORM public.admin_approve_recovery_batch(b,h);
     RAISE EXCEPTION 'Se generó una autorización sin TOTP reciente del administrador';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2','amr',
   jsonb_build_array(jsonb_build_object('method','totp','timestamp',ts)))::text,true);
 PERFORM public.admin_approve_recovery_batch(b,h);
 BEGIN
   PERFORM public.admin_approve_recovery_batch(gen_random_uuid(),h);
   RAISE EXCEPTION 'Se reutilizó una verificación TOTP';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
 a uuid:='70000000-0000-4000-8100-000000000001';
 b uuid:='70000000-0000-4000-8100-000000000003';
 h text[]:=ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n);
BEGIN
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified(a,b,array_replace(h,h[1],repeat('a',64)));
   RAISE EXCEPTION 'Se modificó el contenido del lote';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified(a,gen_random_uuid(),h);
   RAISE EXCEPTION 'Se cambió el identificador del lote';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.admin_rotate_recovery_codes_verified(a,b,h);
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified(a,b,h);
   RAISE EXCEPTION 'Se reutilizó un lote consumido';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- Simular el vencimiento entre la aprobación y la escritura del servidor.
UPDATE public.admin_recovery_proofs SET verified_at=clock_timestamp()-interval '3 minutes',
 consumed_at=NULL WHERE admin_id='70000000-0000-4000-8100-000000000001';
SET LOCAL ROLE service_role;
DO $$ BEGIN
 BEGIN
   PERFORM public.admin_rotate_recovery_codes_verified('70000000-0000-4000-8100-000000000001',
     '70000000-0000-4000-8100-000000000003',ARRAY(SELECT repeat(n::text,64) FROM generate_series(1,8) n));
   RAISE EXCEPTION 'Se consumió una autorización caducada';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
