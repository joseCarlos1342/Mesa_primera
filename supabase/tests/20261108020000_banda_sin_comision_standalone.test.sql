-- Solo PostgreSQL desechable con public vacío. RED: -v apply_fix=false; GREEN: -v apply_fix=true.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE TABLE public.wallets (user_id uuid PRIMARY KEY, balance_cents bigint, currency text, updated_at timestamptz DEFAULT now());
CREATE TABLE public.ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sequence bigserial, user_id uuid NOT NULL,
  game_id uuid, table_id uuid, counterpart_id uuid, type text, direction text,
  amount_cents integer NOT NULL, balance_before_cents bigint, balance_after_cents bigint,
  description text, reference_id text, approved_by uuid, status text, metadata jsonb,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT test_fallo_credito CHECK (NOT (type = 'win' AND amount_cents = 12345))
);
\ir ../migrations/20260915000000_idempotent_pot_settlement.sql
\ir ../migrations/20260501000000_transfer_pique_banda_rpc.sql
-- Dependencias ajenas a banda necesarias para aplicar la migración real de grants.
CREATE FUNCTION public.process_admin_transaction(uuid,text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.get_admin_ledger_summary() RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.handle_new_user() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE FUNCTION public.update_dispute_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
\ir ../migrations/20260528004000_harden_internal_rpc_surface.sql
\if :apply_fix
\ir ../migrations/20261108020000_banda_sin_comision.sql
\endif
SELECT public.process_ledger_entry('00000000-0000-0000-0000-000000000002', 100000, 'deposit', 'credit');
-- La RPC histórica insertaba el movimiento sin balances y actualizaba wallets.
SELECT public.process_ledger_entry('00000000-0000-0000-0000-000000000010', 100000, 'deposit', 'credit');
INSERT INTO public.ledger(user_id,type,direction,amount_cents,description,reference_id)
 VALUES ('00000000-0000-0000-0000-000000000010','win','credit',5000,'Banda ganada (pique reiniciado)','legacy-winner');
UPDATE public.wallets SET balance_cents=105000 WHERE user_id='00000000-0000-0000-0000-000000000010';
DO $$
DECLARE r jsonb; op uuid := gen_random_uuid();
BEGIN
 r := public.transfer_pique_banda(op,'00000000-0000-0000-0000-000000000010',
   '[{"user_id":"00000000-0000-0000-0000-000000000002","amount_cents":10000}]',op,'{}');
 IF NOT r ? 'error' OR EXISTS (SELECT FROM public.ledger WHERE game_id=op)
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='00000000-0000-0000-0000-000000000010') <> 105000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='00000000-0000-0000-0000-000000000002') <> 100000 THEN
   RAISE EXCEPTION 'Saldo histórico no verificable debe fallar cerrado: %',r;
 END IF;
 r := public.transfer_pique_banda(op,'00000000-0000-0000-0000-000000000011',
   '[{"user_id":"00000000-0000-0000-0000-000000000010","amount_cents":10000}]',op,'{}');
 IF NOT r ? 'error' OR EXISTS (SELECT FROM public.ledger WHERE game_id=op)
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='00000000-0000-0000-0000-000000000010') <> 105000 THEN
   RAISE EXCEPTION 'Deudor con saldo histórico no verificable debe fallar cerrado: %',r;
 END IF;
END $$;
DO $$
DECLARE r jsonb; retry jsonb; bad jsonb;
  winner uuid := '00000000-0000-0000-0000-000000000001';
  loser uuid := '00000000-0000-0000-0000-000000000002';
  op uuid := '00000000-0000-0000-0000-000000000003';
  players jsonb := '[{"user_id":"00000000-0000-0000-0000-000000000002","amount_cents":10000}]';
