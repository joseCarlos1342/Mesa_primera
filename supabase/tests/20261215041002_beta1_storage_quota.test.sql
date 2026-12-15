\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_storage_quota' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon de cuota de archivos'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO storage.buckets(id,name) VALUES ('support-attachments','support-attachments') ON CONFLICT DO NOTHING;
INSERT INTO auth.users(id) VALUES ('43000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username,role) VALUES ('43000000-0000-4000-8000-000000000001','CupoPrueba','player');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"43000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$
DECLARE t uuid:=gen_random_uuid(); path text:=auth.uid()||'/'||t||'/';
BEGIN
  PERFORM public.create_support_ticket(t,'Adjuntos de prueba');
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,owner_id)
      VALUES ('support-attachments',path||'0.png',gen_random_uuid()::text);
    RAISE EXCEPTION 'Subida atribuida a otro usuario';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  FOR i IN 1..10 LOOP
    INSERT INTO storage.objects(bucket_id,name,owner_id)
      VALUES ('support-attachments',path||i||'.png',auth.uid()::text);
  END LOOP;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,owner_id)
      VALUES ('support-attachments',path||'11.png',auth.uid()::text);
    RAISE EXCEPTION 'Undécima carga directa sin registro aceptada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE storage.objects SET created_at=now()-interval '11 minutes';
SET ROLE authenticated;
DO $$ DECLARE path text;
BEGIN
  SELECT auth.uid()||'/'||id||'/' INTO STRICT path FROM public.support_tickets;
  INSERT INTO storage.objects(bucket_id,name,owner_id)
    VALUES ('support-attachments',path||'11.png',auth.uid()::text);
END $$;
