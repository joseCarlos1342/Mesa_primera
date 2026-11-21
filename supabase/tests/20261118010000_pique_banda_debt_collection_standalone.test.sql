-- Solo base desechable vacía; nunca remoto.
-- Contrato: cobro de banda pendiente tras recarga, vinculado a la deuda
-- original, idempotente por operación y por deuda, sin cobros parciales.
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
\ir ../migrations/20261118010000_pique_banda_debt_collection.sql

INSERT INTO public.tables VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO public.games VALUES
 ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001','in_progress'),
 ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000001','in_progress');
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203');

CREATE FUNCTION pg_temp.bal(u uuid) RETURNS bigint LANGUAGE sql AS $$ SELECT balance_cents FROM public.wallets WHERE user_id=u $$;
CREATE FUNCTION pg_temp.reject_debt_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('mesa_test.reject_debt',true)='yes' AND NEW.reference_id LIKE 'pique-debt:%:credit' THEN
   RAISE EXCEPTION 'Fallo inyectado' USING ERRCODE='P7779';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER test_reject_debt_credit BEFORE INSERT ON public.ledger FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_debt_credit();

DO $$
DECLARE
 g1 constant uuid := '00000000-0000-0000-0000-000000000101';
 g2 constant uuid := '00000000-0000-0000-0000-000000000102';
 p1 constant uuid := '00000000-0000-0000-0000-000000000201';
 p2 constant uuid := '00000000-0000-0000-0000-000000000202';
 p3 constant uuid := '00000000-0000-0000-0000-000000000203';
 op_a constant uuid := '00000000-0000-0000-0000-000000000601';
 op_b constant uuid := '00000000-0000-0000-0000-000000000602';
 res jsonb; again jsonb; n bigint;
