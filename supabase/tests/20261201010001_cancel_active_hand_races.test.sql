-- PostgreSQL desechable, tras las migraciones, en el clon hand_cancel_races.
-- Nunca en Supabase remoto: dblink necesita commits visibles entre conexiones.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'hand_cancel_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado hand_cancel_races'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE SCHEMA race_test;
CREATE TABLE race_test.ids AS SELECT gen_random_uuid() a, gen_random_uuid() b, gen_random_uuid() t;
GRANT USAGE ON SCHEMA race_test TO service_role;
GRANT SELECT ON race_test.ids TO service_role;
DO $$ DECLARE i race_test.ids%ROWTYPE; u uuid; BEGIN
  SELECT * INTO STRICT i FROM race_test.ids;
  FOREACH u IN ARRAY ARRAY[i.a, i.b] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, u::text || '@race.invalid');
    INSERT INTO public.profiles(id, username) VALUES (u, 'race_' || left(u::text, 8));
    IF public.process_ledger_entry(u, 1000000, 'deposit', 'credit')->>'success' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Depósito inicial falló'; END IF;
  END LOOP;
  INSERT INTO public.tables(id, name, game_type, table_category, max_players) VALUES (i.t, 'Carreras', 'primera', 'custom', 3);
END $$;

-- Movimiento de mesa que devuelve {"blocked":true} si el guard lo rechaza.
CREATE FUNCTION race_test.move(kind text, who uuid, g uuid, ref text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE i race_test.ids%ROWTYPE;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids;
  IF kind = 'award' THEN
    RETURN public.award_pot(who, 9500, 500, g, i.t, jsonb_build_object('operation_id', ref));
  END IF;
  RETURN public.process_ledger_entry(who, 10000, kind, CASE WHEN kind = 'bet' THEN 'debit' ELSE 'credit' END,
    g, i.t, kind, ref, NULL, NULL, '{}'::jsonb);
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN jsonb_build_object('blocked', true);
END $$;

CREATE FUNCTION race_test.new_game() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE g uuid := gen_random_uuid(); i race_test.ids%ROWTYPE;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids;
  INSERT INTO public.games(id, table_id, status) VALUES (g, i.t, 'in_progress');
  PERFORM public.process_ledger_entry(i.a, 50000, 'bet', 'debit', g, i.t, 'apuesta', 'base-a-' || g, NULL, NULL, '{}');
  RETURN g;
END $$;

-- Partidas confirmadas antes de las carreras: dblink no ve datos sin commit.
CREATE TABLE race_test.games(n int PRIMARY KEY, g uuid NOT NULL);
INSERT INTO race_test.games SELECT n, race_test.new_game() FROM generate_series(1, 5) n;

-- Espera a que `waiter` quede bloqueado por `holder`; falla si termina antes.
CREATE FUNCTION race_test.wait_blocked(conn text, waiter int, holder int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE stop_at timestamptz := clock_timestamp() + interval '3 seconds';
BEGIN
  WHILE NOT holder = ANY(pg_blocking_pids(waiter)) LOOP
    IF extensions.dblink_is_busy(conn) = 0 OR clock_timestamp() > stop_at THEN
      RAISE EXCEPTION 'La sesión % no esperó a la otra', conn; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
END $$;

-- 1. La cancelación está dentro: una apuesta concurrente espera y luego se rechaza.
DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
  i race_test.ids%ROWTYPE; g uuid; c int; l int; r jsonb;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids; SELECT x.g INTO STRICT g FROM race_test.games x WHERE x.n = 1;
  PERFORM extensions.dblink_connect('cancel', conn); PERFORM extensions.dblink_connect('late', conn);
  PERFORM extensions.dblink_exec('cancel', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('late', 'SET ROLE service_role');
  SELECT p INTO c FROM extensions.dblink('cancel', 'SELECT pg_backend_pid()') t(p int);
  SELECT p INTO l FROM extensions.dblink('late', 'SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('cancel', 'BEGIN');
  SELECT x INTO r FROM extensions.dblink('cancel', format('SELECT public.cancel_active_hand(%L, gen_random_uuid(), %L, ''carrera'')', g, i.b)) t(x jsonb);
  IF r->>'status' <> 'cancelled' THEN RAISE EXCEPTION 'No canceló: %', r; END IF;
  PERFORM extensions.dblink_send_query('late', format('SELECT race_test.move(''bet'', %L, %L, ''late-bet'')', i.b, g));
  PERFORM race_test.wait_blocked('late', l, c);
  PERFORM extensions.dblink_exec('cancel', 'COMMIT');
  SELECT x INTO r FROM extensions.dblink_get_result('late') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('late') t(x jsonb);
  IF r IS DISTINCT FROM '{"blocked":true}' THEN RAISE EXCEPTION 'Apuesta tardía aceptada: %', r; END IF;
  IF EXISTS (SELECT FROM public.ledger WHERE game_id = g AND reference_id = 'late-bet') THEN
    RAISE EXCEPTION 'La apuesta tardía quedó en el ledger'; END IF;
  PERFORM extensions.dblink_disconnect('cancel'); PERFORM extensions.dblink_disconnect('late');
END $$;

-- 2. La apuesta está dentro: la cancelación espera y la incluye en la devolución.
DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
  i race_test.ids%ROWTYPE; g uuid; c int; w int; r jsonb;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids; SELECT x.g INTO STRICT g FROM race_test.games x WHERE x.n = 2;
  PERFORM extensions.dblink_connect('writer', conn); PERFORM extensions.dblink_connect('cancel', conn);
  PERFORM extensions.dblink_exec('writer', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('cancel', 'SET ROLE service_role');
  SELECT p INTO w FROM extensions.dblink('writer', 'SELECT pg_backend_pid()') t(p int);
  SELECT p INTO c FROM extensions.dblink('cancel', 'SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('writer', 'BEGIN');
  SELECT x INTO r FROM extensions.dblink('writer', format('SELECT race_test.move(''bet'', %L, %L, ''inside-bet'')', i.b, g)) t(x jsonb);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta previa rechazada: %', r; END IF;
  PERFORM extensions.dblink_send_query('cancel', format('SELECT public.cancel_active_hand(%L, gen_random_uuid(), %L, ''carrera'')', g, i.b));
  PERFORM race_test.wait_blocked('cancel', c, w);
  PERFORM extensions.dblink_exec('writer', 'COMMIT');
  SELECT x INTO r FROM extensions.dblink_get_result('cancel') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('cancel') t(x jsonb);
  IF r->>'status' <> 'cancelled'
     OR (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
        IS DISTINCT FROM jsonb_build_object(i.a::text, 50000, i.b::text, 10000) THEN
    RAISE EXCEPTION 'La cancelación no incluyó la apuesta confirmada: %', r; END IF;
  PERFORM extensions.dblink_disconnect('writer'); PERFORM extensions.dblink_disconnect('cancel');
END $$;

-- 3. Un premio está dentro: la cancelación espera y remite a revisión sin mover dinero.
DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
  i race_test.ids%ROWTYPE; g uuid; c int; w int; r jsonb;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids; SELECT x.g INTO STRICT g FROM race_test.games x WHERE x.n = 3;
  PERFORM extensions.dblink_connect('award', conn); PERFORM extensions.dblink_connect('cancel', conn);
  PERFORM extensions.dblink_exec('award', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('cancel', 'SET ROLE service_role');
  SELECT p INTO w FROM extensions.dblink('award', 'SELECT pg_backend_pid()') t(p int);
  SELECT p INTO c FROM extensions.dblink('cancel', 'SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('award', 'BEGIN');
  SELECT x INTO r FROM extensions.dblink('award', format('SELECT race_test.move(''award'', %L, %L, ''inside-award'')', i.a, g)) t(x jsonb);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio previo rechazado: %', r; END IF;
  PERFORM extensions.dblink_send_query('cancel', format('SELECT public.cancel_active_hand(%L, gen_random_uuid(), %L, ''carrera'')', g, i.b));
  PERFORM race_test.wait_blocked('cancel', c, w);
  PERFORM extensions.dblink_exec('award', 'COMMIT');
  SELECT x INTO r FROM extensions.dblink_get_result('cancel') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('cancel') t(x jsonb);
  IF r IS DISTINCT FROM '{"status":"manual_review","reason":"pot_already_paid"}'::jsonb
     OR EXISTS (SELECT FROM public.ledger WHERE game_id = g AND type = 'refund') THEN
    RAISE EXCEPTION 'Premio concurrente no remitió a revisión: %', r; END IF;
  PERFORM extensions.dblink_disconnect('award'); PERFORM extensions.dblink_disconnect('cancel');
END $$;

-- 4. Un premio llega después de la cancelación: el guard lo rechaza.
DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
  i race_test.ids%ROWTYPE; g uuid; c int; w int; r jsonb;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids; SELECT x.g INTO STRICT g FROM race_test.games x WHERE x.n = 4;
  PERFORM extensions.dblink_connect('cancel', conn); PERFORM extensions.dblink_connect('award', conn);
  PERFORM extensions.dblink_exec('cancel', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('award', 'SET ROLE service_role');
  SELECT p INTO c FROM extensions.dblink('cancel', 'SELECT pg_backend_pid()') t(p int);
  SELECT p INTO w FROM extensions.dblink('award', 'SELECT pg_backend_pid()') t(p int);
  PERFORM extensions.dblink_exec('cancel', 'BEGIN');
  PERFORM * FROM extensions.dblink('cancel', format('SELECT public.cancel_active_hand(%L, gen_random_uuid(), %L, ''carrera'')', g, i.b)) t(x jsonb);
  PERFORM extensions.dblink_send_query('award', format('SELECT race_test.move(''award'', %L, %L, ''late-award'')', i.a, g));
  PERFORM race_test.wait_blocked('award', w, c);
  PERFORM extensions.dblink_exec('cancel', 'COMMIT');
  SELECT x INTO r FROM extensions.dblink_get_result('award') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('award') t(x jsonb);
  IF r->>'success' = 'true' OR EXISTS (SELECT FROM public.ledger WHERE game_id = g AND type = 'win') THEN
    RAISE EXCEPTION 'Premio tardío pagado: %', r; END IF;
  PERFORM extensions.dblink_disconnect('cancel'); PERFORM extensions.dblink_disconnect('award');
END $$;
-- 5. El reintento del débito de PIQUE solo reconoce el asiento confirmado;
--    incluso al cancelar luego la mano solo hay un aporte a devolver.
DO $$ DECLARE
  conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
  i race_test.ids%ROWTYPE; g uuid; w int; p int; sql text; ref text;
  original jsonb; retry jsonb; cancelled jsonb; balance_before bigint;
BEGIN
  SELECT * INTO STRICT i FROM race_test.ids; SELECT x.g INTO STRICT g FROM race_test.games x WHERE x.n = 5;
  SELECT balance_cents INTO STRICT balance_before FROM public.wallets WHERE user_id=i.b;
  ref := 'pique:' || g || ':1:bet';
  sql := format('SELECT public.process_ledger_entry(%L,500000,''bet'',''debit'',%L,NULL,''Apuesta en mesa (PIQUE)'',%L,NULL,NULL,''{"phase":"PIQUE"}'')', i.b, g, ref);
  PERFORM extensions.dblink_connect('writer', conn); PERFORM extensions.dblink_connect('retry', conn);
  PERFORM extensions.dblink_exec('writer', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('retry', 'SET ROLE service_role');
  SELECT pid INTO w FROM extensions.dblink('writer', 'SELECT pg_backend_pid()') t(pid int);
  SELECT pid INTO p FROM extensions.dblink('retry', 'SELECT pg_backend_pid()') t(pid int);
  PERFORM extensions.dblink_exec('writer', 'BEGIN');
  SELECT x INTO STRICT original FROM extensions.dblink('writer', sql) t(x jsonb);
  PERFORM extensions.dblink_send_query('retry', sql);
  PERFORM race_test.wait_blocked('retry', p, w);
  PERFORM extensions.dblink_exec('writer', 'COMMIT');
  SELECT x INTO STRICT retry FROM extensions.dblink_get_result('retry') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('retry') t(x jsonb);
  IF original->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
    OR retry->>'ledger_id' IS DISTINCT FROM original->>'ledger_id'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND user_id=i.b AND reference_id=ref) <> 1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.b) IS DISTINCT FROM balance_before - 500000 THEN
    RAISE EXCEPTION 'Débito repetido no conservó recibo/saldo: %, %', original, retry; END IF;
  cancelled := public.cancel_active_hand(g, gen_random_uuid(), i.b, 'carrera de PIQUE');
  IF cancelled->>'status' IS DISTINCT FROM 'cancelled'
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=i.b) IS DISTINCT FROM balance_before THEN
    RAISE EXCEPTION 'La cancelación no devolvió exactamente un aporte: %', cancelled; END IF;
  PERFORM extensions.dblink_disconnect('writer'); PERFORM extensions.dblink_disconnect('retry');
END $$;
\echo OK cancel_active_hand_races
