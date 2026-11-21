-- Solo base desechable vacía; nunca remoto.
-- psql -X -v ON_ERROR_STOP=1 -d BASE_DESECHABLE -f supabase/tests/20261118000000_pique_restart_settlement_standalone.test.sql
-- Contrato: refund del pique + banda sin comisión en una sola transacción,
-- identidad durable (game_id, round_no), idempotencia y banda pendiente.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='20s';
SET LOCAL lock_timeout='8s';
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

INSERT INTO public.tables VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO public.games VALUES
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001','in_progress');
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203');

-- Fallo inyectado en el crédito final para comprobar rollback completo.
CREATE FUNCTION pg_temp.reject_banda_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('mesa_test.reject_win',true)='yes' AND NEW.type='win' THEN
   RAISE EXCEPTION 'Fallo de crédito inyectado' USING ERRCODE='P7779';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER test_reject_banda_credit BEFORE INSERT ON public.ledger
 FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_banda_credit();

CREATE FUNCTION pg_temp.bal(u uuid) RETURNS bigint LANGUAGE sql AS $$
 SELECT balance_cents FROM public.wallets WHERE user_id=u $$;
CREATE FUNCTION pg_temp.pique_bet(u uuid, g uuid, r int, amount int) RETURNS jsonb LANGUAGE sql AS $$
 SELECT public.process_ledger_entry(u, amount, 'bet', 'debit', g, NULL, 'Apuesta en mesa (PIQUE)',
   'pique:' || g::text || ':' || r::text || ':bet', NULL, NULL, jsonb_build_object('phase','PIQUE','round_no',r)) $$;

