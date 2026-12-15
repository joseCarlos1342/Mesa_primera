\set ON_ERROR_STOP on
-- Este clon conserva la campaña sintética para el simulacro de restauración.
BEGIN;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ BEGIN
  IF current_database()<>'beta_close' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de cierre';
  END IF;
  IF EXISTS (SELECT FROM public.beta_campaign) OR EXISTS (SELECT FROM public.games)
     OR EXISTS (SELECT FROM public.player_transfers) OR EXISTS (SELECT FROM public.profiles)
     OR public.beta_campaign_active('local') IS NOT FALSE
     OR public.beta_reconcile_ledger() IS DISTINCT FROM
       '{"accounts":0,"checked":0,"ledger_entries":0,"checked_entries":0,
         "invalid_accounts":0,"invalid_entries":0,"invalid_credits":0,"invalid_transfers":0,"invalid_games":0,
         "wallet_cents":0,"ledger_cents":0,"difference_cents":0}'::jsonb
  THEN RAISE EXCEPTION 'La campaña requiere una base limpia y cerrada'; END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('8900000'||n||'-0000-4000-8000-000000000001')::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,3) n;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()+interval '1 day',now()+interval '31 days');
DO $$ BEGIN
  IF public.beta_campaign_active('local') THEN RAISE EXCEPTION 'Apertura prematura'; END IF;
END $$;
UPDATE public.beta_campaign SET starts_at=now()-interval '1 day', ends_at=now()+interval '29 days';
SET LOCAL ROLE authenticated;
DO $$ DECLARE
  a uuid:='89000001-0000-4000-8000-000000000001';
  b uuid:='89000002-0000-4000-8000-000000000001';
  op uuid:='89000000-0000-4000-8000-000000000002';
  receipt jsonb;
BEGIN
  FOR n IN REVERSE 3..1 LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object(
      'sub','8900000'||n||'-0000-4000-8000-000000000001','role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
  receipt:=public.claim_beta_credit('recharge',op);
  IF receipt->>'balance_after' IS DISTINCT FROM '3200000000'
    OR public.claim_beta_credit('recharge',op) IS DISTINCT FROM receipt
    OR auth.uid() IS DISTINCT FROM a THEN RAISE EXCEPTION 'Recarga incorrecta'; END IF;
  IF public.transfer_beta_wallet(op,b,5000000)->>'sender_balance_after' IS DISTINCT FROM '3195000000'
    THEN RAISE EXCEPTION 'Envío incorrecto'; END IF;
END $$;
RESET ROLE;
INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('89000000-0000-4000-8000-000000000010','Piloto','primera','custom',5000000,500000);
INSERT INTO public.games(id,table_id,status)
  VALUES ('89000000-0000-4000-8000-000000000011','89000000-0000-4000-8000-000000000010','waiting');
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.process_ledger_entry('89000001-0000-4000-8000-000000000001',100000,'bet','debit',
      '89000000-0000-4000-8000-000000000011',NULL,NULL,'anticipada');
    RAISE EXCEPTION 'Se cobró una apuesta antes de confirmar la mano';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
UPDATE public.games SET status='in_progress';
DO $$ DECLARE
  a uuid:='89000001-0000-4000-8000-000000000001';
  b uuid:='89000002-0000-4000-8000-000000000001';
  g uuid:='89000000-0000-4000-8000-000000000011';
  r jsonb;
BEGIN
  IF public.beta_campaign_active('local') IS NOT TRUE OR public.beta_campaign_active('beta1-demo')
    THEN RAISE EXCEPTION 'Destino inesperado'; END IF;
  -- El ganador recupera el pique y recibe 1.000 de banda, con otras 1.000 pendientes.
  PERFORM public.process_ledger_entry(a,500000,'bet','debit',g,NULL,NULL,'pique:'||g||':1:bet');
  r:=public.settle_pique_restart(gen_random_uuid(),g,1,a,500000,
    jsonb_build_array(jsonb_build_object('user_id',b,'owed_cents',200000,'charged_cents',100000)));
  IF r->>'pending_total_cents' IS DISTINCT FROM '100000' THEN RAISE EXCEPTION 'Falta el pendiente'; END IF;
  PERFORM public.process_ledger_entry(a,1000000,'bet','debit',g,NULL,NULL,'segunda');
  PERFORM public.process_ledger_entry(b,1000000,'bet','debit',g,NULL,NULL,'segunda');
END $$;
RESET ROLE;
-- Adelantar el cierre sin depender del tiempo de ejecución de la prueba.
UPDATE public.beta_campaign SET ends_at=now()-interval '1 minute';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"89000003-0000-4000-8000-000000000001"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'Primera recarga fuera de plazo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.transfer_beta_wallet(gen_random_uuid(),'89000002-0000-4000-8000-000000000001',100000);
    RAISE EXCEPTION 'Primer envío fuera de plazo' USING ERRCODE='23514';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'Envío no disponible' THEN RAISE; END IF;
  END;
END $$;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"89000001-0000-4000-8000-000000000001"}';
DO $$ DECLARE op uuid:='89000000-0000-4000-8000-000000000002';
BEGIN
  IF public.claim_beta_credit('recharge',op)->>'balance_after' IS DISTINCT FROM '3200000000'
    OR public.transfer_beta_wallet(op,'89000002-0000-4000-8000-000000000001',5000000)->>'idempotent' IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'No se recuperaron los recibos originales'; END IF;
END $$;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ DECLARE
  a uuid:='89000001-0000-4000-8000-000000000001';
  c uuid:='89000003-0000-4000-8000-000000000001';
  g uuid:='89000000-0000-4000-8000-000000000011';
  r jsonb;
