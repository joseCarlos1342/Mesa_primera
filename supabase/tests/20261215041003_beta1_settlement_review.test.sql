\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/beta_settlement.sql
DO $$ BEGIN
  IF EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r
             CROSS JOIN unnest(ARRAY['public.beta_banda_receipt_valid(uuid)',
                 'public.beta_guard_banda_credit()','public.beta_guard_settlement()']) fn
             WHERE has_function_privilege(r,fn,'EXECUTE'))
    THEN RAISE EXCEPTION 'Funciones internas de liquidación expuestas'; END IF;
END $$;
SET LOCAL ROLE service_role;
-- Una etiqueta no prueba que exista un cobro, aunque el saldo de la mano cuadre.
DO $$ DECLARE
  a uuid:='91000001-0000-4000-8000-000000000001';
  b uuid:='91000002-0000-4000-8000-000000000001';
  g uuid:='91000000-0000-4000-8000-000000000011';
  reason text; r jsonb;
BEGIN
  -- El total cuadra, pero se devolvió a una cuenta que no aportó.
  BEGIN
    r:=public.process_ledger_entry(b,100000,'bet','debit',g,NULL,NULL,'apuesta-de-b');
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta la apuesta de B'; END IF;
    r:=public.process_ledger_entry(a,100000,'refund','credit',g,NULL,NULL,'devolucion-a-a');
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta el reembolso a A'; END IF;
    UPDATE public.games SET status='finished' WHERE id=g;
    RAISE EXCEPTION 'Se aceptó una devolución sin aporte propio';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Liquidación de mano incompleta' THEN RAISE; END IF;
  END;
  FOREACH reason IN ARRAY ARRAY['banda_pending_payout','banda_payout'] LOOP
    BEGIN
      PERFORM public.process_ledger_entry(b,100000,'bet','debit',g,NULL,NULL,'sin-recibo');
      r:=public.process_ledger_entry(a,100000,'win','credit',g,NULL,NULL,'abono-sin-recibo',b,NULL,
        jsonb_build_object('reason',reason,'rake',0,'operation_id',gen_random_uuid()));
      IF r->>'success' IS DISTINCT FROM 'true' OR public.beta_reconcile_ledger()->>'invalid_games' IS DISTINCT FROM '1'
        THEN RAISE EXCEPTION 'Conciliación aceptó % sin recibo',reason; END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
      RAISE EXCEPTION 'Se confirmó % sin recibo',reason;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'Banda sin recibo completo' THEN RAISE; END IF;
    END;
  END LOOP;
  IF EXISTS(SELECT FROM public.ledger WHERE game_id=g) OR EXISTS(SELECT FROM public.wallets WHERE balance_cents<>1600000000)
    THEN RAISE EXCEPTION 'Quedaron efectos parciales de banda'; END IF;
END $$;

-- La banda histórica, el reinicio y el cobro posterior conservan su recibo.
DO $$ DECLARE
  a uuid:='91000001-0000-4000-8000-000000000001';
  b uuid:='91000002-0000-4000-8000-000000000001';
  g uuid:='91000000-0000-4000-8000-000000000011';
  op uuid:=gen_random_uuid(); payment uuid:=gen_random_uuid(); cancellation uuid:=gen_random_uuid();
  losers jsonb:=jsonb_build_array(jsonb_build_object('user_id',b,'amount_cents',100000));
  r jsonb;
BEGIN
  r:=public.transfer_pique_banda(op,a,losers,g);
  IF r->>'success' IS DISTINCT FROM 'true' OR public.transfer_pique_banda(op,a,losers,g)->>'idempotent' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'La banda histórica perdió su recibo'; END IF;
  PERFORM public.process_ledger_entry(a,500000,'bet','debit',g,NULL,NULL,'pique:'||g||':1:bet');
  r:=public.settle_pique_restart(gen_random_uuid(),g,1,a,500000,
    jsonb_build_array(jsonb_build_object('user_id',b,'owed_cents',200000,'charged_cents',100000)));
  IF r->>'pending_total_cents' IS DISTINCT FROM '100000' THEN RAISE EXCEPTION 'No se registró la deuda'; END IF;
  PERFORM public.process_ledger_entry(b,500000,'bet','debit',g,NULL,NULL,'pique:'||g||':2:bet');
  PERFORM public.award_pot(a,475000,25000,g,NULL,jsonb_build_object('operation_id','pique-'||g||'-2'));
  PERFORM public.process_ledger_entry(a,200000,'bet','debit',g,NULL,NULL,'principal');
  r:=public.cancel_active_hand(g,cancellation,NULL,'Prueba de cancelación');
  IF r->>'status' IS DISTINCT FROM 'cancelled' OR r->'refunds' IS DISTINCT FROM
    jsonb_build_array(jsonb_build_object('user_id',a,'amount_cents',200000))
    OR (SELECT finished_at FROM public.games WHERE id=g) IS DISTINCT FROM now()
    OR public.cancel_active_hand(g,cancellation,NULL,'Prueba de cancelación')->>'idempotent' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Cancelación incorrecta %',r; END IF;
  IF public.cancel_active_hand(g,cancellation,b,'Prueba de cancelación') IS DISTINCT FROM '{"status":"rejected","reason":"operation_conflict"}'::jsonb
    OR public.cancel_active_hand(g,cancellation,NULL,'Otra causa') IS DISTINCT FROM '{"status":"rejected","reason":"operation_conflict"}'::jsonb
    OR public.cancel_active_hand(g,gen_random_uuid(),NULL,'Prueba de cancelación') IS DISTINCT FROM '{"status":"rejected","reason":"operation_conflict"}'::jsonb
    THEN RAISE EXCEPTION 'Se mezclaron órdenes en B1'; END IF;
  r:=public.collect_pique_banda_debts(b,payment);
  IF r->>'remaining_cents' IS DISTINCT FROM '0' OR jsonb_array_length(r->'collected') IS DISTINCT FROM 1
     OR public.collect_pique_banda_debts(b,payment)->>'idempotent' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Cobro de deuda incorrecto'; END IF;
  SET CONSTRAINTS ALL IMMEDIATE;
  IF NOT public.beta_reconcile_ledger() @> '{"invalid_games":0,"invalid_entries":0,"invalid_accounts":0,"difference_cents":0}'
    THEN RAISE EXCEPTION 'Una liquidación válida no concilió'; END IF;
END $$;
ROLLBACK;