DO $$
DECLARE
 g constant uuid := '00000000-0000-0000-0000-000000000101';
 p1 constant uuid := '00000000-0000-0000-0000-000000000201';
 p2 constant uuid := '00000000-0000-0000-0000-000000000202';
 p3 constant uuid := '00000000-0000-0000-0000-000000000203';
 op1 constant uuid := '00000000-0000-0000-0000-000000000501';
 op2 constant uuid := '00000000-0000-0000-0000-000000000502';
 payers jsonb := jsonb_build_array(
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',200000));
 res jsonb; n bigint; total_before numeric;
BEGIN
 PERFORM public.process_ledger_entry(p1,10000000,'deposit','credit');
 PERFORM public.process_ledger_entry(p2,10000000,'deposit','credit');
 PERFORM public.process_ledger_entry(p3,10000000,'deposit','credit');
 IF to_regprocedure('public.settle_pique_restart(uuid,uuid,integer,uuid,integer,jsonb,jsonb)') IS NULL THEN
   RAISE EXCEPTION 'RED: falta settle_pique_restart';
 END IF;

 -- Ronda 1: P2 dice voy con 5.000 (500000 centavos).
 IF pg_temp.pique_bet(p2,g,1,500000)->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'apuesta fallida'; END IF;
 SELECT sum(balance_cents) INTO total_before FROM public.wallets;

 -- Fallo en el crédito: nada debe quedar escrito.
 SELECT count(*) INTO n FROM public.ledger;
 PERFORM set_config('mesa_test.reject_win','yes',true);
 res := public.settle_pique_restart(op1,g,1,p2,500000,payers,NULL);
 PERFORM set_config('mesa_test.reject_win','no',true);
 IF res->>'success' = 'true' OR res->>'error_code' IS DISTINCT FROM 'ledger_rejected'
   OR (SELECT count(*) FROM public.ledger)<>n
   OR EXISTS (SELECT FROM public.pique_restart_settlements WHERE operation_id=op1)
   OR pg_temp.bal(p1)<>10000000 OR pg_temp.bal(p2)<>9500000 OR pg_temp.bal(p3)<>10000000 THEN
   RAISE EXCEPTION 'Fallo inyectado sin rollback completo: %', res;
 END IF;

 -- Liquidación válida.
 res := public.settle_pique_restart(op1,g,1,p2,500000,payers,jsonb_build_object('room_id','r1'));
 IF res->>'success' IS DISTINCT FROM 'true' OR res->>'idempotent' IS DISTINCT FROM 'false'
   OR (res->>'refund_cents')::int<>500000 OR (res->>'banda_total_cents')::int<>400000
   OR (res->>'pending_total_cents')::int<>0 THEN
   RAISE EXCEPTION 'Liquidación inesperada: %', res;
 END IF;
 IF pg_temp.bal(p1)<>9800000 OR pg_temp.bal(p2)<>10400000 OR pg_temp.bal(p3)<>9800000 THEN
   RAISE EXCEPTION 'Saldos incorrectos';
 END IF;
 IF (SELECT sum(balance_cents) FROM public.wallets)<>total_before+500000 THEN
   RAISE EXCEPTION 'Dinero no conservado (solo el refund vuelve del pozo)';
 END IF;
 IF EXISTS (SELECT FROM public.ledger WHERE game_id=g AND type='rake')
   OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND type='refund' AND user_id=p2 AND amount_cents=500000)<>1
   OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND type='bet' AND direction='debit' AND user_id IN (p1,p3) AND amount_cents=200000)<>2
   OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND type='win' AND user_id=p2 AND amount_cents=400000)<>1 THEN
   RAISE EXCEPTION 'Movimientos incorrectos';
 END IF;
 IF EXISTS (SELECT FROM public.pique_banda_debts WHERE operation_id=op1) THEN
   RAISE EXCEPTION 'Banda completa no debe dejar pendientes';
 END IF;

 -- Reintento idéntico: sin movimientos nuevos.
 SELECT count(*) INTO n FROM public.ledger;
 res := public.settle_pique_restart(op1,g,1,p2,500000,payers,jsonb_build_object('room_id','r1'));
 IF res->>'success' IS DISTINCT FROM 'true' OR res->>'idempotent' IS DISTINCT FROM 'true'
   OR (SELECT count(*) FROM public.ledger)<>n THEN RAISE EXCEPTION 'Reintento duplicó: %', res; END IF;

 -- Mismo operation_id con payload distinto: rechazo sin escribir.
 res := public.settle_pique_restart(op1,g,1,p2,500000,jsonb_build_array(payers->0),NULL);
 IF res->>'error_code' IS DISTINCT FROM 'operation_conflict' OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Payload distinto aceptado: %', res; END IF;

 -- Otra operación para la misma ronda: rechazo.
 res := public.settle_pique_restart(gen_random_uuid(),g,1,p2,500000,payers,NULL);
 IF res->>'error_code' IS DISTINCT FROM 'round_already_settled' OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Ronda liquidada dos veces: %', res; END IF;

 -- Ronda 2 sin aporte: rechazo (no se inventa refund).
 res := public.settle_pique_restart(op2,g,2,p2,500000,payers,NULL);
 IF res->>'error_code' IS DISTINCT FROM 'contribution_not_verifiable' OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Refund sin aporte aceptado: %', res; END IF;

 -- Ronda 2 con aporte distinto al declarado: rechazo.
 PERFORM pg_temp.pique_bet(p2,g,2,500000);
 SELECT count(*) INTO n FROM public.ledger;
 res := public.settle_pique_restart(op2,g,2,p2,600000,payers,NULL);
 IF res->>'error_code' IS DISTINCT FROM 'contribution_not_verifiable' OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Refund con importe distinto aceptado: %', res; END IF;

 -- Cobro mayor que el saldo de ledger del pagador: rechazo total.
 res := public.settle_pique_restart(op2,g,2,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',p3,'owed_cents',99999999,'charged_cents',99999999)),NULL);
 IF res->>'error_code' IS DISTINCT FROM 'invalid_payload' AND res->>'error_code' IS DISTINCT FROM 'insufficient_balance' THEN
   RAISE EXCEPTION 'Sobrecargo aceptado: %', res; END IF;
 IF (SELECT count(*) FROM public.ledger)<>n THEN RAISE EXCEPTION 'Sobrecargo dejó movimientos'; END IF;

 -- Payloads inválidos.
 FOREACH res IN ARRAY ARRAY[
   jsonb_build_array(jsonb_build_object('user_id',p2,'owed_cents',200000,'charged_cents',200000)),
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',300000)),
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',100000),
                     jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',100000)),
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',0,'charged_cents',0)),
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',-1)),
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',1,'x',1)),
   '{}'::jsonb] LOOP
   IF public.settle_pique_restart(op2,g,2,p2,500000,res,NULL)->>'error_code' IS DISTINCT FROM 'invalid_payload' THEN
     RAISE EXCEPTION 'Payload inválido aceptado: %', res; END IF;
 END LOOP;
 IF (SELECT count(*) FROM public.ledger)<>n THEN RAISE EXCEPTION 'Payload inválido dejó movimientos'; END IF;

 -- Ronda 2, pago parcial: P3 solo tiene 150000 en la mesa; quedan 50000 pendientes.
 res := public.settle_pique_restart(op2,g,2,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',150000)),NULL);
 IF res->>'success' IS DISTINCT FROM 'true' OR (res->>'banda_total_cents')::int<>350000
   OR (res->>'pending_total_cents')::int<>50000 THEN RAISE EXCEPTION 'Parcial incorrecto: %', res; END IF;
 IF pg_temp.bal(p1)<>9600000 OR pg_temp.bal(p2)<>10750000 OR pg_temp.bal(p3)<>9650000 THEN
   RAISE EXCEPTION 'Saldos parcial incorrectos';
 END IF;
 IF (SELECT count(*) FROM public.pique_banda_debts WHERE operation_id=op2)<>1
   OR NOT EXISTS (SELECT FROM public.pique_banda_debts WHERE operation_id=op2 AND payer_id=p3 AND creditor_id=p2
     AND game_id=g AND round_no=2 AND owed_cents=200000 AND charged_cents=150000 AND pending_cents=50000) THEN
   RAISE EXCEPTION 'Pendiente no registrado';
 END IF;

 -- Pagador sin fichas en mesa: no hay débito, todo queda pendiente.
 INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000001','in_progress');
 PERFORM pg_temp.pique_bet(p2,'00000000-0000-0000-0000-000000000102',1,500000);
 res := public.settle_pique_restart('00000000-0000-0000-0000-000000000503','00000000-0000-0000-0000-000000000102',1,p2,500000,
   jsonb_build_array(jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',0)),NULL);
 IF res->>'success' IS DISTINCT FROM 'true' OR (res->>'banda_total_cents')::int<>0 OR (res->>'pending_total_cents')::int<>200000
   OR EXISTS (SELECT FROM public.ledger WHERE game_id='00000000-0000-0000-0000-000000000102' AND type='win') THEN
   RAISE EXCEPTION 'Pagador sin fichas incorrecto: %', res; END IF;

 -- Solo refund (aborto sin pasadores).
 INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000103','00000000-0000-0000-0000-000000000001','in_progress');
 PERFORM pg_temp.pique_bet(p1,'00000000-0000-0000-0000-000000000103',1,500000);
 res := public.settle_pique_restart('00000000-0000-0000-0000-000000000504','00000000-0000-0000-0000-000000000103',1,p1,500000,'[]'::jsonb,NULL);
 IF res->>'success' IS DISTINCT FROM 'true' OR (res->>'banda_total_cents')::int<>0 THEN RAISE EXCEPTION 'Refund solo: %', res; END IF;

 -- Partida terminada: rechazo.
 INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000104','00000000-0000-0000-0000-000000000001','finished');
 IF public.settle_pique_restart(gen_random_uuid(),'00000000-0000-0000-0000-000000000104',1,p1,500000,'[]'::jsonb,NULL)->>'error_code'
   IS DISTINCT FROM 'game_not_open' THEN RAISE EXCEPTION 'Partida cerrada aceptada'; END IF;

 -- Conservación global: suma de saldos = suma de créditos - débitos.
 IF (SELECT sum(balance_cents) FROM public.wallets) <> (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger) THEN
   RAISE EXCEPTION 'Wallets y ledger divergen';
 END IF;
END $$;

-- Permisos y blindaje: solo service_role ejecuta; tablas sin acceso cliente.
DO $$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','public'] LOOP
   IF has_function_privilege(r,'public.settle_pique_restart(uuid,uuid,integer,uuid,integer,jsonb,jsonb)','EXECUTE') THEN
     RAISE EXCEPTION 'RPC expuesta a %', r; END IF;
   IF has_table_privilege(r,'public.pique_restart_settlements','SELECT')
     OR has_table_privilege(r,'public.pique_banda_debts','SELECT')
     OR has_table_privilege(r,'public.pique_banda_debts','INSERT') THEN
     RAISE EXCEPTION 'Tabla expuesta a %', r; END IF;
 END LOOP;
 IF NOT has_function_privilege('service_role','public.settle_pique_restart(uuid,uuid,integer,uuid,integer,jsonb,jsonb)','EXECUTE') THEN
   RAISE EXCEPTION 'service_role sin EXECUTE'; END IF;
 IF has_table_privilege('service_role','public.pique_banda_debts','UPDATE')
   OR has_table_privilege('service_role','public.pique_banda_debts','DELETE')
   OR has_table_privilege('service_role','public.pique_restart_settlements','UPDATE') THEN
   RAISE EXCEPTION 'Evidencia mutable por service_role'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.pique_banda_debts'::regclass)
   OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.pique_restart_settlements'::regclass) THEN
   RAISE EXCEPTION 'RLS desactivado'; END IF;
END $$;

-- La evidencia es inmutable incluso para el propietario.
DO $$
DECLARE blocked boolean := false;
BEGIN
 BEGIN
   UPDATE public.pique_banda_debts SET pending_cents=0;
 EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
 IF NOT blocked THEN RAISE EXCEPTION 'Pendiente modificable'; END IF;
 blocked := false;
 BEGIN
   DELETE FROM public.pique_restart_settlements;
 EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
 IF NOT blocked THEN RAISE EXCEPTION 'Liquidación borrable'; END IF;
END $$;
ROLLBACK;
