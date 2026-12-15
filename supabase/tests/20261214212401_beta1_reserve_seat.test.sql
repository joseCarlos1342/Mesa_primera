\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'beta_seat' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local de asientos demo';
  END IF;
  IF has_table_privilege('service_role','public.table_seats','INSERT,UPDATE')
    OR has_function_privilege('authenticated','public.cancel_admin_investigation_compensation(uuid,text)','EXECUTE')
    OR has_function_privilege('service_role','public.cancel_admin_investigation_compensation(uuid,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Escrituras heredadas sin cerrar'; END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  VALUES ('75000000-0000-4000-8000-000000000001','573001234561',now(),'prueba');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"75000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
DO $$ BEGIN
  BEGIN
    PERFORM public.reserve_beta_seat(auth.uid(),'sala','local',5000000,gen_random_uuid());
    RAISE EXCEPTION 'Un usuario pudo reservar por SQL';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.renew_beta_seats('sala',ARRAY[auth.uid()]);
    RAISE EXCEPTION 'Un usuario pudo renovar por SQL';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  u uuid := '75000000-0000-4000-8000-000000000001';
  lease uuid := gen_random_uuid();
  r jsonb;
BEGIN
  IF public.reserve_beta_seat(u,'sala','beta1-demo',5000000,lease) IS NOT NULL
     OR public.reserve_beta_seat(u,'sala','local',1600000001,lease) IS NOT NULL
     OR public.is_user_seated(u) THEN RAISE EXCEPTION 'Destino o mínimo incorrecto'; END IF;
  r := public.reserve_beta_seat(u,'sala','local',5000000,lease);
  IF (r->>'balance_cents')::bigint IS DISTINCT FROM 1600000000
     OR (r->>'cursor')::bigint IS DISTINCT FROM (SELECT sequence FROM public.ledger WHERE user_id=u)
     OR r IS DISTINCT FROM public.reserve_beta_seat(u,'sala','local',5000000,lease)
     OR public.reserve_beta_seat(u,'otra','local',5000000,lease) IS NOT NULL
     OR public.reserve_beta_seat(u,'sala','local',5000000,gen_random_uuid()) IS NOT NULL
     OR public.renew_beta_seats('otra',ARRAY[u]) IS NOT FALSE
     OR public.renew_beta_seats('sala',ARRAY[u]) IS NOT TRUE
  THEN RAISE EXCEPTION 'Reserva, renovación o reintento incompatible'; END IF;
END $$;
RESET ROLE;
UPDATE public.table_seats SET last_seen_at=now()-interval '3 minutes';
SET LOCAL ROLE service_role;
DO $$
DECLARE u uuid := '75000000-0000-4000-8000-000000000001';
BEGIN
  IF public.renew_beta_seats('sala',ARRAY[u]) IS NOT FALSE
     OR public.reserve_beta_seat(u,'otra','local',5000000,gen_random_uuid()) IS NULL
     OR public.renew_beta_seats('sala',ARRAY[u]) IS NOT FALSE
  THEN RAISE EXCEPTION 'Una sala antigua pudo recuperar una reserva caducada'; END IF;
END $$;
RESET ROLE;
DELETE FROM public.table_seats;
UPDATE public.beta_campaign SET enabled=false;
DO $$ BEGIN
  IF public.reserve_beta_seat('75000000-0000-4000-8000-000000000001','sala','local',5000000,gen_random_uuid()) IS NOT NULL
  THEN RAISE EXCEPTION 'Reserva con campaña pausada'; END IF;
END $$;
ROLLBACK;
