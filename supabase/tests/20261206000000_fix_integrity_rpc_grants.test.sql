-- Ejecutar en PostgreSQL desechable después de aplicar las migraciones.
-- Verifica grants y control de acceso de get_total_users_balance() y get_ledger_net_balance().
\set ON_ERROR_STOP on
BEGIN;

INSERT INTO auth.users(id) VALUES
  ('00000000-0000-0000-0000-00000000b001'),
  ('00000000-0000-0000-0000-00000000b002')
  ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles(id, username, role) VALUES
  ('00000000-0000-0000-0000-00000000b001', 'ensayo-int-admin', 'admin'),
  ('00000000-0000-0000-0000-00000000b002', 'ensayo-int-player', 'player')
  ON CONFLICT (id) DO UPDATE SET role = excluded.role;

-- 1. Verificar grants explícitos: anon denegado; authenticated y service_role permitidos.
DO $$ BEGIN
  IF has_function_privilege('anon', 'public.get_total_users_balance()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_ledger_net_balance()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon no debe tener EXECUTE sobre RPCs de integridad';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.get_total_users_balance()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.get_ledger_net_balance()', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role debe tener EXECUTE sobre ambas RPCs de integridad';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_total_users_balance()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_ledger_net_balance()', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated debe tener EXECUTE para llamadas de admin';
  END IF;
END $$;

-- 2. Jugador normal (authenticated): denegado con 42501 en ambas RPCs.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000b002","role":"authenticated"}', true);
DO $$ BEGIN
  BEGIN
    PERFORM public.get_total_users_balance();
    RAISE EXCEPTION 'Jugador normal pudo leer get_total_users_balance';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.get_ledger_net_balance();
    RAISE EXCEPTION 'Jugador normal pudo leer get_ledger_net_balance';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- 3. Admin autenticado: permitido en ambas RPCs y refleja movimientos reales.
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
DO $$
DECLARE v_res jsonb;
BEGIN
  v_res := public.process_ledger_entry('00000000-0000-0000-0000-00000000b002'::uuid, 300000, 'deposit', 'credit');
  IF v_res->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Depósito inicial falló: %', v_res;
  END IF;
END $$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000b001","role":"authenticated"}', true);
DO $$
DECLARE
  v_users bigint;
  v_ledger bigint;
BEGIN
  v_users := public.get_total_users_balance();
  v_ledger := public.get_ledger_net_balance();
  IF v_users < 300000 OR v_ledger < 300000 THEN
    RAISE EXCEPTION 'Admin obtuvo totales inesperados: users=%, ledger=%', v_users, v_ledger;
  END IF;
END $$;

-- 4. service_role (cron integrityCheck en game-server): permitido y consistente.
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $$
DECLARE
  v_users bigint;
  v_ledger bigint;
BEGIN
  v_users := public.get_total_users_balance();
  v_ledger := public.get_ledger_net_balance();
  IF v_users < 300000 OR v_ledger < 300000 THEN
    RAISE EXCEPTION 'service_role obtuvo totales inesperados: users=%, ledger=%', v_users, v_ledger;
  END IF;
END $$;

ROLLBACK;
\echo OK fix_integrity_rpc_grants
