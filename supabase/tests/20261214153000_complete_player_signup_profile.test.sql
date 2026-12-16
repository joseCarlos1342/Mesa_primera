\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'signup_profile_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS raw_user_meta_data jsonb;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;

-- 1. Trigger de alta: persiste username, full_name y avatar_url y fuerza role='player'
--    incluso si el cliente intenta inyectar role='admin' en metadata.
CREATE TRIGGER on_auth_user_created_test
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

INSERT INTO auth.users(id, phone, phone_confirmed_at, encrypted_password, raw_user_meta_data)
VALUES (
  '90000000-0000-4000-8000-000000000001',
  '573001234567',
  now(),
  'hashed-pin',
  '{"username":"JugadorUno","full_name":"Jose Carlos","avatar_url":"as-copas","role":"admin"}'::jsonb
);

DO $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO STRICT p FROM public.profiles WHERE id = '90000000-0000-4000-8000-000000000001';
  IF p.username IS DISTINCT FROM 'JugadorUno'
     OR p.full_name IS DISTINCT FROM 'Jose Carlos'
     OR p.avatar_url IS DISTINCT FROM 'as-copas'
     OR p.role IS DISTINCT FROM 'player' THEN
    RAISE EXCEPTION 'Alta incompleta o rol manipulado: %', to_jsonb(p);
  END IF;
  IF NOT EXISTS (SELECT FROM public.wallets WHERE user_id = p.id)
     OR NOT EXISTS (SELECT FROM public.player_stats WHERE user_id = p.id) THEN
    RAISE EXCEPTION 'Falta wallet o player_stats tras el alta';
  END IF;
END $$;

-- 2. Cuenta heredada con perfil parcial (creada antes de la migración):
--    sync_my_auth_profile completa teléfono, full_name y avatar_url por defecto.
INSERT INTO auth.users(id, phone, phone_confirmed_at, encrypted_password, raw_user_meta_data)
VALUES (
  '90000000-0000-4000-8000-000000000002',
  '573009876543',
  now(),
  'hashed-pin',
  '{"username":"JugadorDos","full_name":"Maria Lopez"}'::jsonb
);
UPDATE public.profiles SET full_name = NULL, avatar_url = NULL WHERE id = '90000000-0000-4000-8000-000000000002';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"90000000-0000-4000-8000-000000000002","aal":"aal1"}';
SELECT public.sync_my_auth_profile(false);

DO $$
DECLARE p public.profiles;
BEGIN
  SELECT * INTO STRICT p FROM public.profiles WHERE id = auth.uid();
  IF p.phone IS DISTINCT FROM '+573009876543'
     OR p.full_name IS DISTINCT FROM 'Maria Lopez'
     OR p.avatar_url IS DISTINCT FROM 'as-oros'
     OR p.has_pin IS NOT FALSE THEN
    RAISE EXCEPTION 'sync_my_auth_profile no completó los campos requeridos: %', to_jsonb(p);
  END IF;
END $$;

SELECT public.sync_my_auth_profile(true);
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = auth.uid() AND has_pin = true) THEN
    RAISE EXCEPTION 'sync_my_auth_profile(true) no marcó has_pin';
  END IF;
END $$;

ROLLBACK;