BEGIN
  r := public.transfer_pique_banda(op, winner, players, op, '{}'::jsonb);
  IF r->>'success' IS DISTINCT FROM 'true' OR (r->>'rake')::integer IS DISTINCT FROM 0
     OR (r->>'payout')::integer IS DISTINCT FROM 10000 THEN
    RAISE EXCEPTION 'Banda debe pagar el total sin comisión: %', r;
  END IF;
  retry := public.transfer_pique_banda(op, winner, players, op, '{}'::jsonb);
  IF retry->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Reintento no idempotente: %', retry; END IF;
  bad := public.transfer_pique_banda(op, winner, '[{"user_id":"00000000-0000-0000-0000-000000000002","amount_cents":9000}]', op, '{}'::jsonb);
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Cambio de payload aceptado'; END IF;
  bad := public.transfer_pique_banda(op, winner, players, op, '{"changed":true}'::jsonb);
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Cambio de metadata aceptado'; END IF;
  IF (SELECT count(*) FROM public.ledger WHERE game_id=op) <> 2
     OR EXISTS (SELECT FROM public.ledger WHERE game_id=op AND (type='rake' OR balance_before_cents IS NULL OR balance_after_cents IS NULL))
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=winner) <> 10000
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=loser) <> 90000 THEN
    RAISE EXCEPTION 'Banda debe conservar saldo y no generar rake';
  END IF;
  bad := public.transfer_pique_banda(gen_random_uuid(), winner,
    '[{"user_id":"00000000-0000-0000-0000-000000000002","amount_cents":10000},{"user_id":"00000000-0000-0000-0000-000000000009","amount_cents":10000}]', op, '{}');
  IF NOT bad ? 'error' OR (SELECT balance_cents FROM public.wallets WHERE user_id=loser) <> 90000
     OR (SELECT count(*) FROM public.ledger WHERE game_id=op) <> 2 THEN RAISE EXCEPTION 'Fallo parcial no revertido: %', bad; END IF;
  bad := public.transfer_pique_banda(gen_random_uuid(), winner, '[]', op, '{}');
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Lista vacía aceptada'; END IF;
  bad := public.transfer_pique_banda(gen_random_uuid(), winner, players || players, op, '{}');
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Jugador duplicado aceptado'; END IF;
  bad := public.transfer_pique_banda(gen_random_uuid(), winner, '[{"user_id":"00000000-0000-0000-0000-000000000002"}]', op, '{}');
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Importe ausente aceptado'; END IF;
  bad := public.transfer_pique_banda(gen_random_uuid(), winner, '{}'::jsonb, op, '{}');
  IF NOT bad ? 'error' THEN RAISE EXCEPTION 'Payload no array aceptado'; END IF;
  IF has_function_privilege('anon', 'public.transfer_pique_banda(uuid,uuid,jsonb,uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.transfer_pique_banda(uuid,uuid,jsonb,uuid,jsonb)', 'EXECUTE')
     OR EXISTS (SELECT FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
       WHERE p.oid='public.transfer_pique_banda(uuid,uuid,jsonb,uuid,jsonb)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.transfer_pique_banda(uuid,uuid,jsonb,uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Grants alterados';
  END IF;
  -- El reintento no ejecuta movimientos, aun si después aparece otra fila histórica.
  INSERT INTO public.ledger(user_id,type,direction,amount_cents,description,reference_id)
    VALUES(winner,'win','credit',100,'Banda histórica','legacy-after-retry');
  UPDATE public.wallets SET balance_cents=10100 WHERE user_id=winner;
  retry := public.transfer_pique_banda(op, winner, players, op, '{}'::jsonb);
  IF retry->>'idempotent' IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM public.ledger WHERE game_id=op) <> 2
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=winner) <> 10100 THEN
    RAISE EXCEPTION 'El reintento debe seguir siendo idempotente: %',retry;
  END IF;
END $$;
-- Ledger y wallet deben coincidir, también para deudores y cuentas sin historial.
DO $$
DECLARE r jsonb; op uuid := gen_random_uuid(); u uuid := gen_random_uuid(); w uuid := gen_random_uuid();
BEGIN
 PERFORM public.process_ledger_entry(u,100000,'deposit','credit');
 UPDATE public.wallets SET balance_cents=99999 WHERE user_id=u;
 r := public.transfer_pique_banda(op,w,jsonb_build_array(jsonb_build_object('user_id',u,'amount_cents',10000)),op,'{}');
 IF NOT r ? 'error' OR EXISTS (SELECT FROM public.ledger WHERE game_id=op) THEN RAISE EXCEPTION 'Wallet inconsistente aceptada: %',r; END IF;
 INSERT INTO public.wallets(user_id,balance_cents,currency) VALUES(w,500,'COP');
 UPDATE public.wallets SET balance_cents=100000 WHERE user_id=u;
 r := public.transfer_pique_banda(op,w,jsonb_build_array(jsonb_build_object('user_id',u,'amount_cents',10000)),op,'{}');
 IF NOT r ? 'error' OR EXISTS (SELECT FROM public.ledger WHERE game_id=op) THEN RAISE EXCEPTION 'Wallet sin historial aceptada: %',r; END IF;
 UPDATE public.wallets SET balance_cents=0 WHERE user_id=w;
 INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents)
   VALUES(u,'win','credit',1,100000,100100);
 UPDATE public.wallets SET balance_cents=100100 WHERE user_id=u;
 r := public.transfer_pique_banda(op,w,jsonb_build_array(jsonb_build_object('user_id',u,'amount_cents',10000)),op,'{}');
 IF NOT r ? 'error' OR EXISTS (SELECT FROM public.ledger WHERE game_id=op) THEN RAISE EXCEPTION 'Balance no coincide con suma del ledger: %',r; END IF;
