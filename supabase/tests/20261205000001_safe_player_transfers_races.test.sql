-- PostgreSQL desechable, tras las migraciones, en el clon transfers_races (rehearse.py).
-- Nunca en Supabase remoto: dblink necesita commits visibles entre conexiones.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'transfers_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado transfers_races'; END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE SCHEMA race_tx;
CREATE TABLE race_tx.ids AS SELECT gen_random_uuid() a, gen_random_uuid() b, gen_random_uuid() c, gen_random_uuid() d;
GRANT USAGE ON SCHEMA race_tx TO service_role;
GRANT SELECT ON race_tx.ids TO service_role;
UPDATE public.feature_flags SET enabled = true WHERE key = 'transfers_enabled';
DO $$ DECLARE i race_tx.ids%ROWTYPE; u uuid; BEGIN
  SELECT * INTO STRICT i FROM race_tx.ids;
  FOREACH u IN ARRAY ARRAY[i.a, i.b, i.c, i.d] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, u::text || '@race.invalid');
    INSERT INTO public.profiles(id, username) VALUES (u, 'rtx_' || left(u::text, 8));
    IF public.process_ledger_entry(u, CASE WHEN u = i.c THEN 2000000 ELSE 10000000 END, 'deposit', 'credit')->>'success'
       IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Depósito inicial falló'; END IF;
    INSERT INTO public.table_seats(user_id, room_id) VALUES (u, 'sala-' || left(u::text, 8));
  END LOOP;
END $$;

CREATE FUNCTION race_tx.send(op uuid, s uuid, r uuid, amount bigint) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT public.transfer_from_table(%L, %L, %L, %L, %s)', op, s, 'sala-' || left(s::text, 8), r, amount)
$$;

