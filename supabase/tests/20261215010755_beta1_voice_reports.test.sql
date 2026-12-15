\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_voice' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de voz';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('82000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,5) n;
INSERT INTO public.profiles(id,username,role,is_banned)
  SELECT id,'voice_'||right(id::text,1),
    (CASE WHEN right(id::text,1)='4' THEN 'admin' ELSE 'player' END)::public.user_role,
    right(id::text,1)='3' FROM auth.users;
INSERT INTO public.user_sanctions(user_id,sanction_type,applied_by)
  VALUES ('82000000-0000-4000-8000-000000000005','full_suspension','82000000-0000-4000-8000-000000000004');

-- Un texto no puede hacerse pasar por nota, incluso si ya hay una nota con ese asunto.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"82000000-0000-4000-8000-000000000001"}';
DO $$ BEGIN
  IF public.create_support_issue('beta_bug',' [Voz beta · Inicio] Algo falló')->>'success' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'Un mensaje simuló una grabación'; END IF;
  IF public.create_support_issue('beta_bug','[Bug beta · Inicio] Texto')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'No se pudo enviar texto'; END IF;
END $$;
RESET ROLE;

DO $$ DECLARE api text; BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id='beta-voice' AND public IS FALSE
     AND file_size_limit=2880044 AND allowed_mime_types=ARRAY['audio/wav']) THEN
    RAISE EXCEPTION 'Bucket ausente, público o sin límites';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.beta_voice_reports'::regclass) THEN
    RAISE EXCEPTION 'Falta RLS en los metadatos';
  END IF;
  FOREACH api IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(api,'public.beta_voice_reports','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(api,'public.create_beta_voice_issue(uuid,uuid,text,text,text,integer)','EXECUTE')<>(api='service_role')
      OR has_function_privilege(api,'public.list_expired_beta_voice()','EXECUTE')<>(api='service_role')
      OR has_function_privilege(api,'public.get_beta_voice_path(uuid)','EXECUTE')<>(api='authenticated')
      OR has_function_privilege(api,'public.create_support_issue(text,text,text,text,timestamptz)','EXECUTE')<>(api='authenticated')
      OR has_function_privilege(api,'public.beta_create_text_issue_internal(text,text,text,text,timestamptz)','EXECUTE')
      THEN RAISE EXCEPTION 'Grants incorrectos para %',api; END IF;
  END LOOP;
END $$;

-- Objetos sintéticos. El segundo intento de la operación 1 usa otro archivo.
CREATE TEMP TABLE attempts AS
  SELECT n,u,op,u||'/'||op||'/'||gen_random_uuid()||'.wav' AS path
  FROM (
    SELECT n,('82000000-0000-4000-8000-00000000000'||CASE WHEN n BETWEEN 3 AND 5 THEN n ELSE 1 END)::uuid u,
           ('83000000-0000-4000-8000-0000000000'||lpad((CASE WHEN n=2 THEN 1 ELSE n END)::text,2,'0'))::uuid op
    FROM generate_series(1,11) n
  ) s;
GRANT SELECT ON attempts TO service_role,authenticated;
INSERT INTO storage.objects(bucket_id,name,metadata,created_at)
  SELECT 'beta-voice',path,jsonb_build_object('size',2880044,'mimetype',CASE WHEN n=6 THEN 'image/png' ELSE 'audio/wav' END),
    CASE WHEN n=7 THEN now()-interval '90 minutes' WHEN n=8 THEN now()-interval '3 hours' ELSE now() END
  FROM attempts WHERE n<>9;
SET LOCAL ROLE service_role;
DO $$ DECLARE
  sample record; result jsonb; original jsonb;
  msg text:='[Voz beta · Inicio] Algo falló';
  digest text:=repeat('b',64);
BEGIN
  FOR sample IN SELECT * FROM attempts WHERE n BETWEEN 3 AND 9 LOOP
    IF public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,digest,2880044)->>'code' IS DISTINCT FROM 'invalid'
      THEN RAISE EXCEPTION 'Aceptó cuenta bloqueada, admin, formato, antigüedad u objeto inválido %',sample.n; END IF;
  END LOOP;
  SELECT * INTO STRICT sample FROM attempts WHERE n=1;
  IF EXISTS (
    SELECT FROM (VALUES
      (msg,sample.path,digest,2880046),(msg,sample.path,digest,2880043),
      (msg,sample.path,digest,44),(msg,sample.path,digest,100),
      (msg,sample.path,'abc',2880044),(msg,sample.path,NULL,2880044),
      (msg,sample.path||'/otro',digest,2880044),('Texto',sample.path,digest,2880044),
      ('[Voz beta · Privado] Otro',sample.path,digest,2880044),(NULL,sample.path,digest,2880044)
    ) t(body,path,hash,bytes)
    WHERE public.create_beta_voice_issue(sample.u,sample.op,body,path,hash,bytes)->>'code' IS DISTINCT FROM 'invalid'
  ) OR public.create_beta_voice_issue(sample.u,gen_random_uuid(),msg,sample.path,digest,2880044)->>'code' IS DISTINCT FROM 'invalid'
    THEN RAISE EXCEPTION 'Se aceptó un reporte que no coincidía con su objeto'; END IF;
  original:=public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,digest,2880044);
  IF original->>'success' IS DISTINCT FROM 'true' OR original->>'path' IS DISTINCT FROM sample.path
     OR original->>'ticket_id' IS NULL THEN RAISE EXCEPTION 'No se creó la primera nota'; END IF;
  PERFORM set_config('test.voice_ticket',original->>'ticket_id',true);
  SELECT * INTO STRICT sample FROM attempts WHERE n=10;
  result:=public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,digest,2880044);
  IF result->>'success' IS DISTINCT FROM 'true' OR result->>'ticket_id' IS NOT DISTINCT FROM original->>'ticket_id'
    THEN RAISE EXCEPTION 'Dos notas distintas compartieron referencia'; END IF;
  SELECT * INTO STRICT sample FROM attempts WHERE n=2;
  IF public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,digest,2880044) IS DISTINCT FROM original
    OR public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,repeat('c',64),2880044)->>'code' IS DISTINCT FROM 'invalid'
    OR public.create_beta_voice_issue(sample.u,sample.op,msg||' editado',sample.path,digest,2880044)->>'code' IS DISTINCT FROM 'invalid'
    THEN RAISE EXCEPTION 'Conflicto o duplicación en reintento'; END IF;
  SELECT * INTO STRICT sample FROM attempts WHERE n=11;
  IF public.create_beta_voice_issue(sample.u,sample.op,msg,sample.path,digest,2880044)->>'code' IS DISTINCT FROM 'beta_limit'
    THEN RAISE EXCEPTION 'La nota de voz no respetó la cuota compartida'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.issue_tickets)<>3 OR (SELECT count(*) FROM public.issue_ticket_messages)<>3
     OR (SELECT count(*) FROM public.beta_voice_reports)<>2 THEN RAISE EXCEPTION 'Notas o mensajes sobrantes'; END IF;
