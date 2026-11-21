-- Ejecutar únicamente en PostgreSQL desechable con public vacío.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE ROLE anon;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text);
CREATE TABLE public.transfer_test_ledger (direction text);
CREATE FUNCTION public.process_ledger_entry(p_user_id uuid, p_amount_cents int, p_type text, p_direction text, p_description text, p_reference_id text, p_counterpart_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO public.transfer_test_ledger VALUES (p_direction);
  RETURN '{"balance_after":100000}'::jsonb;
END $$;
INSERT INTO public.profiles VALUES ('00000000-0000-0000-0000-000000000001', 'emisor'), ('00000000-0000-0000-0000-000000000002', 'receptor');
\ir ../migrations/20260412000000_unify_transfer_rpc.sql
\if :apply_fix
\ir ../migrations/20261108010000_disable_unsafe_transfers.sql
\endif
DO $$
DECLARE result jsonb;
BEGIN
  result := public.transfer_between_players('00000000-0000-0000-0000-000000000002', 100000, NULL, NULL);
  IF result->>'error' IS DISTINCT FROM 'Transferencias temporalmente deshabilitadas' THEN
    RAISE EXCEPTION 'La transferencia debe quedar deshabilitada, resultado: %', result;
  END IF;
  IF EXISTS (SELECT FROM public.transfer_test_ledger) THEN
    RAISE EXCEPTION 'No se debe escribir en el ledger';
  END IF;
  IF has_function_privilege('anon', 'public.transfer_between_players(uuid,integer,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon no debe ejecutar la función';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.transfer_between_players(uuid,integer,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.transfer_between_players(uuid,integer,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Los clientes existentes deben recibir el error explícito';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF public.transfer_between_players('00000000-0000-0000-0000-000000000002', 100000)->>'error'
     IS DISTINCT FROM 'Transferencias temporalmente deshabilitadas' THEN
    RAISE EXCEPTION 'El cliente autenticado debe recibir un error explícito';
  END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF public.transfer_between_players('00000000-0000-0000-0000-000000000002', 100000, NULL, '00000000-0000-0000-0000-000000000001')->>'error'
     IS DISTINCT FROM 'Transferencias temporalmente deshabilitadas' THEN
    RAISE EXCEPTION 'El servidor de juego debe recibir un error explícito';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
