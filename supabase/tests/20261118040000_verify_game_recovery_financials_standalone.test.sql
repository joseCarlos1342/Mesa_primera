-- Solo base desechable vacía; nunca remoto.
-- Contrato: verify_game_recovery_financials confirma que el snapshot de una mano
-- coincide con el ledger durable antes de restaurarla. Solo lectura.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='20s';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE TABLE public.tables (id uuid PRIMARY KEY);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text NOT NULL DEFAULT 'player');
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE public.games (id uuid PRIMARY KEY, table_id uuid NOT NULL REFERENCES public.tables(id), status text DEFAULT 'waiting');
CREATE TABLE public.wallets (user_id uuid PRIMARY KEY, balance_cents bigint, currency text, updated_at timestamptz DEFAULT now());
CREATE TABLE public.ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sequence bigserial, user_id uuid NOT NULL REFERENCES public.profiles(id),
  game_id uuid REFERENCES public.games(id), table_id uuid, counterpart_id uuid, type text, direction text, amount_cents integer NOT NULL,
  balance_before_cents bigint, balance_after_cents bigint, description text, reference_id text, approved_by uuid,
  status text, metadata jsonb, created_at timestamptz DEFAULT now());
\ir ../migrations/20260915000000_idempotent_pot_settlement.sql
\ir ../migrations/20260528001000_harden_financial_rpc_grants.sql
\ir ../migrations/20261118000000_pique_restart_settlement.sql
\ir ../migrations/20261118040000_verify_game_recovery_financials.sql

INSERT INTO public.tables VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001','in_progress');
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),('00000000-0000-0000-0000-000000000202'),('00000000-0000-0000-0000-000000000203');

DO $$
DECLARE
 g constant uuid := '00000000-0000-0000-0000-000000000101';
 a constant uuid := '00000000-0000-0000-0000-000000000201';
 b constant uuid := '00000000-0000-0000-0000-000000000202';
 c constant uuid := '00000000-0000-0000-0000-000000000203';
 ok jsonb; res jsonb;