END $$;

-- Incluso una política permisiva accidental en Storage debe quedar limitada.
CREATE POLICY test_allow ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY test_allow ON storage.buckets FOR ALL TO authenticated USING (true) WITH CHECK (true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE
  ticket uuid:=current_setting('test.voice_ticket')::uuid;
  owner_path text:=(SELECT path FROM attempts WHERE n=1);
  claims text;
BEGIN
  IF public.get_beta_voice_path(ticket) IS DISTINCT FROM owner_path
    THEN RAISE EXCEPTION 'El titular no pudo acceder a su nota'; END IF;
  IF public.close_issue_ticket(ticket)->>'success' IS DISTINCT FROM 'true'
    OR public.get_beta_voice_path(ticket) IS DISTINCT FROM owner_path
    THEN RAISE EXCEPTION 'Cerrar el reporte impidió consultar su nota'; END IF;
  IF public.get_beta_voice_path((SELECT id FROM public.issue_tickets WHERE description LIKE '[Bug%')) IS NOT NULL
    THEN RAISE EXCEPTION 'Un reporte de texto recibió audio'; END IF;
  IF public.create_support_issue('beta_bug','Otro')->>'code' IS DISTINCT FROM 'beta_limit'
    THEN RAISE EXCEPTION 'La cuota de texto no incluyó las notas'; END IF;
  FOREACH claims IN ARRAY ARRAY[
    '{"sub":"82000000-0000-4000-8000-000000000002","aal":"aal2"}',
    '{"sub":"82000000-0000-4000-8000-000000000004","aal":"aal1"}',
    '{"sub":"82000000-0000-4000-8000-000000000004"}',
    '{}'
  ] LOOP
    PERFORM set_config('request.jwt.claims',claims,true);
    BEGIN
      PERFORM public.get_beta_voice_path(ticket);
      RAISE EXCEPTION 'La RPC no denegó explícitamente una consulta ajena o sin AAL2';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
  PERFORM set_config('request.jwt.claims','{"sub":"82000000-0000-4000-8000-000000000004","aal":"aal2"}',true);
  IF public.get_beta_voice_path(ticket) IS DISTINCT FROM owner_path THEN RAISE EXCEPTION 'Falló admin AAL2'; END IF;
  BEGIN
    PERFORM * FROM public.beta_voice_reports;
    RAISE EXCEPTION 'Metadatos accesibles por SELECT';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF EXISTS (SELECT FROM storage.objects WHERE bucket_id='beta-voice')
     OR EXISTS (SELECT FROM storage.buckets WHERE id='beta-voice')
    THEN RAISE EXCEPTION 'Descarga directa de notas'; END IF;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES('beta-voice','ajeno.wav');
    RAISE EXCEPTION 'Subida directa de notas';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.beta_voice_reports SET created_at=now()-interval '30 days' WHERE ticket_id=current_setting('test.voice_ticket')::uuid;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF public.get_beta_voice_path(current_setting('test.voice_ticket')::uuid) IS NOT NULL
    THEN RAISE EXCEPTION 'Audio accesible tras caducar'; END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT array_agg(path ORDER BY path) FROM public.list_expired_beta_voice()) IS DISTINCT FROM
     (SELECT array_agg(path ORDER BY path) FROM attempts WHERE n IN (1,8))
    THEN RAISE EXCEPTION 'Limpieza no distingue caducados, huérfanos y objetos recientes'; END IF;
END $$;
RESET ROLE;
-- Una supresión administrativa tras retirar los mensajes libera el metadato.
-- La eliminación del archivo sigue a cargo del proceso de Storage.
DELETE FROM public.issue_ticket_messages WHERE ticket_id IN (
  SELECT ticket_id FROM public.beta_voice_reports WHERE storage_path=(SELECT path FROM attempts WHERE n=10)
);
DELETE FROM public.issue_tickets WHERE id IN (
  SELECT ticket_id FROM public.beta_voice_reports WHERE storage_path=(SELECT path FROM attempts WHERE n=10)
);
UPDATE storage.objects SET created_at=now()-interval '3 hours' WHERE name=(SELECT path FROM attempts WHERE n=10);
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.list_expired_beta_voice() WHERE path=(SELECT path FROM attempts WHERE n=10))
    THEN RAISE EXCEPTION 'La eliminación del caso dejó una referencia activa'; END IF;
END $$;
ROLLBACK;