BEGIN
 IF to_regprocedure('public.collect_pique_banda_debts(uuid,uuid)') IS NULL THEN
   RAISE EXCEPTION 'RED: falta collect_pique_banda_debts';
 END IF;
 PERFORM public.process_ledger_entry(p1,10000000,'deposit','credit');
 PERFORM public.process_ledger_entry(p2,10000000,'deposit','credit');
 -- P3 queda con 1.500 en mesa (depósito de 2.000 menos 500 jugados en otra mesa).
 PERFORM public.process_ledger_entry(p3,200000,'deposit','credit');
 PERFORM public.process_ledger_entry(p3,50000,'bet','debit',NULL,NULL,'otra mesa','test-p3-inicial',NULL,NULL,'{}'::jsonb);
 -- Partida 1: P2 voy 5.000; P3 debe 2.000 y solo tiene 1.500 → 500 pendientes.
 PERFORM public.process_ledger_entry(p2,500000,'bet','debit',g1,NULL,'Apuesta en mesa (PIQUE)','pique:'||g1||':1:bet',NULL,NULL,'{}'::jsonb);
 res := public.settle_pique_restart(gen_random_uuid(),g1,1,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',150000)),NULL);
 IF res->>'success' IS DISTINCT FROM 'true' OR pg_temp.bal(p3)<>0 THEN RAISE EXCEPTION 'Fixture: %', res; END IF;

 -- Sin saldo: no cobra nada, no escribe, la deuda sigue pendiente.
 SELECT count(*) INTO n FROM public.ledger;
 res := public.collect_pique_banda_debts(p3, op_a);
 IF res->>'success' IS DISTINCT FROM 'true' OR jsonb_array_length(res->'collected')<>0
   OR (res->>'remaining_cents')::int<>50000 OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Cobro sin saldo: %', res; END IF;

 -- Recarga de 10.000 y fallo inyectado en el crédito: rollback completo.
 PERFORM public.process_ledger_entry(p3,1000000,'deposit','credit');
 SELECT count(*) INTO n FROM public.ledger;
 PERFORM set_config('mesa_test.reject_debt','yes',true);
 res := public.collect_pique_banda_debts(p3, op_b);
 PERFORM set_config('mesa_test.reject_debt','no',true);
 IF res->>'error_code' IS DISTINCT FROM 'ledger_rejected' OR (SELECT count(*) FROM public.ledger)<>n
   OR pg_temp.bal(p3)<>1000000 OR EXISTS (SELECT FROM public.pique_banda_debt_collections) THEN
   RAISE EXCEPTION 'Rollback incompleto: %', res; END IF;

 -- Cobro real: 500 de P3 a P2, íntegro, vinculado a la deuda original.
 res := public.collect_pique_banda_debts(p3, op_b);
 IF res->>'success' IS DISTINCT FROM 'true' OR res->>'idempotent' IS DISTINCT FROM 'false'
   OR jsonb_array_length(res->'collected')<>1 OR (res->'collected'->0->>'amount_cents')::int<>50000
   OR (res->'collected'->0->>'creditor_id')::uuid<>p2 OR (res->>'remaining_cents')::int<>0 THEN
   RAISE EXCEPTION 'Cobro incorrecto: %', res; END IF;
 IF pg_temp.bal(p3)<>950000 OR pg_temp.bal(p2)<>10000000-500000+500000+150000+50000 THEN
   RAISE EXCEPTION 'Saldos incorrectos p2=% p3=%', pg_temp.bal(p2), pg_temp.bal(p3); END IF;
 IF (SELECT count(*) FROM public.ledger WHERE reference_id LIKE 'pique-debt:%' AND game_id=g1)<>2
   OR EXISTS (SELECT FROM public.ledger WHERE type='rake') THEN
   RAISE EXCEPTION 'Movimientos de cobro incorrectos'; END IF;

 -- Respuesta perdida: el reintento con la misma operación devuelve lo mismo y no escribe.
 SELECT count(*) INTO n FROM public.ledger;
 again := public.collect_pique_banda_debts(p3, op_b);
 IF again->>'idempotent' IS DISTINCT FROM 'true' OR again->'collected' IS DISTINCT FROM res->'collected'
   OR (SELECT count(*) FROM public.ledger)<>n THEN RAISE EXCEPTION 'Reintento distinto: %', again; END IF;
 -- Otra operación: nada pendiente, nada se cobra otra vez.
 again := public.collect_pique_banda_debts(p3, gen_random_uuid());
 IF jsonb_array_length(again->'collected')<>0 OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Deuda cobrada dos veces: %', again; END IF;
 -- La misma operación no puede usarse para otro pagador.
 again := public.collect_pique_banda_debts(p1, op_b);
 IF again->>'error_code' IS DISTINCT FROM 'operation_conflict' THEN RAISE EXCEPTION 'Op reutilizada: %', again; END IF;

 -- Dos deudas, saldo solo para la primera: cobra en orden y la otra queda para revisión.
 PERFORM public.process_ledger_entry(p3,950000,'bet','debit',NULL,NULL,'gasto en otra mesa','test-gasto-p3',NULL,NULL,'{}'::jsonb);
 PERFORM public.process_ledger_entry(p3,100000,'deposit','credit'); -- saldo 1.000
 PERFORM public.process_ledger_entry(p2,500000,'bet','debit',g2,NULL,'Apuesta en mesa (PIQUE)','pique:'||g2||':1:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.settle_pique_restart(gen_random_uuid(),g2,1,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',100000),
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000)),NULL);
 PERFORM public.process_ledger_entry(p2,500000,'bet','debit',g2,NULL,'Apuesta en mesa (PIQUE)','pique:'||g2||':2:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.settle_pique_restart(gen_random_uuid(),g2,2,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',0)),NULL);
 PERFORM public.process_ledger_entry(p3,100000,'deposit','credit'); -- saldo 1.000: cubre 1.000, no 2.000
 res := public.collect_pique_banda_debts(p3, gen_random_uuid());
 IF jsonb_array_length(res->'collected')<>1 OR (res->'collected'->0->>'amount_cents')::int<>100000
   OR (res->>'remaining_cents')::int<>200000 OR pg_temp.bal(p3)<>0 THEN
   RAISE EXCEPTION 'Cobro parcial de deudas: %', res; END IF;

 -- Orden estricto: la deuda más antigua (2.000) no cabe en 1.000 → no se salta a la más nueva.
 INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000103','00000000-0000-0000-0000-000000000001','in_progress');
 PERFORM public.process_ledger_entry(p3,200000,'deposit','credit'); -- saldo 2.000
 PERFORM public.process_ledger_entry(p2,500000,'bet','debit','00000000-0000-0000-0000-000000000103',NULL,'Apuesta en mesa (PIQUE)','pique:00000000-0000-0000-0000-000000000103:1:bet',NULL,NULL,'{}'::jsonb);
 PERFORM public.settle_pique_restart(gen_random_uuid(),'00000000-0000-0000-0000-000000000103',1,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',150000)),NULL);
 -- Tras cobrarle 1.500, P3 tiene 500; pendientes: 2.000 (antigua) y 500 (nueva, que sí cabría).
 IF pg_temp.bal(p3)<>50000 THEN RAISE EXCEPTION 'Fixture orden: saldo %', pg_temp.bal(p3); END IF;
 SELECT count(*) INTO n FROM public.ledger;
 res := public.collect_pique_banda_debts(p3, gen_random_uuid());
 IF jsonb_array_length(res->'collected')<>0 OR (res->>'remaining_cents')::int<>250000 OR (SELECT count(*) FROM public.ledger)<>n THEN
   RAISE EXCEPTION 'Saltó el orden de antigüedad: %', res; END IF;

 -- Conservación global.
 IF (SELECT sum(balance_cents) FROM public.wallets) <>
    (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger) THEN
   RAISE EXCEPTION 'Wallets y ledger divergen'; END IF;
END $$;

DO $$
DECLARE r text; blocked boolean := false;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','public'] LOOP
   IF has_function_privilege(r,'public.collect_pique_banda_debts(uuid,uuid)','EXECUTE')
     OR has_table_privilege(r,'public.pique_banda_debt_collections','SELECT') THEN
     RAISE EXCEPTION 'Expuesto a %', r; END IF;
 END LOOP;
 IF NOT has_function_privilege('service_role','public.collect_pique_banda_debts(uuid,uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'service_role sin EXECUTE'; END IF;
 BEGIN
   UPDATE public.pique_banda_debt_collections SET amount_cents=0;
 EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
 IF NOT blocked THEN RAISE EXCEPTION 'Cobro modificable'; END IF;
END $$;
ROLLBACK;
