-- PostgreSQL desechable, tras las migraciones. Todo se deshace con ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE ids AS SELECT gen_random_uuid() a, gen_random_uuid() b, gen_random_uuid() c, gen_random_uuid() t,
  gen_random_uuid() paid, gen_random_uuid() off, gen_random_uuid() both, gen_random_uuid() open, gen_random_uuid() split, gen_random_uuid() llevo;
GRANT SELECT ON ids TO service_role;
DO $$ DECLARE i record; u uuid; g uuid; BEGIN
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.a, i.b, i.c] LOOP
    INSERT INTO auth.users(id, email) VALUES (u, u::text || '@pique.invalid');
    INSERT INTO public.profiles(id, username) VALUES (u, 'pq_' || left(u::text, 8));
    PERFORM public.process_ledger_entry(u, 1000000, 'deposit', 'credit');
  END LOOP;
  INSERT INTO public.tables(id, name, game_type, table_category, max_players) VALUES (i.t, 'Pique', 'primera', 'custom', 3);
  FOREACH g IN ARRAY ARRAY[i.paid, i.off, i.both, i.open, i.split, i.llevo] LOOP
    INSERT INTO public.games(id, table_id, status) VALUES (g, i.t, 'in_progress');
  END LOOP;
END $$;

SET LOCAL ROLE service_role;
-- Apuestas de pique y principales con las referencias que usa el motor.
DO $$ DECLARE i record; r jsonb;
BEGIN
  SELECT * INTO STRICT i FROM ids;

  -- 1. Pique pagado a B (bruto 20.000, comisión 1.000); pozo principal sin pagar.
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.paid, i.t, 'pique', 'pique:' || i.paid || ':1:bet', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 10000, 'bet', 'debit', i.paid, i.t, 'pique', 'pique:' || i.paid || ':1:bet', NULL, NULL, '{}');
  PERFORM public.award_pot(i.b, 19000, 1000, i.paid, i.t, jsonb_build_object('operation_id', 'pique-' || i.paid || '-' || i.b));
  PERFORM public.process_ledger_entry(i.a, 50000, 'bet', 'debit', i.paid, i.t, 'apuesta', 'bet-a', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 30000, 'bet', 'debit', i.paid, i.t, 'apuesta', 'bet-b', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.c, 5000, 'bet', 'debit', i.paid, i.t, 'banda', 'banda-c', i.a, NULL, '{"reason":"banda"}');
  r := public.cancel_active_hand(i.paid, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF r->>'status' <> 'cancelled'
     OR (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
        IS DISTINCT FROM jsonb_build_object(i.a::text, 50000, i.b::text, 30000) THEN
    RAISE EXCEPTION 'Pique pagado: devolución incorrecta: %', r; END IF;
  IF EXISTS (SELECT FROM public.ledger WHERE game_id = i.paid AND type IN ('win', 'rake') AND reference_id LIKE 'hand-cancel:%') THEN
    RAISE EXCEPTION 'Se tocó el premio del pique'; END IF;

  -- 2. El pique pagado no cuadra con sus aportes: revisión sin escrituras.
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.off, i.t, 'pique', 'pique:' || i.off || ':1:bet', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 10000, 'bet', 'debit', i.off, i.t, 'pique', 'pique:' || i.off || ':1:bet', NULL, NULL, '{}');
  PERFORM public.award_pot(i.b, 14000, 1000, i.off, i.t, jsonb_build_object('operation_id', 'pique-apuesta4-' || i.off || '-' || i.b));
  PERFORM public.process_ledger_entry(i.a, 50000, 'bet', 'debit', i.off, i.t, 'apuesta', 'off-bet-a', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.off, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF r IS DISTINCT FROM '{"status":"manual_review","reason":"pique_not_reconcilable"}'::jsonb
     OR EXISTS (SELECT FROM public.ledger WHERE game_id = i.off AND reference_id LIKE 'hand-cancel:%') THEN
    RAISE EXCEPTION 'Pique descuadrado no remitió a revisión: %', r; END IF;

  -- 3. Pique pagado y además un premio del pozo principal: revisión.
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.both, i.t, 'pique', 'pique:' || i.both || ':1:bet', NULL, NULL, '{}');
  PERFORM public.award_pot(i.a, 9500, 500, i.both, i.t, jsonb_build_object('operation_id', 'early-end-pique-' || i.both || '-' || i.a));
  PERFORM public.process_ledger_entry(i.b, 40000, 'bet', 'debit', i.both, i.t, 'apuesta', 'both-bet-b', NULL, NULL, '{}');
  PERFORM public.award_pot(i.b, 38000, 2000, i.both, i.t, jsonb_build_object('operation_id', 'showdown-' || i.both || '-' || i.b));
  r := public.cancel_active_hand(i.both, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF r IS DISTINCT FROM '{"status":"manual_review","reason":"pot_already_paid"}'::jsonb THEN
    RAISE EXCEPTION 'Pozo principal pagado no remitió a revisión: %', r; END IF;

  -- 4. Pique sin pagar (pendiente o sumado al principal): también se devuelve.
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.open, i.t, 'pique', 'pique:' || i.open || ':1:bet', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.a, 20000, 'bet', 'debit', i.open, i.t, 'apuesta', 'open-bet-a', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.open, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
     IS DISTINCT FROM jsonb_build_object(i.a::text, 30000) THEN
    RAISE EXCEPTION 'Pique pendiente no devuelto: %', r; END IF;

  -- 5. Pique repartido entre dos ganadores, tras un reinicio con devolución.
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.split, i.t, 'pique', 'pique:' || i.split || ':1:bet', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.a, 10000, 'refund', 'credit', i.split, i.t, 'dev', 'pique:' || i.split || ':1:refund', NULL, NULL,
    jsonb_build_object('operation_id', 'pique-restart:' || gen_random_uuid(), 'reason', 'pique_restart_refund'));
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.split, i.t, 'pique', 'pique:' || i.split || ':2:bet', NULL, NULL, '{}');
  PERFORM public.process_ledger_entry(i.b, 10000, 'bet', 'debit', i.split, i.t, 'pique', 'pique:' || i.split || ':2:bet', NULL, NULL, '{}');
  PERFORM public.award_pot(i.a, 9500, 500, i.split, i.t, jsonb_build_object('operation_id', 'pique-split-' || i.split || '-' || i.a));
  PERFORM public.award_pot(i.b, 9500, 500, i.split, i.t, jsonb_build_object('operation_id', 'pique-split-' || i.split || '-' || i.b));
  PERFORM public.process_ledger_entry(i.b, 60000, 'bet', 'debit', i.split, i.t, 'apuesta', 'split-bet-b', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.split, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF r->>'status' <> 'cancelled'
     OR (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
        IS DISTINCT FROM jsonb_build_object(i.b::text, 60000) THEN
    RAISE EXCEPTION 'Pique repartido: devolución incorrecta: %', r; END IF;

  -- 6. Pique pagado al revelar «Llevo Juego» (pique-showdown-).
  PERFORM public.process_ledger_entry(i.a, 10000, 'bet', 'debit', i.llevo, i.t, 'pique', 'pique:' || i.llevo || ':1:bet', NULL, NULL, '{}');
  PERFORM public.award_pot(i.a, 9500, 500, i.llevo, i.t, jsonb_build_object('operation_id', 'pique-showdown-' || i.llevo || '-' || i.a));
  PERFORM public.process_ledger_entry(i.b, 25000, 'bet', 'debit', i.llevo, i.t, 'apuesta', 'llevo-bet-b', NULL, NULL, '{}');
  r := public.cancel_active_hand(i.llevo, gen_random_uuid(), i.c, 'Expulsión administrativa');
  IF (SELECT jsonb_object_agg(x->>'user_id', (x->>'amount_cents')::bigint) FROM jsonb_array_elements(r->'refunds') x)
     IS DISTINCT FROM jsonb_build_object(i.b::text, 25000) THEN
    RAISE EXCEPTION 'Pique de Llevo Juego no reconocido: %', r; END IF;
END $$;
ROLLBACK;
\echo OK cancel_hand_after_pique