END $$;
-- Un fallo de constraint al acreditar al ganador revierte el débito anterior.
DO $$
DECLARE u uuid := gen_random_uuid(); w uuid := gen_random_uuid(); op uuid := gen_random_uuid(); failed boolean := false;
BEGIN
 PERFORM public.process_ledger_entry(u,100000,'deposit','credit');
 BEGIN
   PERFORM public.transfer_pique_banda(op,w,jsonb_build_array(jsonb_build_object('user_id',u,'amount_cents',12345)),op,'{}');
 EXCEPTION WHEN check_violation THEN failed := true;
 END;
 IF NOT failed OR EXISTS (SELECT FROM public.ledger WHERE game_id=op)
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) <> 100000 THEN
   RAISE EXCEPTION 'El fallo de constraint no revirtió el débito';
 END IF;
END $$;
\if :{?commit_fixture}
COMMIT;
-- Requiere dblink y deja el fixture y sus datos en la base desechable.
CREATE EXTENSION IF NOT EXISTS dblink;
DO $$
DECLARE a jsonb; b jsonb; q text; winner uuid := gen_random_uuid();
  loser uuid := gen_random_uuid(); op uuid := gen_random_uuid();
BEGIN
  PERFORM public.dblink_connect('banda_a', 'host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM public.dblink_connect('banda_b', 'host=/tmp/opencode/mesa-pg-banda port=55439 dbname=postgres');
  PERFORM * FROM public.dblink('banda_a', format('SELECT public.process_ledger_entry(%L,100000,''deposit'',''credit'')', loser)) AS t(r jsonb);
  PERFORM public.dblink_exec('banda_a', 'BEGIN');
  q := format('SELECT public.transfer_pique_banda(%L,%L,%L::jsonb,%L,''{}''::jsonb)', op, winner,
    jsonb_build_array(jsonb_build_object('user_id',loser,'amount_cents',10000)),op);
  SELECT r INTO a FROM public.dblink('banda_a', q) AS t(r jsonb);
  PERFORM public.dblink_send_query('banda_b', q);
  PERFORM pg_sleep(0.2);
  IF public.dblink_is_busy('banda_b') <> 1 THEN RAISE EXCEPTION 'Reintento no esperó el lock'; END IF;
  PERFORM public.dblink_exec('banda_a', 'COMMIT');
  SELECT r INTO b FROM public.dblink_get_result('banda_b') AS t(r jsonb);
  IF a->>'success' IS DISTINCT FROM 'true' OR b->>'idempotent' IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM public.ledger WHERE game_id=op) <> 2 THEN
    RAISE EXCEPTION 'Reintento concurrente incorrecto: %, %', a, b;
  END IF;
  -- Limpiar el resultado asíncrono antes de reutilizar la conexión.
  PERFORM * FROM public.dblink_get_result('banda_b') AS t(r jsonb);
  op := gen_random_uuid();
  PERFORM public.dblink_exec('banda_a', 'BEGIN');
  q := format('SELECT public.transfer_pique_banda(%L,%L,%L::jsonb,%L,''{}''::jsonb)', op, winner,
    jsonb_build_array(jsonb_build_object('user_id',loser,'amount_cents',10000)),op);
  SELECT r INTO a FROM public.dblink('banda_a', q) AS t(r jsonb);
  PERFORM public.dblink_send_query('banda_b', format('SELECT public.process_ledger_entry(%L,85000,''bet'',''debit'')',loser));
  PERFORM pg_sleep(0.2);
  IF public.dblink_is_busy('banda_b') <> 1 THEN RAISE EXCEPTION 'Apuesta no esperó lock del ledger'; END IF;
  PERFORM public.dblink_exec('banda_a', 'COMMIT');
  SELECT r INTO b FROM public.dblink_get_result('banda_b') AS t(r jsonb);
  IF a->>'success' IS DISTINCT FROM 'true' OR b->>'error' IS DISTINCT FROM 'Saldo insuficiente'
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=loser) <> 80000 THEN
    RAISE EXCEPTION 'Descubierto concurrente: %, %', a, b;
  END IF;
  PERFORM public.dblink_disconnect('banda_a');
  PERFORM public.dblink_disconnect('banda_b');
END $$;
\else
ROLLBACK;
\endif