BEGIN
 IF to_regprocedure('public.verify_game_recovery_financials(uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'RED: falta verify_game_recovery_financials'; END IF;
 PERFORM public.process_ledger_entry(u, 10000000, 'deposit', 'credit') FROM unnest(ARRAY[a,b,c]) u;
 -- Ronda 1 de pique: C dice voy y se reinicia con banda de A y B (no entra al pozo).
 PERFORM public.process_ledger_entry(c,500000,'bet','debit',g,NULL,'pique','pique:'||g||':1:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.settle_pique_restart(gen_random_uuid(),g,1,c,500000,jsonb_build_array(
   jsonb_build_object('user_id',a,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',b,'owed_cents',200000,'charged_cents',200000)),NULL);
 -- Ronda 2: A y B van 500.000 al pique; luego apuestan 1.000.000 cada uno al pozo y una apuesta no igualada se devuelve.
 PERFORM public.process_ledger_entry(a,500000,'bet','debit',g,NULL,'pique','pique:'||g||':2:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.process_ledger_entry(b,500000,'bet','debit',g,NULL,'pique','pique:'||g||':2:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.process_ledger_entry(a,1000000,'bet','debit',g,NULL,'apuesta','bet-a-1',NULL,NULL,'{}'::jsonb);
 PERFORM public.process_ledger_entry(b,1300000,'bet','debit',g,NULL,'apuesta','bet-b-1',NULL,NULL,'{}'::jsonb);
 PERFORM public.process_ledger_entry(b,300000,'refund','credit',g,NULL,'no igualada','refund-b-1',NULL,NULL,'{}'::jsonb);
 -- Saldos: A 10.000.000-200.000-500.000-1.000.000 = 8.300.000; B igual; C 10.000.000+400.000 = 10.400.000.
 ok := jsonb_build_object('pot_cents', 3000000, 'players', jsonb_build_array(
   jsonb_build_object('user_id',a,'chips',8300000,'contributed_cents',1500000),
   jsonb_build_object('user_id',b,'chips',8300000,'contributed_cents',1500000),
   jsonb_build_object('user_id',c,'chips',10400000,'contributed_cents',0)));
 res := public.verify_game_recovery_financials(g, ok);
 IF res->>'verified' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Snapshot correcto no verificado: %', res; END IF;
 IF res->>'digest' IS NULL OR res->>'digest' <> (public.verify_game_recovery_financials(g, ok))->>'digest' THEN
   RAISE EXCEPTION 'Digest no determinista'; END IF;

 -- Fichas distintas del wallet.
 res := public.verify_game_recovery_financials(g, jsonb_set(ok, '{players,0,chips}', '8400000'));
 IF res->>'verified' <> 'false' OR NOT res->'mismatches' @> '[{"reason":"chips_mismatch"}]' THEN RAISE EXCEPTION 'Fichas: %', res; END IF;
 -- Aporte distinto del ledger.
 res := public.verify_game_recovery_financials(g, jsonb_set(jsonb_set(ok, '{players,0,contributed_cents}', '1000000'), '{pot_cents}', '2500000'));
 IF res->>'verified' <> 'false' OR NOT res->'mismatches' @> '[{"reason":"contribution_mismatch"}]' THEN RAISE EXCEPTION 'Aporte: %', res; END IF;
 -- Pozo que no suma los aportes.
 res := public.verify_game_recovery_financials(g, jsonb_set(ok, '{pot_cents}', '3100000'));
 IF res->>'verified' <> 'false' OR NOT res->'mismatches' @> '[{"reason":"pot_mismatch"}]' THEN RAISE EXCEPTION 'Pozo: %', res; END IF;
 -- Jugador con dinero en la partida que no está en el roster.
 res := public.verify_game_recovery_financials(g, jsonb_build_object('pot_cents', 1500000, 'players', jsonb_build_array(
   jsonb_build_object('user_id',a,'chips',8300000,'contributed_cents',1500000))));
 IF res->>'verified' <> 'false' OR NOT res->'mismatches' @> '[{"reason":"unlisted_contribution"}]' THEN RAISE EXCEPTION 'Fuera de roster: %', res; END IF;
 -- Wallet que no coincide con el ledger.
 UPDATE public.wallets SET balance_cents = balance_cents + 1 WHERE user_id = c;
 res := public.verify_game_recovery_financials(g, ok);
 IF res->>'verified' <> 'false' OR NOT res->'mismatches' @> '[{"reason":"wallet_ledger_mismatch"}]' THEN RAISE EXCEPTION 'Wallet: %', res; END IF;
 UPDATE public.wallets SET balance_cents = balance_cents - 1 WHERE user_id = c;
 -- Payloads inválidos.
 IF public.verify_game_recovery_financials(g, '{"pot_cents":1}'::jsonb)->>'error_code' <> 'invalid_payload'
   OR public.verify_game_recovery_financials(g, jsonb_build_object('pot_cents',0,'players',jsonb_build_array(
        jsonb_build_object('user_id',a,'chips',1,'contributed_cents',0), jsonb_build_object('user_id',a,'chips',1,'contributed_cents',0))))->>'error_code' <> 'invalid_payload'
   OR public.verify_game_recovery_financials(gen_random_uuid(), ok)->>'error_code' <> 'game_not_open' THEN
   RAISE EXCEPTION 'Payload inválido aceptado'; END IF;
END $$;

DO $$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','public'] LOOP
   IF has_function_privilege(r,'public.verify_game_recovery_financials(uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Expuesta a %', r; END IF;
 END LOOP;
 IF NOT has_function_privilege('service_role','public.verify_game_recovery_financials(uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Sin EXECUTE service_role'; END IF;
 IF (SELECT provolatile FROM pg_proc WHERE oid='public.verify_game_recovery_financials(uuid,jsonb)'::regprocedure) <> 's' THEN
   RAISE EXCEPTION 'Debe ser STABLE (solo lectura)'; END IF;
END $$;
ROLLBACK;
