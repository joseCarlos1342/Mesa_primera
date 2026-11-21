-- Ejecutar únicamente en PostgreSQL desechable y vacío. apply_fix=false: rojo; true: verde.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT auth.uid() = '00000000-0000-0000-0000-000000000001'::uuid $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY);
CREATE TABLE public.games (id uuid PRIMARY KEY, status text);
CREATE TABLE public.game_recovery_incidents (id uuid PRIMARY KEY, game_id uuid, status text);
CREATE TABLE public.game_recovery_refunds (id uuid, incident_id uuid, user_id uuid, amount_cents integer, status text, ledger_id uuid, completed_at timestamptz, created_at timestamptz, operation_id uuid, metadata jsonb);
CREATE TABLE public.server_alerts (id uuid);
\ir ../migrations/20260718033000_admin_recovery_operations.sql
-- Simula un grant adicional existente: CREATE OR REPLACE no debe eliminarlo.
GRANT EXECUTE ON FUNCTION public.list_admin_recovery_refunds(uuid) TO service_role;
CREATE TEMP TABLE previous_function_security AS
SELECT proowner, proacl FROM pg_proc WHERE oid = 'public.list_admin_recovery_refunds(uuid)'::regprocedure;
\if :apply_fix
\ir ../migrations/20261108060000_admin_recovery_refunds_aal2.sql
\endif
INSERT INTO public.games VALUES
 ('00000000-0000-0000-0000-000000000011','finished'),
 ('00000000-0000-0000-0000-000000000012','in_progress'),
 ('00000000-0000-0000-0000-000000000013','finished'),
 ('00000000-0000-0000-0000-000000000014','waiting');
INSERT INTO public.game_recovery_incidents (id, game_id, status) VALUES
 ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000011','manual_review'),
 ('00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000012','manual_review'),
 ('00000000-0000-0000-0000-000000000023','00000000-0000-0000-0000-000000000013','recovery_pending'),
 ('00000000-0000-0000-0000-000000000024','00000000-0000-0000-0000-000000000014','closed');
INSERT INTO public.game_recovery_refunds
SELECT ('00000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid, id,
 '00000000-0000-0000-0000-000000000002', 1000, 'completed',
 '00000000-0000-0000-0000-000000000003', '2026-01-01 UTC', '2026-01-01 UTC',
 '00000000-0000-0000-0000-000000000004', '{"secret":"privado"}'
FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM public.game_recovery_incidents) i;
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000001',true), set_config('request.jwt.claims','{"aal":"aal1"}',true);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 IF (SELECT count(*) FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011')) <> 0 THEN
   RAISE EXCEPTION 'Admin AAL1 obtuvo historial financiero';
 END IF;
END $$;
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',true);
DO $$ DECLARE result jsonb; BEGIN
 SELECT to_jsonb(r) INTO result FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011') AS r;
 IF result IS NULL OR result->>'amount_cents' <> '1000'
   OR result->>'user_id' <> '00000000-0000-0000-0000-000000000002'
   OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(result) k) IS DISTINCT FROM
      ARRAY['amount_cents','completed_at','ledger_id','refund_id','status','user_id']::text[] THEN
   RAISE EXCEPTION 'Resultado terminal incorrecto o con campos privados: %', result;
 END IF;
 IF EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000012'))
   OR EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000013'))
   OR EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000014')) THEN
   RAISE EXCEPTION 'Se expuso una partida activa o incidente no terminal';
 END IF;
END $$;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
 IF EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011')) THEN RAISE EXCEPTION 'JWT sin AAL expuso historial'; END IF;
END $$;
SELECT set_config('test.uid','',true), set_config('request.jwt.claims','{"aal":"aal2"}',true);
DO $$ BEGIN
 IF EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011')) THEN RAISE EXCEPTION 'Sin sesión se expuso historial'; END IF;
END $$;
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000002',true);
DO $$ BEGIN
 IF EXISTS (SELECT FROM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011')) THEN RAISE EXCEPTION 'Jugador AAL2 obtuvo historial'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF has_function_privilege('anon','public.list_admin_recovery_refunds(uuid)','EXECUTE')
   OR NOT has_function_privilege('authenticated','public.list_admin_recovery_refunds(uuid)','EXECUTE')
   OR NOT has_function_privilege('service_role','public.list_admin_recovery_refunds(uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'Se alteraron permisos existentes';
 END IF;
 IF EXISTS (SELECT FROM pg_proc p, previous_function_security previous
   WHERE p.oid = 'public.list_admin_recovery_refunds(uuid)'::regprocedure
     AND (p.proowner IS DISTINCT FROM previous.proowner OR p.proacl IS DISTINCT FROM previous.proacl)) THEN
   RAISE EXCEPTION 'Se modificó el propietario o la ACL';
 END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ DECLARE denied boolean := false; BEGIN
 BEGIN PERFORM public.list_admin_recovery_refunds('00000000-0000-0000-0000-000000000011');
 EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
 IF NOT denied THEN RAISE EXCEPTION 'anon pudo ejecutar la RPC'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
