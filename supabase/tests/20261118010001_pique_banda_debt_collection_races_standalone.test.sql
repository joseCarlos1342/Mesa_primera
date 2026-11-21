-- Solo base desechable vacía; nunca remoto. Requiere dblink y
-- mesa_test.connection_string apuntando a esta misma base (ver sqltest).
-- Carreras reales entre dos sesiones sobre collect_pique_banda_debts.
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
\ir ../migrations/20261118010000_pique_banda_debt_collection.sql

INSERT INTO public.tables VALUES ('00000000-0000-0000-0000-000000000001');
INSERT INTO public.profiles(id) VALUES
 ('00000000-0000-0000-0000-000000000201'),
 ('00000000-0000-0000-0000-000000000202'),
 ('00000000-0000-0000-0000-000000000203');
SELECT public.process_ledger_entry(u, 10000000, 'deposit', 'credit') FROM (VALUES
 ('00000000-0000-0000-0000-000000000201'::uuid),('00000000-0000-0000-0000-000000000202'::uuid),('00000000-0000-0000-0000-000000000203'::uuid)) v(u) \g /dev/null


-- Fixture confirmado: P3 debe 500 a P2 y luego recarga 10.000.
CREATE FUNCTION public.test_debt_fixture(g uuid) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE p2 uuid := '00000000-0000-0000-0000-000000000202'; p3 uuid := '00000000-0000-0000-0000-000000000203'; bal bigint;
BEGIN
 INSERT INTO public.games VALUES (g,'00000000-0000-0000-0000-000000000001','in_progress');
 PERFORM public.process_ledger_entry(p2,500000,'bet','debit',g,NULL,'Apuesta en mesa (PIQUE)','pique:'||g||':1:bet',NULL,NULL,'{}'::jsonb);
 SELECT balance_cents INTO bal FROM public.wallets WHERE user_id=p3;
 PERFORM public.settle_pique_restart(gen_random_uuid(),g,1,p2,500000,jsonb_build_array(
   jsonb_build_object('user_id',p3,'owed_cents',bal+50000,'charged_cents',bal)),NULL);
 PERFORM public.process_ledger_entry(p3,1000000,'deposit','credit');
END $f$;

-- Carrera 1: dos cobros simultáneos con operaciones distintas → una sola deuda cobrada.
DO $$
DECLARE g uuid := gen_random_uuid(); a jsonb; b jsonb; p3 uuid := '00000000-0000-0000-0000-000000000203';
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_debt_fixture(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', format('SELECT public.collect_pique_banda_debts(%L,%L)', p3, gen_random_uuid())) t(r jsonb);
 PERFORM public.dblink_send_query('rb', format('SELECT public.collect_pique_banda_debts(%L,%L)', p3, gen_random_uuid()));
 PERFORM pg_sleep(0.3);
 IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'El segundo cobro no esperó'; END IF;
 PERFORM public.dblink_exec('ra', 'COMMIT');
 SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
 PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
 IF a->>'success' IS DISTINCT FROM 'true' OR b->>'success' IS DISTINCT FROM 'true'
   OR jsonb_array_length(a->'collected') IS DISTINCT FROM 1 OR jsonb_array_length(b->'collected') IS DISTINCT FROM 0
   OR (b->>'remaining_cents')::int IS DISTINCT FROM 0 THEN
   RAISE EXCEPTION 'Carrera de cobro: %, %', a, b; END IF;
 IF (SELECT count(*) FROM public.pique_banda_debt_collections)<>1
   OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND reference_id LIKE 'pique-debt:%')<>2 THEN
   RAISE EXCEPTION 'Deuda cobrada dos veces'; END IF;
 PERFORM public.dblink_disconnect('ra'); PERFORM public.dblink_disconnect('rb');
END $$;

-- Carrera 2: apuesta que deja sin saldo mientras se cobra → nunca descubierto.
DO $$
DECLARE g uuid := gen_random_uuid(); other uuid := gen_random_uuid(); a jsonb; b jsonb; bal bigint;
 p3 uuid := '00000000-0000-0000-0000-000000000203';
BEGIN
 PERFORM public.dblink_connect('ra', current_setting('mesa_test.connection_string'));
 PERFORM public.dblink_connect('rb', current_setting('mesa_test.connection_string'));
 PERFORM * FROM public.dblink('ra', format('SELECT public.test_debt_fixture(%L)', g)) t(x text);
 PERFORM public.dblink_exec('ra', format('INSERT INTO public.games VALUES (%L,''00000000-0000-0000-0000-000000000001'',''in_progress'')', other));
 SELECT balance_cents INTO bal FROM public.wallets WHERE user_id = p3;
 PERFORM public.dblink_exec('ra', 'BEGIN');
 SELECT r INTO a FROM public.dblink('ra', format('SELECT public.collect_pique_banda_debts(%L,%L)', p3, gen_random_uuid())) t(r jsonb);
 PERFORM public.dblink_send_query('rb', format(
   'SELECT public.process_ledger_entry(%L,%s,''bet'',''debit'',%L,NULL,''otra'',''race-debt-bet'',NULL,NULL,''{}''::jsonb)', p3, bal, other));
 PERFORM pg_sleep(0.3);
 IF public.dblink_is_busy('rb') <> 1 THEN RAISE EXCEPTION 'La apuesta no esperó'; END IF;
 PERFORM public.dblink_exec('ra', 'COMMIT');
 SELECT r INTO b FROM public.dblink_get_result('rb') t(r jsonb);
 PERFORM * FROM public.dblink_get_result('rb') t(r jsonb);
 IF a->>'success' IS DISTINCT FROM 'true' OR jsonb_array_length(a->'collected') IS DISTINCT FROM 1
   OR b->>'error' IS DISTINCT FROM 'Saldo insuficiente' THEN
   RAISE EXCEPTION 'Carrera saldo: %, %', a, b; END IF;
 IF EXISTS (SELECT FROM public.wallets WHERE balance_cents < 0)
   OR (SELECT sum(balance_cents) FROM public.wallets) <> (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger) THEN
   RAISE EXCEPTION 'Descubierto o divergencia'; END IF;
 PERFORM public.dblink_disconnect('ra'); PERFORM public.dblink_disconnect('rb');
END $$;
