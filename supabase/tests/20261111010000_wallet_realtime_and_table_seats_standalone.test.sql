-- Ejecutar únicamente en PostgreSQL desechable con public vacío.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE anon;
CREATE SCHEMA auth;
CREATE TABLE auth.test_identity (uid uuid, aal text);
INSERT INTO auth.test_identity VALUES ('00000000-0000-0000-0000-0000000000a1', 'aal2');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT uid FROM auth.test_identity $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('aal', aal) FROM auth.test_identity $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text DEFAULT 'player');
CREATE TABLE public.wallets (user_id uuid PRIMARY KEY, balance_cents bigint);
CREATE TABLE public.deposit_requests (id uuid PRIMARY KEY, user_id uuid, amount_cents bigint, status text,
  reviewed_by uuid, reviewed_at timestamptz, updated_at timestamptz);
CREATE TABLE public.withdrawal_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, amount_cents bigint,
  bank_info text, status text DEFAULT 'pending', reviewed_by uuid, reviewed_at timestamptz, updated_at timestamptz);
CREATE TABLE public.test_ledger_calls (user_id uuid, type text, direction text);
CREATE FUNCTION public.process_ledger_entry(p_user_id uuid, p_amount_cents int, p_type text, p_direction text,
  p_description text, p_reference_id text, p_approved_by uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO public.test_ledger_calls VALUES (p_user_id, p_type, p_direction);
  RETURN jsonb_build_object('success', true, 'ledger_id', '00000000-0000-0000-0000-0000000000ff');
END $$;
INSERT INTO public.profiles VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-000000000001', 'player'),
  ('00000000-0000-0000-0000-000000000002', 'player');

\ir ../migrations/20261111010000_wallet_realtime_and_table_seats.sql

DO $$
DECLARE result jsonb;
BEGIN
  -- Jugador 1 sentado, jugador 2 con asiento vencido (sin heartbeat > 2 min).
  INSERT INTO public.table_seats (user_id, room_id) VALUES ('00000000-0000-0000-0000-000000000001', 'sala-1');
  INSERT INTO public.table_seats (user_id, room_id, last_seen_at)
    VALUES ('00000000-0000-0000-0000-000000000002', 'sala-2', NOW() - INTERVAL '3 minutes');

  IF NOT public.is_user_seated('00000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'El asiento con heartbeat reciente debe contar como activo';
  END IF;
  IF public.is_user_seated('00000000-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'Un asiento sin heartbeat en 2 minutos debe quedar libre';
  END IF;

  BEGIN
    INSERT INTO public.withdrawal_requests (user_id, amount_cents) VALUES ('00000000-0000-0000-0000-000000000001', 100000);
    RAISE EXCEPTION 'Debió bloquear la solicitud de retiro con asiento activo';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'No puedes retirar mientras estás en una mesa%' THEN RAISE; END IF;
  END;

  INSERT INTO public.withdrawal_requests (id, user_id, amount_cents)
    VALUES ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-000000000002', 100000);

  -- Retiro creado antes de sentarse: la aprobación también debe bloquearse.
  UPDATE public.table_seats SET last_seen_at = NOW() WHERE user_id = '00000000-0000-0000-0000-000000000002';
  result := public.process_admin_transaction('00000000-0000-0000-0000-0000000000b2', 'completed');
  IF result->>'error' IS DISTINCT FROM 'El jugador está en una mesa. Aprueba el retiro cuando salga.' THEN
    RAISE EXCEPTION 'La aprobación del retiro debe bloquearse, resultado: %', result;
  END IF;
  IF EXISTS (SELECT FROM public.test_ledger_calls) THEN
    RAISE EXCEPTION 'No se debe escribir en el ledger si el retiro está bloqueado';
  END IF;

  -- Rechazar un retiro sí está permitido aunque el jugador siga sentado.
  result := public.process_admin_transaction('00000000-0000-0000-0000-0000000000b2', 'failed');
  IF result->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Rechazar el retiro no debe bloquearse, resultado: %', result;
  END IF;

  -- Las recargas se aprueban aunque el jugador esté sentado y devuelven el ledger_id.
  INSERT INTO public.deposit_requests (id, user_id, amount_cents, status)
    VALUES ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000001', 5000000, 'pending');
  result := public.process_admin_transaction('00000000-0000-0000-0000-0000000000d1', 'completed');
  IF result->>'success' IS DISTINCT FROM 'true'
     OR result->>'type' IS DISTINCT FROM 'deposit'
     OR result->>'user_id' IS DISTINCT FROM '00000000-0000-0000-0000-000000000001'
     OR result->>'ledger_id' IS DISTINCT FROM '00000000-0000-0000-0000-0000000000ff' THEN
    RAISE EXCEPTION 'La recarga debe aprobarse con user_id y ledger_id, resultado: %', result;
  END IF;

  IF has_table_privilege('authenticated', 'public.table_seats', 'SELECT')
     OR has_table_privilege('anon', 'public.table_seats', 'SELECT') THEN
    RAISE EXCEPTION 'table_seats debe ser solo del game server';
  END IF;
  IF has_function_privilege('authenticated', 'public.is_user_seated(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_user_seated no debe exponerse a clientes';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.table_seats', 'INSERT') THEN
    RAISE EXCEPTION 'El game server debe poder escribir asientos';
  END IF;
END $$;

-- Un jugador autenticado sentado no puede crear un retiro aunque la RLS lo permitiera.
GRANT INSERT ON public.withdrawal_requests TO authenticated;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  INSERT INTO public.withdrawal_requests (user_id, amount_cents) VALUES ('00000000-0000-0000-0000-000000000001', 100000);
  RAISE EXCEPTION 'El trigger debe aplicar también al rol authenticated';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE 'No puedes retirar mientras estás en una mesa%' THEN RAISE; END IF;
END $$;
RESET ROLE;
ROLLBACK;
