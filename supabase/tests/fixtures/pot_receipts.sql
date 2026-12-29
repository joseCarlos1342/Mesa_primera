-- Las dos ediciones usan el mismo contrato de premios. Solo cambia el abono inicial.
DO $$ BEGIN
  IF current_database() NOT IN ('pot_receipts_test','pot_receipts_races')
    OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Se requiere un clon aislado para comprobar los premios';
  END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
DO $$ DECLARE
  u uuid;
BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
      VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
  END IF;
  FOR i IN 1..2 LOOP
    u:=('9200000'||i||'-0000-4000-8000-000000000001')::uuid;
    IF to_regclass('public.beta_campaign') IS NOT NULL THEN
      INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
        VALUES (u,'57300123456'||i,now(),'prueba');
      PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
      PERFORM public.sync_my_auth_profile(true);
    ELSE
      INSERT INTO auth.users(id,email) VALUES (u,'premio'||i||'@test.invalid');
      PERFORM public.process_ledger_entry(u,1000000,'deposit','credit',NULL,NULL,NULL,'premio-inicial-'||i);
    END IF;
    IF NOT EXISTS (SELECT FROM public.wallets WHERE user_id=u AND balance_cents>=1000000) THEN
      RAISE EXCEPTION 'Falta el saldo inicial';
    END IF;
  END LOOP;
END $$;
INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('92000000-0000-4000-8000-000000000001','Premios','primera','custom',5000000,500000);
INSERT INTO public.games(id,table_id,status)
  VALUES ('92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000001','in_progress');
SET request.jwt.claims='{"role":"service_role"}';
