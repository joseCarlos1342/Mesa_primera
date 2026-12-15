-- PostgreSQL desechable, tras las migraciones, en el clon transfers_test (rehearse.py).
-- Nunca en Supabase remoto.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'transfers_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado transfers_test'; END IF;
END $$;

-- El bootstrap sintético no da USAGE en auth; Supabase sí (lo usa la política RLS).
GRANT USAGE ON SCHEMA auth TO authenticated;

-- Un volcado de estructura posterior al 5 de diciembre omite esta fila.
INSERT INTO public.feature_flags (key, enabled) VALUES ('transfers_enabled', false)
ON CONFLICT (key) DO NOTHING;

CREATE SCHEMA tt;
CREATE TABLE tt.u(name text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO tt.u(name) VALUES ('a'), ('b'), ('c'), ('d'), ('e');
CREATE FUNCTION tt.id(n text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM tt.u WHERE name = n $$;
CREATE FUNCTION tt.balance(n text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT balance_cents FROM public.wallets WHERE user_id = tt.id(n) $$;
CREATE FUNCTION tt.ledger_rows(op uuid) RETURNS int LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM public.ledger WHERE reference_id LIKE 'transfer:' || op || ':%' $$;
-- Llama a la RPC de Billetera como un jugador autenticado.
CREATE FUNCTION tt.as_wallet(who text, op uuid, recipient text, amount bigint) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', tt.id(who), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.transfer_from_wallet(op, tt.id(recipient), amount);
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN r;
END $$;
GRANT USAGE ON SCHEMA tt TO authenticated, service_role;
GRANT SELECT ON tt.u TO authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA tt TO authenticated, service_role;

DO $$ DECLARE n text; BEGIN
  FOR n IN SELECT name FROM tt.u LOOP
    INSERT INTO auth.users(id, email) VALUES (tt.id(n), n || '@transfer.invalid');
    INSERT INTO public.profiles(id, username) VALUES (tt.id(n), 'tt_' || n);
    IF public.process_ledger_entry(tt.id(n), CASE WHEN n = 'e' THEN 300000 ELSE 200000000 END, 'deposit', 'credit')->>'success' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Depósito inicial falló'; END IF;
  END LOOP;
END $$;

-- 1. Interruptor apagado: no se escribe nada.
DO $$ DECLARE r jsonb; op uuid := gen_random_uuid(); BEGIN
  r := tt.as_wallet('a', op, 'b', 100000);
  IF r->>'error' IS DISTINCT FROM 'Transferencias temporalmente deshabilitadas' THEN RAISE EXCEPTION '1: %', r; END IF;
  IF tt.ledger_rows(op) <> 0 OR EXISTS (SELECT FROM public.player_transfers) THEN RAISE EXCEPTION '1: escribió'; END IF;
END $$;

-- 2. Lista de cuentas permitidas: solo 'a' puede.
UPDATE public.feature_flags SET allowed_user_ids = ARRAY[tt.id('a')] WHERE key = 'transfers_enabled';
DO $$ DECLARE r jsonb; BEGIN
  r := tt.as_wallet('b', gen_random_uuid(), 'a', 100000);
  IF r->>'error' IS DISTINCT FROM 'Transferencias temporalmente deshabilitadas' THEN RAISE EXCEPTION '2b: %', r; END IF;
  r := tt.as_wallet('a', gen_random_uuid(), 'b', 100000);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '2a: %', r; END IF;
END $$;
UPDATE public.feature_flags SET enabled = true, allowed_user_ids = '{}' WHERE key = 'transfers_enabled';

-- 3. Caso feliz, reintento idempotente y misma operación con otros datos.
DO $$ DECLARE r jsonb; r2 jsonb; op uuid := gen_random_uuid(); a0 bigint := tt.balance('c'); b0 bigint := tt.balance('d'); BEGIN
  r := tt.as_wallet('c', op, 'd', 500000);
  IF r->>'success' IS DISTINCT FROM 'true' OR (r->>'idempotent')::boolean OR r->>'recipient_name' <> 'tt_d'
     OR (r->>'sender_balance_after')::bigint <> a0 - 500000 THEN RAISE EXCEPTION '3: %', r; END IF;
  IF tt.balance('c') <> a0 - 500000 OR tt.balance('d') <> b0 + 500000 THEN RAISE EXCEPTION '3: saldos'; END IF;
  IF tt.ledger_rows(op) <> 2 THEN RAISE EXCEPTION '3: asientos'; END IF;
  r2 := tt.as_wallet('c', op, 'd', 500000);
  IF r2->>'success' IS DISTINCT FROM 'true' OR NOT (r2->>'idempotent')::boolean
     OR r2->>'sender_balance_after' <> r->>'sender_balance_after' THEN RAISE EXCEPTION '3 reintento: %', r2; END IF;
  IF tt.ledger_rows(op) <> 2 OR tt.balance('c') <> a0 - 500000 THEN RAISE EXCEPTION '3: el reintento escribió'; END IF;
  IF (SELECT count(*) FROM public.notifications n JOIN public.notification_outbox o ON o.notification_id=n.id
      WHERE n.type='transfer_received' AND n.user_id=tt.id('d') AND o.user_id=n.user_id
        AND n.data='{"url":"/wallet"}'::jsonb) <> 1
    THEN RAISE EXCEPTION '3: aviso de transferencia ausente o duplicado'; END IF;
  r2 := tt.as_wallet('c', op, 'd', 600000);
  IF r2->>'error' IS DISTINCT FROM 'La operación ya existe con otros datos' THEN RAISE EXCEPTION '3 otros datos: %', r2; END IF;
  r2 := tt.as_wallet('e', op, 'd', 500000);
  IF r2->>'error' IS DISTINCT FROM 'La operación ya existe con otros datos' THEN RAISE EXCEPTION '3 otro emisor: %', r2; END IF;
END $$;

-- 4. Validaciones de negocio sin escrituras.
DO $$ DECLARE r jsonb; op uuid; bad text; amt bigint; BEGIN
  FOREACH amt IN ARRAY ARRAY[50000::bigint, 150000, 50100000] LOOP
    op := gen_random_uuid(); r := tt.as_wallet('a', op, 'b', amt);
    IF NOT r ? 'error' OR tt.ledger_rows(op) <> 0 THEN RAISE EXCEPTION '4 monto %: %', amt, r; END IF;
  END LOOP;
  r := tt.as_wallet('a', gen_random_uuid(), 'a', 100000);
  IF r->>'error' IS DISTINCT FROM 'No puedes transferirte a ti mismo' THEN RAISE EXCEPTION '4 mismo: %', r; END IF;
  r := public.transfer_from_wallet(gen_random_uuid(), tt.id('b'), 100000);
  IF r->>'error' IS DISTINCT FROM 'No autenticado' THEN RAISE EXCEPTION '4 sin auth: %', r; END IF;
  op := gen_random_uuid(); r := tt.as_wallet('e', op, 'a', 500000);
  IF r->>'success' IS NOT DISTINCT FROM 'true' THEN RAISE EXCEPTION '4: saldo insuficiente aceptado'; END IF;
  IF r->>'error' IS DISTINCT FROM 'Saldo insuficiente' OR tt.ledger_rows(op) <> 0 THEN RAISE EXCEPTION '4 saldo: %', r; END IF;
END $$;

-- 5. Receptor suspendido y emisor suspendido.
UPDATE public.profiles SET is_banned = true WHERE id = tt.id('e');
DO $$ DECLARE r jsonb; BEGIN
  r := tt.as_wallet('a', gen_random_uuid(), 'e', 100000);
  IF r->>'error' IS DISTINCT FROM 'Ese jugador no puede recibir transferencias' THEN RAISE EXCEPTION '5r: %', r; END IF;
  r := tt.as_wallet('e', gen_random_uuid(), 'a', 100000);
  IF r->>'error' IS DISTINCT FROM 'Tu cuenta no puede transferir en este momento' THEN RAISE EXCEPTION '5e: %', r; END IF;
END $$;
UPDATE public.profiles SET is_banned = false WHERE id = tt.id('e');

-- 6. Fallo después del débito: el crédito falla y no queda ningún asiento.
CREATE FUNCTION tt.fail_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.type = 'transfer' AND NEW.direction = 'credit' AND NEW.user_id = tt.id('b') THEN
    RAISE EXCEPTION 'Fallo simulado del crédito' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tt_fail_credit BEFORE INSERT ON public.ledger FOR EACH ROW EXECUTE FUNCTION tt.fail_credit();
DO $$ DECLARE r jsonb; op uuid := gen_random_uuid(); a0 bigint := tt.balance('a'); b0 bigint := tt.balance('b'); BEGIN
  r := tt.as_wallet('a', op, 'b', 100000);
  IF r->>'error' IS DISTINCT FROM 'Fallo simulado del crédito' THEN RAISE EXCEPTION '6: %', r; END IF;
  IF tt.ledger_rows(op) <> 0 OR tt.balance('a') <> a0 OR tt.balance('b') <> b0
     OR EXISTS (SELECT FROM public.player_transfers WHERE operation_id = op) THEN RAISE EXCEPTION '6: quedó un asiento'; END IF;
END $$;
DROP TRIGGER tt_fail_credit ON public.ledger;

-- 7. Asiento: emisor sentado no puede desde la Billetera; desde la mesa sí, solo en su sala.
INSERT INTO public.table_seats(user_id, room_id) VALUES (tt.id('a'), 'sala-1'), (tt.id('b'), 'sala-1');
DO $$ DECLARE r jsonb; op uuid; BEGIN
  r := tt.as_wallet('a', gen_random_uuid(), 'c', 100000);
  IF r->>'error' IS DISTINCT FROM 'Estás en una mesa: transfiere desde el menú de la mesa' THEN RAISE EXCEPTION '7w: %', r; END IF;
  r := tt.as_wallet('c', gen_random_uuid(), 'a', 100000);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '7 receptor sentado: %', r; END IF;
  SET LOCAL ROLE service_role;
  r := public.transfer_from_table(gen_random_uuid(), tt.id('a'), 'sala-2', tt.id('c'), 100000);
  IF r->>'error' IS DISTINCT FROM 'No tienes asiento activo en esta mesa' THEN RAISE EXCEPTION '7 otra sala: %', r; END IF;
  r := public.transfer_from_table(gen_random_uuid(), tt.id('c'), 'sala-1', tt.id('a'), 100000);
  IF r->>'error' IS DISTINCT FROM 'No tienes asiento activo en esta mesa' THEN RAISE EXCEPTION '7 sin asiento: %', r; END IF;
  -- Compañeros de mesa: se permite y queda la señal anticolusión.
  op := gen_random_uuid();
  r := public.transfer_from_table(op, tt.id('a'), 'sala-1', tt.id('b'), 200000);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '7 mesa: %', r; END IF;
  RESET ROLE;
  IF NOT (SELECT shared_table_recently AND origin = 'table' AND room_id = 'sala-1' FROM public.player_transfers WHERE operation_id = op)
     OR NOT EXISTS (SELECT FROM public.anti_cheat_events WHERE signal_type = 'transfer_shared_table' AND session_id = op::text) THEN
    RAISE EXCEPTION '7: falta la señal anticolusión'; END IF;
END $$;
DELETE FROM public.table_seats WHERE user_id IN (tt.id('a'), tt.id('b'));

-- 8. Límites en 24 h: máximo 10 transferencias y $1.000.000.
DO $$ DECLARE r jsonb; i int; BEGIN
  FOR i IN 1..2 LOOP
    r := tt.as_wallet('d', gen_random_uuid(), 'e', 50000000);
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '8 suma %: %', i, r; END IF;
  END LOOP;
  r := tt.as_wallet('d', gen_random_uuid(), 'e', 100000);
  IF r->>'error' IS DISTINCT FROM 'Superas el máximo de $1.000.000 transferidos en 24 horas' THEN RAISE EXCEPTION '8 suma: %', r; END IF;
  FOR i IN (SELECT count(*) FROM public.player_transfers WHERE sender_id = tt.id('b'))::int + 1 .. 10 LOOP
    r := tt.as_wallet('b', gen_random_uuid(), 'e', 100000);
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION '8 cuenta %: %', i, r; END IF;
  END LOOP;
  r := tt.as_wallet('b', gen_random_uuid(), 'e', 100000);
  IF r->>'error' IS DISTINCT FROM 'Llegaste al máximo de 10 transferencias en 24 horas' THEN RAISE EXCEPTION '8 cuenta: %', r; END IF;
END $$;

-- 9. Permisos, RLS y solo inserción.
DO $$ DECLARE n int; BEGIN
  IF has_function_privilege('anon', 'public.transfer_from_wallet(uuid,uuid,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.transfer_from_table(uuid,uuid,text,uuid,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.transfer_from_table(uuid,uuid,text,uuid,bigint)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.transfer_from_wallet(uuid,uuid,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._transfer_core(uuid,uuid,uuid,bigint,text,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._transfer_core(uuid,uuid,uuid,bigint,text,text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.player_transfers', 'INSERT')
     OR has_table_privilege('authenticated', 'public.feature_flags', 'SELECT')
     OR has_table_privilege('anon', 'public.player_transfers', 'SELECT') THEN
    RAISE EXCEPTION '9: permisos de más'; END IF;
  IF NOT has_function_privilege('authenticated', 'public.transfer_from_wallet(uuid,uuid,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.transfer_from_table(uuid,uuid,text,uuid,bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION '9: faltan permisos'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', tt.id('c'), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM public.player_transfers WHERE sender_id <> tt.id('c') AND recipient_id <> tt.id('c');
  RESET ROLE;
  IF n <> 0 THEN RAISE EXCEPTION '9: RLS deja ver transferencias ajenas'; END IF;
  IF (SELECT count(*) FROM public.player_transfers WHERE tt.id('c') IN (sender_id, recipient_id)) = 0 THEN
    RAISE EXCEPTION '9: faltan datos propios para probar RLS'; END IF;

  BEGIN
    UPDATE public.player_transfers SET amount_cents = amount_cents WHERE true;
    RAISE EXCEPTION '9: UPDATE permitido';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  BEGIN
    DELETE FROM public.player_transfers WHERE true;
    RAISE EXCEPTION '9: DELETE permitido';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;

-- 10. Conciliación: billetera = último saldo del ledger, y el total no cambia.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM tt.u x JOIN public.wallets w ON w.user_id = x.id
    WHERE w.balance_cents <> (SELECT balance_after_cents FROM public.ledger l WHERE l.user_id = x.id ORDER BY sequence DESC LIMIT 1)
  ) THEN RAISE EXCEPTION '10: billetera descuadrada'; END IF;
  IF (SELECT sum(w.balance_cents) FROM public.wallets w JOIN tt.u x ON x.id = w.user_id) <> 4 * 200000000 + 300000 THEN
    RAISE EXCEPTION '10: el total de dinero cambió'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.player_transfers t
    WHERE (SELECT count(*) FROM public.ledger l WHERE l.id IN (t.debit_ledger_id, t.credit_ledger_id)) <> 2
  ) THEN RAISE EXCEPTION '10: transferencia sin sus dos asientos'; END IF;
END $$;
