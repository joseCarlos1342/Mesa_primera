-- PostgreSQL desechable, tras las migraciones. Todo se deshace con ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE ids AS SELECT gen_random_uuid() a, gen_random_uuid() b, gen_random_uuid() c,
  gen_random_uuid() t, gen_random_uuid() g, gen_random_uuid() paid, gen_random_uuid() neg,
  gen_random_uuid() idle, gen_random_uuid() op;
GRANT SELECT ON ids TO service_role;
DO $$ DECLARE i record; u uuid; BEGIN
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.a, i.b, i.c] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, u::text || '@test.invalid');
    INSERT INTO public.profiles(id, username) VALUES (u, 'cancel_' || left(u::text, 8));
    IF public.process_ledger_entry(u, 1000000, 'deposit', 'credit')->>'success' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Depósito inicial falló'; END IF;
  END LOOP;
  INSERT INTO public.tables(id, name, game_type, table_category, max_players) VALUES (i.t, 'Sintética', 'primera', 'custom', 3);
  INSERT INTO public.games(id, table_id, status) VALUES (i.g, i.t, 'in_progress'), (i.paid, i.t, 'in_progress'),
    (i.neg, i.t, 'in_progress'), (i.idle, i.t, 'waiting');
END $$;

SET LOCAL ROLE service_role;
DO $$ DECLARE i record; r jsonb; again jsonb; bal jsonb; BEGIN
  SELECT * INTO STRICT i FROM ids;
  IF has_function_privilege('authenticated', 'public.cancel_active_hand(uuid,uuid,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.cancel_active_hand(uuid,uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cancel_active_hand expuesta a clientes'; END IF;

  -- Mano en curso: A y B apuestan, C paga banda a A, A recibe banda y una devolución parcial previa.
  PERFORM public.process_ledger_entry(i.a, 50000, 'bet', 'debit', i.g, i.t, 'apuesta', 'bet-a-1', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.a, 30000, 'bet', 'debit', i.g, i.t, 'apuesta', 'bet-a-2', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 50000, 'bet', 'debit', i.g, i.t, 'apuesta', 'bet-b-1', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.a, 10000, 'refund', 'credit', i.g, i.t, 'dev', 'refund-a-1', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.c, 20000, 'bet', 'debit', i.g, i.t, 'banda', 'banda-c', i.a, NULL, '{"reason":"banda"}');
  PERFORM public.process_ledger_entry(i.a, 20000, 'win', 'credit', i.g, i.t, 'banda', 'banda-a', NULL, NULL, '{"reason":"banda_payout"}');

  r := public.cancel_active_hand(i.g, i.op, i.b, 'Expulsión administrativa');
  IF r->>'status' <> 'cancelled' THEN RAISE EXCEPTION 'No canceló: %', r; END IF;
  -- A: 80.000 apostados - 10.000 ya devueltos = 70.000. B: 50.000. C: banda, no se devuelve.
  IF (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
     IS DISTINCT FROM jsonb_build_object(i.a::text, 70000, i.b::text, 50000) THEN
    RAISE EXCEPTION 'Devoluciones incorrectas: %', r->'refunds'; END IF;
  SELECT jsonb_object_agg(user_id::text, balance_after_cents) INTO bal FROM (
    SELECT DISTINCT ON (user_id) user_id, balance_after_cents FROM public.ledger
    WHERE user_id IN (i.a, i.b, i.c) ORDER BY user_id, sequence DESC) s;
  IF bal IS DISTINCT FROM jsonb_build_object(i.a::text, 1000000 + 20000, i.b::text, 1000000, i.c::text, 1000000 - 20000) THEN
    RAISE EXCEPTION 'Saldos tras cancelar: %', bal; END IF;
  IF (SELECT status FROM public.games WHERE id = i.g) <> 'finished' THEN RAISE EXCEPTION 'La partida sigue abierta'; END IF;
  -- Saldos vigentes devueltos para sincronizar el motor.
  IF (SELECT jsonb_object_agg(x->>'user_id', (x->>'balance_cents')::bigint) FROM jsonb_array_elements(r->'balances') x)
     IS DISTINCT FROM bal THEN RAISE EXCEPTION 'Saldos del recibo: %', r->'balances'; END IF;

  -- Reintento: mismo recibo, sin nuevos movimientos.
  IF public.cancel_active_hand(i.g, i.op, NULL, 'Expulsión administrativa')->>'reason' IS DISTINCT FROM 'operation_conflict'
     OR public.cancel_active_hand(i.g, i.op, i.b, 'Otra causa')->>'reason' IS DISTINCT FROM 'operation_conflict'
     OR public.cancel_active_hand(i.g, gen_random_uuid(), i.b, 'Expulsión administrativa')->>'reason' IS DISTINCT FROM 'operation_conflict'
     THEN RAISE EXCEPTION 'Se mezclaron órdenes de cancelación'; END IF;
  again := public.cancel_active_hand(i.g, i.op, i.b, 'Expulsión administrativa');
  IF again->>'status' IS DISTINCT FROM 'cancelled' OR again->'refunds' IS DISTINCT FROM r->'refunds'
     OR (again->>'operation_id')::uuid IS DISTINCT FROM i.op OR again->>'idempotent' IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM public.ledger WHERE game_id = i.g AND reference_id LIKE 'hand-cancel:%') <> 2 THEN
    RAISE EXCEPTION 'Reintento no idempotente: %', again; END IF;

  -- Movimiento tardío de la partida cancelada: rechazado por el guard.
  BEGIN
    PERFORM public.process_ledger_entry(i.a, 1000, 'bet', 'debit', i.g, i.t, 'tarde', 'late-bet', NULL, NULL, '{}');
    RAISE EXCEPTION 'Apuesta tardía aceptada';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  -- La deuda de banda de esa partida sigue siendo cobrable después.
  IF public.process_ledger_entry(i.c, 5000, 'bet', 'debit', i.g, NULL, 'Banda pendiente cobrada', 'debt-c',
       i.a, NULL, '{"reason":"banda_pending"}')->>'success' IS DISTINCT FROM 'true'
     OR public.process_ledger_entry(i.a, 5000, 'win', 'credit', i.g, NULL, 'Banda pendiente recibida', 'debt-a',
       i.c, NULL, '{"reason":"banda_pending_payout","rake":0}')->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Deuda de banda bloqueada tras cancelar'; END IF;

  -- Pozo ya pagado: no mueve dinero y remite a revisión.
  PERFORM public.process_ledger_entry(i.a, 40000, 'bet', 'debit', i.paid, i.t, 'apuesta', 'paid-bet-a', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 38000, 'win', 'credit', i.paid, i.t, 'premio', 'paid-win-b', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.paid, gen_random_uuid(), i.a, 'Expulsión administrativa');
  IF r IS DISTINCT FROM '{"status":"manual_review","reason":"pot_already_paid"}'::jsonb
     OR EXISTS (SELECT FROM public.ledger WHERE game_id = i.paid AND type = 'refund')
     OR (SELECT status FROM public.games WHERE id = i.paid) <> 'in_progress' THEN
    RAISE EXCEPTION 'Pozo pagado no remitió a revisión: %', r; END IF;

  -- Un neto negativo se detecta antes de cualquier escritura.
  PERFORM public.process_ledger_entry(i.a, 1000, 'bet', 'debit', i.neg, i.t, 'apuesta', 'neg-bet-a', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 500, 'refund', 'credit', i.neg, i.t, 'dev', 'neg-refund-b', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.c, 500, 'refund', 'credit', i.neg, i.t, 'dev', 'neg-refund-c', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.neg, gen_random_uuid(), i.a, 'Expulsión administrativa');
  IF r IS DISTINCT FROM '{"status":"manual_review","reason":"contribution_not_verifiable"}'::jsonb
     OR EXISTS (SELECT FROM public.ledger WHERE game_id = i.neg AND reference_id LIKE 'hand-cancel:%')
     OR (SELECT status FROM public.games WHERE id = i.neg) <> 'in_progress' THEN
    RAISE EXCEPTION 'Neto negativo movió dinero: %', r; END IF;

  IF public.cancel_active_hand(i.idle, gen_random_uuid(), NULL, 'x')->>'reason' <> 'game_not_in_progress' THEN
    RAISE EXCEPTION 'Partida no iniciada aceptada'; END IF;

  -- Entradas inválidas.
  IF public.cancel_active_hand(i.paid, NULL, NULL, 'x')->>'reason' <> 'invalid_payload'
     OR public.cancel_active_hand(gen_random_uuid(), gen_random_uuid(), NULL, 'x')->>'reason' <> 'game_not_found' THEN
    RAISE EXCEPTION 'Validación de entrada'; END IF;
END $$;
RESET ROLE;

-- La tabla de cancelaciones es de solo inserción y no es legible por clientes.
DO $$ DECLARE i record; BEGIN
  SELECT * INTO STRICT i FROM ids;
  IF EXISTS (SELECT FROM public.game_hand_cancellations WHERE game_id = i.paid)
     OR (SELECT count(*) FROM public.game_hand_cancellations WHERE game_id = i.g) <> 1 THEN
    RAISE EXCEPTION 'Registro de cancelaciones incorrecto'; END IF;
  IF has_table_privilege('authenticated', 'public.game_hand_cancellations', 'SELECT')
     OR has_table_privilege('service_role', 'public.game_hand_cancellations', 'SELECT') THEN
    RAISE EXCEPTION 'Cancelaciones legibles'; END IF;
  BEGIN
    UPDATE public.game_hand_cancellations SET reason = 'x';
    RAISE EXCEPTION 'UPDATE permitido';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
ROLLBACK;
\echo OK cancel_active_hand
