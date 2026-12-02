-- Ejecutar en PostgreSQL desechable después de aplicar las migraciones.
-- Crea su propio admin y deshace todo con ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS last_sign_in_at timestamptz;
INSERT INTO auth.users(id, last_sign_in_at) VALUES
  ('00000000-0000-0000-0000-00000000a001', now()),
  ('00000000-0000-0000-0000-00000000a002', now() - interval '2 days');
INSERT INTO public.profiles(id, username, role) VALUES
  ('00000000-0000-0000-0000-00000000a001', 'ensayo-admin', 'admin'),
  ('00000000-0000-0000-0000-00000000a002', 'ensayo-jugador', 'player')
  ON CONFLICT (id) DO UPDATE SET role = excluded.role;

DO $$ BEGIN
  IF has_function_privilege('anon', 'public.get_active_users_count()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_table_financials()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_table_financials()', 'EXECUTE')
     OR to_regclass('public.v_table_financials') IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos o vista inesperados';
  END IF;
END $$;

SET LOCAL ROLE authenticated;
-- Admin con AAL1: denegado.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","aal":"aal1"}', true);
DO $$ BEGIN
  BEGIN PERFORM public.get_active_users_count(); RAISE EXCEPTION 'AAL1 obtuvo usuarios activos';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM * FROM public.get_table_financials(); RAISE EXCEPTION 'AAL1 obtuvo finanzas';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Jugador con AAL2: denegado.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a002","aal":"aal2"}', true);
DO $$ BEGIN
  BEGIN PERFORM public.get_active_users_count(); RAISE EXCEPTION 'Jugador obtuvo usuarios activos';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
-- Admin con AAL2: permitido; solo cuenta accesos de las últimas 24 h.
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","aal":"aal2"}', true);
DO $$ DECLARE before_count integer; BEGIN
  before_count := public.get_active_users_count();
  IF before_count < 1 THEN RAISE EXCEPTION 'Conteo incorrecto: %', before_count; END IF;
  PERFORM * FROM public.get_table_financials();
END $$;
ROLLBACK;
\echo OK restore_admin_aggregate_rpcs
