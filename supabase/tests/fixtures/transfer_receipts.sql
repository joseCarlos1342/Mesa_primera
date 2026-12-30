DO $$ BEGIN
  IF current_database() NOT IN ('transfer_privacy','transfer_proofs','transfer_write','transfer_write_races') OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon aislado de recibos';
  END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
DO $$ DECLARE
  u uuid;
BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
      VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
  ELSE
    UPDATE public.feature_flags SET allowed_user_ids=ARRAY['93000001-0000-4000-8000-000000000001'::uuid,
      '93000003-0000-4000-8000-000000000001'::uuid]
      WHERE key='transfers_enabled';
  END IF;
  FOR i IN 1..4 LOOP
    u:=('9300000'||i||'-0000-4000-8000-000000000001')::uuid;
    IF to_regclass('public.beta_campaign') IS NOT NULL THEN
      INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
        VALUES (u,'57300123456'||i,now(),'prueba');
      PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
      PERFORM public.sync_my_auth_profile(true);
    ELSE
      INSERT INTO auth.users(id,email) VALUES (u,'recibo'||i||'@test.invalid');
      PERFORM public.process_ledger_entry(u,1000000,'deposit','credit',NULL,NULL,NULL,'recibo-inicial-'||i);
    END IF;
  END LOOP;
  -- La tercera cuenta envía a la segunda en los casos de fallo y carrera.
  UPDATE public.profiles SET username='Recibo'||substr(id::text,8,1) WHERE id::text LIKE '9300000%';
  UPDATE public.profiles SET role='admin' WHERE id='93000004-0000-4000-8000-000000000001';
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"93000001-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ DECLARE
  op uuid:='93000000-0000-4000-8000-000000000011';
  recipient uuid:='93000002-0000-4000-8000-000000000001';
  receipt jsonb;
  first_balance bigint;
BEGIN
  FOR attempt IN 1..2 LOOP
    IF to_regclass('public.beta_campaign') IS NOT NULL THEN
      receipt:=public.transfer_beta_wallet(op,recipient,100000);
    ELSE
      receipt:=public.transfer_from_wallet(op,recipient,100000);
    END IF;
    IF receipt->>'success' IS DISTINCT FROM 'true'
      OR (receipt->>'idempotent')::boolean IS DISTINCT FROM (attempt=2)
      OR receipt->>'sender_balance_after' IS NULL OR receipt ? 'recipient_balance_after'
      OR (attempt=2 AND (receipt->>'sender_balance_after')::bigint IS DISTINCT FROM first_balance)
    THEN RAISE EXCEPTION 'El recibo debe conservar solo el saldo propio'; END IF;
    first_balance:=(receipt->>'sender_balance_after')::bigint;
  END LOOP;
END $$;
RESET ROLE;
