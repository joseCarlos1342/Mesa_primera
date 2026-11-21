-- Solo base desechable vacía; nunca remoto. Requiere dblink y
-- mesa_test.connection_string apuntando a esta misma base (ver sqltest).
-- Carreras reales entre dos sesiones sobre settle_pique_restart.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink;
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
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203');
SELECT public.process_ledger_entry(u, 10000000, 'deposit', 'credit') FROM (VALUES
 ('00000000-0000-0000-0000-000000000201'::uuid),('00000000-0000-0000-0000-000000000202'::uuid),('00000000-0000-0000-0000-000000000203'::uuid)) v(u) \g /dev/null

CREATE FUNCTION public.test_settle_sql(op uuid, g uuid, payers jsonb) RETURNS text LANGUAGE sql AS $$
 SELECT format('SELECT public.settle_pique_restart(%L,%L,1,%L,500000,%L::jsonb,NULL)', op, g,
   '00000000-0000-0000-0000-000000000202'::uuid, payers) $$;
CREATE FUNCTION public.test_new_game(g uuid) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.games VALUES (g,'00000000-0000-0000-0000-000000000001','in_progress');
 SELECT public.process_ledger_entry('00000000-0000-0000-0000-000000000202', 500000, 'bet', 'debit', g, NULL,
   'Apuesta en mesa (PIQUE)', 'pique:' || g::text || ':1:bet', NULL, NULL, '{}'::jsonb);
$$;

-- Carrera 1: mismo operation_id en paralelo -> un efecto + un idempotente.
-- Carrera 2: operaciones distintas para la misma ronda -> un efecto + un rechazo.
DO $$
DECLARE
 payers constant jsonb := jsonb_build_array(
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000201','owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000203','owed_cents',200000,'charged_cents',200000));
 g uuid; op_a uuid; op_b uuid; a jsonb; b jsonb; caso int;
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 FOR caso IN 1..2 LOOP
   g := gen_random_uuid(); op_a := gen_random_uuid();
   op_b := CASE caso WHEN 1 THEN op_a ELSE gen_random_uuid() END;
   PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
   PERFORM public.dblink_exec('ra', 'BEGIN');
   SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op_a, g, payers)) t(r jsonb);
   PERFORM public.dblink_send_query('rb', public.test_settle_sql(op_b, g, payers));
   PERFORM pg_sleep(0.3);
   IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'caso %: la segunda sesión no esperó', caso; END IF;
   PERFORM public.dblink_exec('ra', 'COMMIT');
   SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
   PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
   IF a->>'success' <> 'true' OR a->>'idempotent' <> 'false' THEN RAISE EXCEPTION 'caso %: primera falló %', caso, a; END IF;
   IF caso = 1 AND (b->>'success' <> 'true' OR b->>'idempotent' <> 'true') THEN RAISE EXCEPTION 'caso 1: %', b; END IF;
   IF caso = 2 AND b->>'error_code' IS DISTINCT FROM 'round_already_settled' THEN RAISE EXCEPTION 'caso 2: %', b; END IF;
   IF (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 5 THEN
     RAISE EXCEPTION 'caso %: movimientos duplicados (%)', caso, (SELECT count(*) FROM public.ledger WHERE game_id = g);
   END IF;
 END LOOP;
 PERFORM public.dblink_disconnect('ra');
 PERFORM public.dblink_disconnect('rb');
END $$;

-- Carrera 3: el pagador apuesta en otra mesa mientras se liquida la banda.
-- Comparten el lock por usuario; nunca hay descubierto y wallet = ledger.
DO $$
DECLARE
 p1 constant uuid := '00000000-0000-0000-0000-000000000201';
 g uuid := gen_random_uuid(); other uuid := gen_random_uuid(); a jsonb; b jsonb; bal bigint;
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 -- Fixture confirmado vía dblink: una inserción sin COMMIT en esta sesión
 -- bloquearía a las otras sesiones (FK) y colgaría la prueba.
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', format('INSERT INTO public.games VALUES (%L,''00000000-0000-0000-0000-000000000001'',''in_progress'')', other));
 SELECT balance_cents INTO bal FROM public.wallets WHERE user_id = p1;
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(gen_random_uuid(), g,
   jsonb_build_array(jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000)))) t(r jsonb);
 -- Apuesta que solo cabe si la banda no se hubiera cobrado.
 PERFORM public.dblink_send_query('rb', format(
   'SELECT public.process_ledger_entry(%L,%s,''bet'',''debit'',%L,NULL,''otra'',''race-bet-%s'',NULL,NULL,''{}''::jsonb)',
   p1, bal - 100000, other, other));
 PERFORM pg_sleep(0.3);
 IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'La apuesta no esperó al lock del usuario'; END IF;
 PERFORM public.dblink_exec('ra', 'COMMIT');
 SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
 PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
 IF a->>'success' <> 'true' OR b->>'error' IS DISTINCT FROM 'Saldo insuficiente' THEN
   RAISE EXCEPTION 'Carrera de saldo inesperada: %, %', a, b; END IF;
 IF (SELECT balance_cents FROM public.wallets WHERE user_id = p1) <> bal - 200000 THEN RAISE EXCEPTION 'Saldo final incorrecto'; END IF;
 IF EXISTS (SELECT FROM public.wallets WHERE balance_cents < 0) THEN RAISE EXCEPTION 'Descubierto'; END IF;
 IF (SELECT sum(balance_cents) FROM public.wallets) <> (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger) THEN
   RAISE EXCEPTION 'Wallets y ledger divergen'; END IF;
 PERFORM public.dblink_disconnect('ra');
 PERFORM public.dblink_disconnect('rb');
END $$;

-- Carrera 4: transacción abortada tras volver de la función y antes del COMMIT: no queda
-- nada; el reintento con el mismo operation_id aplica una sola vez.
DO $$
DECLARE g uuid := gen_random_uuid(); op uuid := gen_random_uuid(); a jsonb;
 payers constant jsonb := jsonb_build_array(
   jsonb_build_object('user_id','00000000-0000-0000-0000-000000000203','owed_cents',200000,'charged_cents',200000));
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_new_game(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'success' <> 'true' THEN RAISE EXCEPTION 'Primera ejecución falló: %', a; END IF;
 PERFORM public.dblink_disconnect('ra');  -- cierre sin COMMIT
 IF EXISTS (SELECT FROM public.pique_restart_settlements WHERE operation_id = op)
   OR (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 1 THEN
   RAISE EXCEPTION 'Transacción abortada dejó efectos'; END IF;
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'success' <> 'true' OR a->>'idempotent' <> 'false' THEN RAISE EXCEPTION 'Reintento: %', a; END IF;
 SELECT r INTO a FROM public.dblink('ra', public.test_settle_sql(op, g, payers)) t(r jsonb);
 IF a->>'idempotent' <> 'true' OR (SELECT count(*) FROM public.ledger WHERE game_id = g) <> 4 THEN
   RAISE EXCEPTION 'Respuesta perdida tras commit duplicó: %', a; END IF;
 PERFORM public.dblink_disconnect('ra');
END $$;
