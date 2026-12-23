BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL ROLE postgres;
GRANT USAGE ON SCHEMA extensions TO PUBLIC;
SET LOCAL search_path = public, extensions;

SELECT plan(13);

SELECT ok(
  to_regclass('public.support_attachments') IS NOT NULL,
  'La tabla de metadatos de adjuntos existe'
);

SELECT ok(
  COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.support_attachments')), false),
  'Los metadatos de adjuntos tienen RLS habilitado'
);

SELECT is((SELECT public FROM storage.buckets WHERE id='support-attachments'),false,'El bucket es privado');
INSERT INTO auth.users(id) SELECT ('60000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role) VALUES
 ('60000000-0000-4000-8000-000000000001','supportOwner','player'),
 ('60000000-0000-4000-8000-000000000002','supportOther','player'),
 ('60000000-0000-4000-8000-000000000003','supportAdmin','admin');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000001","aal":"aal1"}';
SELECT public.create_support_ticket(auth.uid(),'Ayuda');
SELECT throws_ok($$
  INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
    ('support-attachments','60000000-0000-4000-8000-000000000002/'||auth.uid()||'/1.png',auth.uid())
$$,'42501',NULL,'RLS bloquea el prefijo ajeno');
INSERT INTO storage.objects(bucket_id,name,owner_id,metadata)
VALUES ('support-attachments',auth.uid()||'/'||auth.uid()||'/1.png',auth.uid(),'{"size":9,"mimetype":"image/png"}');
SELECT is((SELECT count(*) FROM storage.objects),0::bigint,'Un objeto sin registrar no permite lectura');
SELECT public.register_support_attachment(auth.uid(),auth.uid()||'/'||auth.uid()||'/1.png','uno.png');
SELECT is((SELECT count(*) FROM storage.objects),1::bigint,'El propietario ve el objeto registrado');
SELECT is((SELECT count(*) FROM public.support_attachments),1::bigint,'El propietario ve el adjunto');
SELECT ok(NOT has_any_column_privilege('authenticated','public.support_attachments','INSERT,UPDATE')
  AND NOT has_table_privilege('authenticated','public.support_attachments','DELETE,TRUNCATE'),
  'Los metadatos solo se gestionan por RPC');
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000002","aal":"aal1"}';
SELECT is((SELECT count(*) FROM storage.objects),0::bigint,'Otro jugador no puede firmar el mismo objeto');
SELECT is((SELECT count(*) FROM public.support_attachments),0::bigint,'Otro jugador no ve los metadatos');
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000003","aal":"aal1"}';
SELECT is((SELECT count(*) FROM storage.objects),0::bigint,'Admin sin MFA no ve los archivos');
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000003","aal":"aal2"}';
SELECT is((SELECT count(*) FROM storage.objects),1::bigint,'Admin con MFA ve el adjunto de soporte');
SELECT is((SELECT count(*) FROM public.support_attachments),1::bigint,'Admin con MFA ve sus metadatos');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
