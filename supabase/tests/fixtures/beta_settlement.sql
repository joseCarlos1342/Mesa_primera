DO $$ BEGIN
  IF current_database() NOT IN ('beta_settlement_review','beta_settlement_review_races')
     OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en los clones locales de liquidación';
  END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('9100000'||n||'-0000-4000-8000-000000000001')::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,2) n;
SET ROLE authenticated;
DO $$ BEGIN
  FOR n IN 1..2 LOOP
    PERFORM set_config('request.jwt.claims',json_build_object(
      'sub','9100000'||n||'-0000-4000-8000-000000000001','role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('91000000-0000-4000-8000-000000000001','Prueba','primera','custom',5000000,500000);
INSERT INTO public.games(id,table_id,status)
  VALUES ('91000000-0000-4000-8000-000000000011','91000000-0000-4000-8000-000000000001','in_progress');
SET request.jwt.claims='{"role":"service_role"}';
