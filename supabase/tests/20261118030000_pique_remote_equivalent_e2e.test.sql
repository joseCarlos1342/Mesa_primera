-- Integración sobre una COPIA del esquema remoto (supabase db dump) con el lote
-- pendiente aplicado. Nunca ejecutar contra el remoto. Todo termina en ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='30s';
DO $$
DECLARE
 t uuid := gen_random_uuid(); g1 uuid := gen_random_uuid(); g4 uuid := gen_random_uuid();
 p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); p3 uuid := gen_random_uuid();
 res jsonb; again jsonb; total_before numeric; n bigint; op uuid := gen_random_uuid(); debt_op uuid := gen_random_uuid();
 u uuid; i int := 0; rejected boolean;
BEGIN
 FOREACH u IN ARRAY ARRAY[p1,p2,p3] LOOP
   i := i + 1;
   INSERT INTO auth.users(id, instance_id, aud, role, email, created_at, updated_at)
     VALUES (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e'||i||'-'||u||'@test.invalid', now(), now());
   INSERT INTO public.profiles(id, username) VALUES (u, 'e2e_'||left(u::text,8)) ON CONFLICT (id) DO NOTHING;
   PERFORM public.process_ledger_entry(u, 10000000, 'deposit', 'credit');
 END LOOP;
 INSERT INTO public.tables(id, name, game_type, table_category, max_players, sort_order)
   VALUES (t, 'E2E '||t, 'primera', 'custom', 3, 9999);
 INSERT INTO public.games(id, table_id, status) VALUES (g1, t, 'in_progress');

  -- Ejemplo obligatorio: P2 voy 5.000; P1 y P3 pagan banda 2.000 cada uno.
  res := public.process_ledger_entry(p2, 500000, 'bet', 'debit', g1, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g1||':1:bet', NULL, NULL, '{}'::jsonb);
  IF res->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta: %', res; END IF;
  again := public.process_ledger_entry(p2, 500000, 'bet', 'debit', g1, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g1||':1:bet', NULL, NULL, '{}'::jsonb);
  IF again->>'idempotent' IS DISTINCT FROM 'true' OR again->>'ledger_id' IS DISTINCT FROM res->>'ledger_id'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g1) <> 1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=p2) IS DISTINCT FROM 9500000 THEN
    RAISE EXCEPTION 'El acuse repetido no reconoció un único débito: %', again; END IF;
  again := public.process_ledger_entry(p2, 600000, 'bet', 'debit', g1, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g1||':1:bet', NULL, NULL, '{}'::jsonb);
  IF again->>'error' IS DISTINCT FROM 'La referencia ya pertenece a otra operación' THEN
    RAISE EXCEPTION 'Se aceptó un importe distinto para el mismo débito: %', again; END IF;
  again := public.process_ledger_entry(p1, 10000001, 'bet', 'debit', g1, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g1||':1:bet', NULL, NULL, '{}'::jsonb);
  IF again->>'error' IS DISTINCT FROM 'Saldo insuficiente'
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=p1) IS DISTINCT FROM 10000000
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g1) <> 1 THEN
    RAISE EXCEPTION 'Un débito rechazado alteró saldo o ledger: %', again; END IF;
  SELECT sum(balance_cents) INTO total_before FROM public.wallets WHERE user_id IN (p1,p2,p3);
 res := public.settle_pique_restart(op, g1, 1, p2, 500000, jsonb_build_array(
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',200000)), '{}'::jsonb);
 IF res->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Liquidación: %', res; END IF;
 IF (SELECT balance_cents FROM public.wallets WHERE user_id=p1) <> 9800000
   OR (SELECT balance_cents FROM public.wallets WHERE user_id=p2) <> 10400000
   OR (SELECT balance_cents FROM public.wallets WHERE user_id=p3) <> 9800000 THEN
   RAISE EXCEPTION 'Saldos tras banda incorrectos'; END IF;
 IF (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (p1,p2,p3)) <> total_before + 500000 THEN
   RAISE EXCEPTION 'Dinero no conservado'; END IF;
 IF EXISTS (SELECT FROM public.ledger WHERE game_id=g1 AND type='rake') THEN RAISE EXCEPTION 'Banda con comisión'; END IF;
 SELECT count(*) INTO n FROM public.ledger;
 again := public.settle_pique_restart(op, g1, 1, p2, 500000, jsonb_build_array(
   jsonb_build_object('user_id',p1,'owed_cents',200000,'charged_cents',200000),
   jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',200000)), '{}'::jsonb);
 IF again->>'idempotent' IS DISTINCT FROM 'true' OR (SELECT count(*) FROM public.ledger) <> n THEN
   RAISE EXCEPTION 'Reintento no idempotente: %', again; END IF;

  -- Segundo reparto del mismo gameId: P3 queda con 1.500 y debe 2.000 → 500 pendientes.
  PERFORM public.process_ledger_entry(p3, 9650000, 'bet', 'debit', g1, NULL, 'e2e gasto', 'e2e-gasto-'||p3, NULL, NULL, '{}'::jsonb);
  PERFORM public.process_ledger_entry(p2, 500000, 'bet', 'debit', g1, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g1||':2:bet', NULL, NULL, '{}'::jsonb);
  res := public.settle_pique_restart(gen_random_uuid(), g1, 2, p2, 500000, jsonb_build_array(
    jsonb_build_object('user_id',p3,'owed_cents',200000,'charged_cents',150000)), '{}'::jsonb);
  IF res->>'success' IS DISTINCT FROM 'true'
    OR (res->>'pending_total_cents')::int IS DISTINCT FROM 50000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=p3) IS DISTINCT FROM 0
    OR (SELECT array_agg(round_no ORDER BY round_no) FROM public.pique_restart_settlements WHERE game_id=g1) IS DISTINCT FROM ARRAY[1,2] THEN
   RAISE EXCEPTION 'Parcial: %', res; END IF;

 -- Recarga: la solicitud mínima se exige en la base; la aprobación acredita y se cobra el pendiente.
 rejected := false;
 BEGIN
   INSERT INTO public.deposit_requests(user_id, amount_cents, status) VALUES (p3, 500000, 'pending');
 EXCEPTION WHEN check_violation THEN rejected := true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Recarga menor al mínimo aceptada'; END IF;
 INSERT INTO public.deposit_requests(user_id, amount_cents, status) VALUES (p3, 1000000, 'pending');
 PERFORM public.process_ledger_entry(p3, 1000000, 'deposit', 'credit');
 res := public.collect_pique_banda_debts(p3, debt_op);
 IF res->>'success' IS DISTINCT FROM 'true' OR (res->'collected'->0->>'amount_cents')::int <> 50000
   OR (res->>'remaining_cents')::int <> 0 OR (SELECT balance_cents FROM public.wallets WHERE user_id=p3) <> 950000 THEN
   RAISE EXCEPTION 'Cobro pendiente: %', res; END IF;
 again := public.collect_pique_banda_debts(p3, debt_op);
 IF again->>'idempotent' IS DISTINCT FROM 'true' OR (SELECT balance_cents FROM public.wallets WHERE user_id=p3) <> 950000 THEN
   RAISE EXCEPTION 'Cobro repetido: %', again; END IF;

  -- Cuatro cartas: 900.000 contra un resto de 500.000; devolución independiente.
  INSERT INTO public.games(id, table_id, status) VALUES (g4, t, 'in_progress');
  res := public.process_ledger_entry(p1, 900000, 'bet', 'debit', g4, NULL, 'Apuesta en mesa (APUESTA_4_CARTAS)', 'bet-'||g4||'-p1-APUESTA_4_CARTAS-1');
  again := public.process_ledger_entry(p3, 500000, 'bet', 'debit', g4, NULL, 'Apuesta en mesa (APUESTA_4_CARTAS)', 'bet-'||g4||'-p3-APUESTA_4_CARTAS-all-in-2');
  IF res->>'success' IS DISTINCT FROM 'true' OR again->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Apuestas de cuatro cartas no confirmadas'; END IF;
  res := public.process_ledger_entry(p1, 400000, 'refund', 'credit', g4, NULL, 'Apuesta no igualada', 'uncalled-'||g4||'-p1');
  again := public.process_ledger_entry(p1, 400000, 'refund', 'credit', g4, NULL, 'Apuesta no igualada', 'uncalled-'||g4||'-p1');
  IF res->>'success' IS DISTINCT FROM 'true' OR again->>'idempotent' IS DISTINCT FROM 'true'
    OR res->>'ledger_id' IS DISTINCT FROM again->>'ledger_id' THEN RAISE EXCEPTION 'Devolución no idempotente'; END IF;

  -- Validación: Igualar aporta al principal. Solo el canto de otro asiento
  -- cobra el pique. Un exceso no cubierto se devuelve al cerrar la apuesta.
  FOREACH u IN ARRAY ARRAY[p1,p3] LOOP
    res := public.process_ledger_entry(u, 250000, 'bet', 'debit', g4, NULL, 'Apuesta en mesa (PIQUE)', 'pique:'||g4||':1:bet');
    IF res->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Pique diferido sin aporte'; END IF;
  END LOOP;
  res := public.process_ledger_entry(p2, 2000000, 'bet', 'debit', g4, NULL, 'Apuesta en mesa (JUEGO_VALIDACION)', 'validation-call-'||g4||'-p2');
  again := public.process_ledger_entry(p2, 2000000, 'bet', 'debit', g4, NULL, 'Apuesta en mesa (JUEGO_VALIDACION)', 'validation-call-'||g4||'-p2');
  IF res->>'success' IS DISTINCT FROM 'true' OR again->>'idempotent' IS DISTINCT FROM 'true'
    OR res->>'ledger_id' IS DISTINCT FROM again->>'ledger_id' THEN RAISE EXCEPTION 'Validación debitada más de una vez'; END IF;
  res := public.process_ledger_entry(p2, 1500000, 'refund', 'credit', g4, NULL, 'Apuesta no igualada', 'uncalled-'||g4||'-p2');
  IF res->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Exceso sin asiento'; END IF;
  res := public.award_pot(p1, 475000, 25000, g4, NULL, jsonb_build_object('operation_id','pique-apuesta4-'||g4||'-p1'));
  again := public.award_pot(p1, 475000, 25000, g4, NULL, jsonb_build_object('operation_id','pique-apuesta4-'||g4||'-p1'));
  IF res->>'success' IS DISTINCT FROM 'true' OR again->>'idempotent' IS DISTINCT FROM 'true'
    OR (res#>>'{win_result,balance_after}')::bigint - (res#>>'{win_result,balance_before}')::bigint IS DISTINCT FROM 500000
    OR (res#>>'{rake_result,balance_before}')::bigint - (res#>>'{rake_result,balance_after}')::bigint IS DISTINCT FROM 25000
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g4) <> 9
    OR (SELECT sum(CASE direction WHEN 'debit' THEN amount_cents ELSE -amount_cents END)
        FROM public.ledger WHERE game_id=g4) <> 1525000
    OR (SELECT sum(amount_cents) FROM public.ledger WHERE game_id=g4 AND type='rake') IS DISTINCT FROM 25000
    OR EXISTS (SELECT FROM public.ledger WHERE game_id=g4 AND user_id=p2 AND type IN ('win','rake'))
    THEN RAISE EXCEPTION 'Pozo principal o rake no concilian con los asientos de la mano: %', again; END IF;

  res := public.award_pot(p2, 1425000, 75000, g4, NULL, jsonb_build_object('operation_id','early-end-pot-'||g4||'-p2'));
  again := public.award_pot(p2, 1425000, 75000, g4, NULL, jsonb_build_object('operation_id','early-end-pot-'||g4||'-p2'));
  IF res->>'success' IS DISTINCT FROM 'true' OR again->>'idempotent' IS DISTINCT FROM 'true'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g4) <> 11
    OR (SELECT sum(CASE direction WHEN 'debit' THEN amount_cents ELSE -amount_cents END)
        FROM public.ledger WHERE game_id=g4) <> 100000
    THEN RAISE EXCEPTION 'Cierre temprano duplicado o sin conciliar: %', again; END IF;

  -- Ledger y wallets coinciden para los tres jugadores.
 IF EXISTS (SELECT FROM (SELECT user_id, sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) s
     FROM public.ledger WHERE user_id IN (p1,p2,p3) GROUP BY user_id) l JOIN public.wallets w USING (user_id) WHERE w.balance_cents <> l.s) THEN
   RAISE EXCEPTION 'Wallets y ledger divergen'; END IF;
END $$;

-- Admin Blindness y mínimo privilegio sobre las tablas nuevas.
DO $$
DECLARE r text; tbl text;
BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   FOREACH tbl IN ARRAY ARRAY['public.pique_restart_settlements','public.pique_banda_debts','public.pique_banda_debt_collections'] LOOP
     IF has_table_privilege(r, tbl, 'SELECT') OR has_table_privilege(r, tbl, 'INSERT') THEN RAISE EXCEPTION '% accede a %', r, tbl; END IF;
   END LOOP;
   IF has_function_privilege(r,'public.settle_pique_restart(uuid,uuid,integer,uuid,integer,jsonb,jsonb)','EXECUTE')
     OR has_function_privilege(r,'public.collect_pique_banda_debts(uuid,uuid)','EXECUTE') THEN
     RAISE EXCEPTION 'RPC expuesta a %', r; END IF;
 END LOOP;
END $$;
-- El rol de servicio puede enviar evidencia, pero no recuperar el estado privado.
DO $$
DECLARE sig constant text := 'public.record_recovery_roster_checkpoint(uuid,text,uuid,bigint,bigint,text,jsonb,uuid[],text)'; r text;
  confirm_sig constant text := 'public.confirm_recovery_resumed(uuid,text,uuid,bigint,bigint,text)';
BEGIN
 IF to_regprocedure(sig) IS NULL THEN RAISE EXCEPTION 'Falta RPC de evidencia de roster'; END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
   IF has_table_privilege(r,'public.game_recovery_roster_checkpoints','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_function_privilege(r,sig,'EXECUTE') IS DISTINCT FROM (r='service_role')
      OR has_function_privilege(r,confirm_sig,'EXECUTE') IS DISTINCT FROM (r='service_role') THEN
     RAISE EXCEPTION 'Privilegios de evidencia incorrectos: %',r; END IF;
 END LOOP;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.game_recovery_roster_checkpoints'::regclass) THEN
   RAISE EXCEPTION 'Evidencia sin RLS'; END IF;
END $$;
ROLLBACK;