BEGIN
  IF public.beta_campaign_active('local') IS NOT FALSE
    OR public.reserve_beta_seat(c,'nueva','local',5000000,gen_random_uuid()) IS NOT NULL
  THEN RAISE EXCEPTION 'Admisión después del cierre'; END IF;
  BEGIN
    INSERT INTO public.games(table_id,status) SELECT table_id,'in_progress' FROM public.games;
    RAISE EXCEPTION 'Se abrió otra mano';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  r:=public.process_ledger_entry(c,1000000,'bet','debit',g,NULL,NULL,'segunda');
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Se interrumpió la última mano'; END IF;
  r:=public.award_pot(a,2900000,100000,g,NULL,'{"operation_id":"ultimo"}');
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'No se pagó el último pozo'; END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  IF public.award_pot(a,2900000,100000,g,NULL,'{"operation_id":"ultimo"}')->>'idempotent' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Premio duplicado'; END IF;
  BEGIN
    PERFORM public.process_ledger_entry(c,100000,'bet','debit',g,NULL,NULL,'tardia');
    RAISE EXCEPTION 'Se cobró después de la liquidación';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET enabled=false;
\ir fixtures/beta_archive.sql
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT FALSE
     OR public.beta_reconcile_ledger()->>'difference_cents' IS DISTINCT FROM '0'
  THEN RAISE EXCEPTION 'Una deuda sin liquidar impide archivar aunque cuadren los saldos'; END IF;
END $$;
-- Ni siquiera con los datos de una deuda auténtica se permite abonar un solo lado.
DO $$ DECLARE d public.pique_banda_debts%ROWTYPE;
BEGIN
  SELECT * INTO STRICT d FROM public.pique_banda_debts;
  BEGIN
    PERFORM public.process_ledger_entry(d.creditor_id,d.pending_cents,'win','credit',d.game_id,NULL,NULL,
      'pique-debt:'||d.id||':credit',d.payer_id,NULL,
      jsonb_build_object('debt_id',d.id,'reason','banda_pending_payout','operation_id',gen_random_uuid()));
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Se abonó una banda sin recibo ni débito';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SET LOCAL ROLE service_role;
DO $$ DECLARE
  b uuid:='89000002-0000-4000-8000-000000000001';
  payment uuid:=gen_random_uuid();
  r jsonb;
BEGIN
  r:=public.collect_pique_banda_debts(b,payment);
  IF r->>'remaining_cents' IS DISTINCT FROM '0' OR jsonb_array_length(r->'collected') IS DISTINCT FROM 1
    OR public.collect_pique_banda_debts(b,payment)->>'idempotent' IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'Cobro incompleto o duplicado'; END IF;
END $$;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
DO $$ BEGIN
  IF (SELECT array_agg(balance_cents ORDER BY user_id) FROM public.wallets)
      IS DISTINCT FROM ARRAY[3197100000,1603800000,1599000000]::bigint[]
     OR public.beta_reconcile_ledger() IS DISTINCT FROM
       '{"accounts":3,"checked":3,"ledger_entries":17,"checked_entries":17,
         "invalid_accounts":0,"invalid_entries":0,"invalid_credits":0,"invalid_transfers":0,"invalid_games":0,
         "wallet_cents":6399900000,"ledger_cents":6399900000,"difference_cents":0}'::jsonb
  THEN RAISE EXCEPTION 'No se conciliaron los abonos menos la comisión'; END IF;
END $$;

-- Alargar la campaña no reabre una mano liquidada ni renueva los cupos.
SAVEPOINT extend;
UPDATE public.beta_campaign SET enabled=true,ends_at=now()+interval '35 days';
SET LOCAL ROLE service_role;
DO $$ BEGIN
  BEGIN
    UPDATE public.games SET status='in_progress';
    RAISE EXCEPTION 'Reabrió la última mano al ampliar la campaña';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"89000001-0000-4000-8000-000000000001"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'Segunda recarga tras ampliar';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.transfer_beta_wallet(gen_random_uuid(),'89000002-0000-4000-8000-000000000001',100000);
    RAISE EXCEPTION 'Segundo envío tras ampliar' USING ERRCODE='23514';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM<>'Envío ya utilizado' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK TO extend;
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT TRUE THEN RAISE EXCEPTION 'Cierre incompleto'; END IF;
END $$;
SAVEPOINT pending;
INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code,status)
  SELECT id,'piloto',now()+interval '1 minute','process_restart','manual_review' FROM public.games;
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT FALSE THEN RAISE EXCEPTION 'Hay una revisión pendiente'; END IF;
END $$;
ROLLBACK TO pending;
SAVEPOINT uncertain;
INSERT INTO public.server_alerts(severity,category,title)
  VALUES('critical','recovery_checkpoint','Apertura sin confirmar');
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT FALSE THEN RAISE EXCEPTION 'Queda una apertura sin verificar'; END IF;
END $$;
ROLLBACK TO uncertain;
SAVEPOINT occupied;
INSERT INTO public.table_seats(user_id,room_id) SELECT id,'piloto' FROM public.profiles LIMIT 1;
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT FALSE THEN RAISE EXCEPTION 'Queda una plaza ocupada'; END IF;
END $$;
ROLLBACK TO occupied;
SAVEPOINT waiting;
INSERT INTO public.games(table_id,status) SELECT table_id,'waiting' FROM public.games;
DO $$ BEGIN
  IF pg_temp.beta_ready_for_archive() IS NOT FALSE THEN RAISE EXCEPTION 'Hay una partida sin terminar'; END IF;
END $$;
ROLLBACK TO waiting;
COMMIT;