-- Espera a que `waiter` quede bloqueado por `holder`; falla si termina antes.
CREATE FUNCTION race_tx.wait_blocked(conn text, waiter int, holder int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE stop_at timestamptz := clock_timestamp() + interval '3 seconds';
BEGIN
  WHILE NOT holder = ANY(pg_blocking_pids(waiter)) LOOP
    IF extensions.dblink_is_busy(conn) = 0 OR clock_timestamp() > stop_at THEN
      RAISE EXCEPTION 'La sesión % no esperó a la otra', conn; END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
END $$;

-- Abre dos conexiones como service_role y devuelve sus pid.
CREATE FUNCTION race_tx.open(OUT p1 int, OUT p2 int) LANGUAGE plpgsql AS $$
DECLARE conn text := format('host=%s port=%s dbname=%s', current_setting('unix_socket_directories'), current_setting('port'), current_database());
BEGIN
  PERFORM extensions.dblink_connect('one', conn); PERFORM extensions.dblink_connect('two', conn);
  PERFORM extensions.dblink_exec('one', 'SET ROLE service_role'); PERFORM extensions.dblink_exec('two', 'SET ROLE service_role');
  SELECT p INTO p1 FROM extensions.dblink('one', 'SELECT pg_backend_pid()') t(p int);
  SELECT p INTO p2 FROM extensions.dblink('two', 'SELECT pg_backend_pid()') t(p int);
END $$;

CREATE FUNCTION race_tx.close() RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  PERFORM extensions.dblink_disconnect('one'); PERFORM extensions.dblink_disconnect('two');
END $$;

-- 1. La misma operación dos veces a la vez: un solo débito, un solo crédito.
DO $$ DECLARE i race_tx.ids%ROWTYPE; p1 int; p2 int; op uuid := gen_random_uuid(); r1 jsonb; r2 jsonb; a0 bigint; BEGIN
  SELECT * INTO STRICT i FROM race_tx.ids; SELECT * INTO p1, p2 FROM race_tx.open();
  SELECT balance_cents INTO a0 FROM public.wallets WHERE user_id = i.a;
  PERFORM extensions.dblink_exec('one', 'BEGIN');
  SELECT x INTO r1 FROM extensions.dblink('one', race_tx.send(op, i.a, i.b, 300000)) t(x jsonb);
  IF r1->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '1: %', r1; END IF;
  PERFORM extensions.dblink_send_query('two', race_tx.send(op, i.a, i.b, 300000));
  PERFORM race_tx.wait_blocked('two', p2, p1);
  PERFORM extensions.dblink_exec('one', 'COMMIT');
  SELECT x INTO r2 FROM extensions.dblink_get_result('two') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('two') t(x jsonb);
  IF r2->>'success' IS DISTINCT FROM 'true' OR NOT (r2->>'idempotent')::boolean THEN RAISE EXCEPTION '1 reintento: %', r2; END IF;
  IF r1->>'display_reference' IS DISTINCT FROM 'TRF-1' OR r2->>'display_reference' IS DISTINCT FROM r1->>'display_reference'
    OR (SELECT count(*) FROM public.tracking_references WHERE kind='transfer' AND source_id=op::text) <> 1
    THEN RAISE EXCEPTION 'Dos recibos para la misma transferencia'; END IF;
  IF (SELECT count(*) FROM public.ledger WHERE reference_id LIKE 'transfer:' || op || ':%') <> 2
     OR (SELECT count(*) FROM public.player_transfers WHERE operation_id = op) <> 1
     OR (SELECT balance_cents FROM public.wallets WHERE user_id = i.a) <> a0 - 300000 THEN
    RAISE EXCEPTION '1: efecto duplicado'; END IF;
  PERFORM race_tx.close();
END $$;

-- 2. A→B y B→A a la vez: las dos terminan, sin deadlock, y el total se conserva.
DO $$ DECLARE i race_tx.ids%ROWTYPE; p1 int; p2 int; r1 jsonb; r2 jsonb; total0 bigint; BEGIN
  SELECT * INTO STRICT i FROM race_tx.ids; SELECT * INTO p1, p2 FROM race_tx.open();
  SELECT sum(balance_cents) INTO total0 FROM public.wallets WHERE user_id IN (i.a, i.b);
  PERFORM extensions.dblink_exec('one', 'BEGIN');
  SELECT x INTO r1 FROM extensions.dblink('one', race_tx.send(gen_random_uuid(), i.a, i.b, 100000)) t(x jsonb);
  IF r1->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '2 A→B: %', r1; END IF;
  PERFORM extensions.dblink_send_query('two', race_tx.send(gen_random_uuid(), i.b, i.a, 200000));
  PERFORM race_tx.wait_blocked('two', p2, p1);
  PERFORM extensions.dblink_exec('one', 'COMMIT');
  SELECT x INTO r2 FROM extensions.dblink_get_result('two') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('two') t(x jsonb);
  IF r2->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '2 B→A: %', r2; END IF;
  IF (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (i.a, i.b)) <> total0 THEN
    RAISE EXCEPTION '2: el total cambió'; END IF;
  PERFORM race_tx.close();
END $$;

-- 3. Dos débitos concurrentes que juntos superan el saldo: uno pasa, el otro no.
DO $$ DECLARE i race_tx.ids%ROWTYPE; p1 int; p2 int; r1 jsonb; r2 jsonb; op2 uuid := gen_random_uuid(); BEGIN
  SELECT * INTO STRICT i FROM race_tx.ids; SELECT * INTO p1, p2 FROM race_tx.open();
  PERFORM extensions.dblink_exec('one', 'BEGIN');
  SELECT x INTO r1 FROM extensions.dblink('one', race_tx.send(gen_random_uuid(), i.c, i.d, 1500000)) t(x jsonb);
  IF r1->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '3 primero: %', r1; END IF;
  PERFORM extensions.dblink_send_query('two', race_tx.send(op2, i.c, i.a, 1500000));
  PERFORM race_tx.wait_blocked('two', p2, p1);
  PERFORM extensions.dblink_exec('one', 'COMMIT');
  SELECT x INTO r2 FROM extensions.dblink_get_result('two') t(x jsonb);
  PERFORM * FROM extensions.dblink_get_result('two') t(x jsonb);
  IF r2->>'error' IS DISTINCT FROM 'Saldo insuficiente' THEN RAISE EXCEPTION '3 segundo: %', r2; END IF;
  IF (SELECT balance_cents FROM public.wallets WHERE user_id = i.c) <> 500000
     OR EXISTS (SELECT FROM public.ledger WHERE reference_id LIKE 'transfer:' || op2 || ':%') THEN
    RAISE EXCEPTION '3: saldo negativo o asiento huérfano'; END IF;
  PERFORM race_tx.close();
END $$;

-- 4. Conciliación final de las cuentas de la carrera.
DO $$ DECLARE i race_tx.ids%ROWTYPE; BEGIN
  SELECT * INTO STRICT i FROM race_tx.ids;
  IF EXISTS (
    SELECT 1 FROM public.wallets w WHERE w.user_id IN (i.a, i.b, i.c, i.d)
      AND w.balance_cents <> (SELECT balance_after_cents FROM public.ledger l WHERE l.user_id = w.user_id ORDER BY sequence DESC LIMIT 1)
  ) OR (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (i.a, i.b, i.c, i.d)) <> 3 * 10000000 + 2000000 THEN
    RAISE EXCEPTION '4: conciliación descuadrada'; END IF;
END $$;
