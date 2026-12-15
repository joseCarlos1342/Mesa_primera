\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_hand' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local del límite por mano';
  END IF;
  IF has_function_privilege('authenticated','public.verify_game_recovery_financials(uuid,jsonb)','EXECUTE')
    OR has_function_privilege('anon','public.verify_game_recovery_financials(uuid,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.beta_hand_committed(uuid,uuid)','EXECUTE')
    OR has_function_privilege('service_role','public.beta_hand_committed(uuid,uuid)','EXECUTE')
    OR has_function_privilege('service_role','public.beta_verify_net_contributions(uuid,jsonb)','EXECUTE')
  THEN RAISE EXCEPTION 'Funciones internas de aportes expuestas'; END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('7700000'||n||'-0000-4000-8000-000000000001')::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,3) n;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  FOR n IN 1..3 LOOP
    PERFORM set_config('request.jwt.claims',json_build_object('sub','7700000'||n||'-0000-4000-8000-000000000001','role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('77000000-0000-4000-8000-000000000001','Prueba','primera','custom',20000000,10000000);
INSERT INTO public.games(id,table_id,status)
  SELECT ('77000000-0000-4000-8000-00000000001'||n)::uuid,'77000000-0000-4000-8000-000000000001','in_progress'
  FROM generate_series(1,3) n;

SET LOCAL ROLE service_role;
DO $$ DECLARE
  a uuid:='77000001-0000-4000-8000-000000000001';
  b uuid:='77000002-0000-4000-8000-000000000001';
  g uuid:='77000000-0000-4000-8000-000000000011';
  r jsonb; retry jsonb;
BEGIN
  PERFORM public.process_ledger_entry(a,500000,'bet','debit',g,NULL,NULL,'pique:'||g||':1:bet');
  PERFORM public.process_ledger_entry(a,4000000,'bet','debit',g,NULL,NULL,'cuatro-cartas');
  PERFORM public.process_ledger_entry(a,1000000,'refund','credit',g,NULL,NULL,'no-igualado');
  r:=public.process_ledger_entry(a,5500000,'bet','debit',g,NULL,NULL,'guerra');
  retry:=public.process_ledger_entry(a,5500000,'bet','debit',g,NULL,NULL,'guerra');
  IF r->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
    OR r->>'ledger_id' IS DISTINCT FROM retry->>'ledger_id'
    OR public.process_ledger_entry(a,1,'bet','debit',g,NULL,NULL,'guerra')->>'error'
      IS DISTINCT FROM 'La referencia ya pertenece a otra operación'
  THEN RAISE EXCEPTION 'Se perdió el recibo del tope exacto'; END IF;
  IF public.process_ledger_entry(a,1,'bet','debit',g,NULL,NULL,'otra')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=a)<>1591000000
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND user_id=a)<>4
  THEN RAISE EXCEPTION 'Una devolución o una fase renovó el cupo'; END IF;
  IF public.process_ledger_entry(b,10000000,'bet','debit',g,NULL,NULL,'guerra')->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(a,19000000,'win','credit',g,NULL,NULL,'pozo')->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(a,950000,'rake','debit',g,NULL,NULL,'comision')->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(a,1,'bet','debit',g,NULL,NULL,'tras-premio')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
  THEN RAISE EXCEPTION 'El tope afectó al pozo o se renovó al ganar'; END IF;
  r:=public.transfer_pique_banda(gen_random_uuid(),a,
    jsonb_build_array(jsonb_build_object('user_id',b,'amount_cents',100000)),g);
  IF r->>'error' IS DISTINCT FROM 'Límite de 100.000 fichas por mano alcanzado' THEN
    RAISE EXCEPTION 'La RPC anterior de banda permitió superar el límite'; END IF;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET ends_at=ends_at+interval '5 days';
SET LOCAL ROLE service_role;
DO $$ DECLARE
  a uuid:='77000001-0000-4000-8000-000000000001';
  b uuid:='77000002-0000-4000-8000-000000000001';
  c uuid:='77000003-0000-4000-8000-000000000001';
  g uuid:='77000000-0000-4000-8000-000000000012';
  op uuid:=gen_random_uuid();
  payment uuid:=gen_random_uuid();
  r jsonb; payers jsonb; expected jsonb;
BEGIN
  IF public.process_ledger_entry(a,1,'bet','debit','77000000-0000-4000-8000-000000000011',NULL,NULL,'ampliacion')
       ->>'error_code' IS DISTINCT FROM 'beta_hand_limit' THEN RAISE EXCEPTION 'Ampliar la campaña renovó la mano'; END IF;
  PERFORM public.process_ledger_entry(a,500000,'bet','debit',g,NULL,NULL,'pique:'||g||':1:bet');
  PERFORM public.process_ledger_entry(b,9800000,'bet','debit',g,NULL,NULL,'anterior');
  -- Se rechaza toda la liquidación si el pendiente de B supera el margen por una centésima.
  payers:=jsonb_build_array(jsonb_build_object('user_id',b,'owed_cents',200001,'charged_cents',100000));
  r:=public.settle_pique_restart(op,g,1,a,500000,payers);
  IF r->>'error_code' IS DISTINCT FROM 'ledger_rejected'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>2
  THEN RAISE EXCEPTION 'La banda creó una deuda excesiva o una liquidación parcial'; END IF;
  payers:=jsonb_build_array(jsonb_build_object('user_id',b,'owed_cents',200000,'charged_cents',100000),
    jsonb_build_object('user_id',c,'owed_cents',200000,'charged_cents',200000));
  r:=public.settle_pique_restart(op,g,1,a,500000,payers);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'pending_total_cents'<>'100000'
    OR public.settle_pique_restart(op,g,1,a,500000,payers)->>'idempotent' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(b,1,'bet','debit',g,NULL,NULL,'pendiente')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
  THEN RAISE EXCEPTION 'Liquidación o reserva de banda inválida'; END IF;

  -- Recuperación: el aporte neto al pozo y el riesgo bruto de la mano son distintos.
  SELECT jsonb_build_object('pot_cents',9800000,'players',jsonb_agg(jsonb_build_object(
    'user_id',user_id,'chips',balance_cents,'contributed_cents',CASE WHEN user_id=b THEN 9800000 ELSE 0 END,
    'hand_bet_cents',CASE user_id WHEN a THEN 500000 WHEN b THEN 10000000 ELSE 200000 END) ORDER BY user_id))
    INTO expected FROM public.wallets WHERE user_id IN (a,b,c);
  IF public.verify_game_recovery_financials(g,expected)->>'verified' IS DISTINCT FROM 'true'
    OR public.verify_game_recovery_financials(g,expected #- '{players,0,hand_bet_cents}')->>'verified' IS DISTINCT FROM 'false'
    OR public.verify_game_recovery_financials(g,expected #- '{players,0,chips}')->>'verified' IS DISTINCT FROM 'false'
    OR public.verify_game_recovery_financials(g,expected #- '{players,0,contributed_cents}')->>'verified' IS DISTINCT FROM 'false'
    OR public.verify_game_recovery_financials(g,expected #- '{players,0,hand_bet_cents}'
        #- '{players,1,hand_bet_cents}' #- '{players,2,hand_bet_cents}')->>'verified' IS DISTINCT FROM 'true'
    OR public.verify_game_recovery_financials(g,jsonb_set(expected,'{players,0,hand_bet_cents}','0'))->>'verified' IS DISTINCT FROM 'false'
    OR public.verify_game_recovery_financials(g,jsonb_set(expected,'{players,1,contributed_cents}','10000000'))->>'verified' IS DISTINCT FROM 'false'
  THEN RAISE EXCEPTION 'La recuperación confunde devolución, aporte y presupuesto'; END IF;

  IF public.collect_pique_banda_debts(b,payment)->>'remaining_cents' IS DISTINCT FROM '0'
    OR public.collect_pique_banda_debts(b,payment)->>'idempotent' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(b,1,'bet','debit',g,NULL,NULL,'tras-cobro')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
    OR public.process_ledger_entry(a,9500000,'bet','debit',g,NULL,NULL,'pique:'||g||':2:bet')->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(a,1,'bet','debit',g,NULL,NULL,'reparto')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
    OR public.process_ledger_entry(c,9800001,'bet','debit',g,NULL,NULL,'banda')->>'error_code' IS DISTINCT FROM 'beta_hand_limit'
  THEN RAISE EXCEPTION 'Doble cobro o reinicio del cupo tras banda o reinicio de pique'; END IF;
END $$;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
-- Ni una referencia con aspecto de deuda ni un cambio de identidad de sala
-- permiten eludir las comprobaciones de liquidación y recuperación.
DO $$ DECLARE
  u uuid:='77000001-0000-4000-8000-000000000001';
  g uuid:='77000000-0000-4000-8000-000000000013';
BEGIN
  BEGIN
    PERFORM public.process_ledger_entry(u,1,'bet','debit',g,NULL,NULL,'pique-debt:'||gen_random_uuid()||':debit');
    RAISE EXCEPTION 'Se cobró una deuda sin recibo';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM public.process_ledger_entry(u,10000000,'bet','debit',g,NULL,NULL,'previa');
  INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code)
    VALUES(g,'mesa-prueba',clock_timestamp()+interval '2 minutes','process_restart');
  IF public.process_ledger_entry(u,10000000,'bet','debit',g,NULL,NULL,'previa')->>'idempotent' IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'No reconoció el recibo tras incidente'; END IF;
  BEGIN
    PERFORM public.process_ledger_entry(u,1,'bet','debit',g,NULL,NULL,'tardia');
    RAISE EXCEPTION 'La comprobación del límite anuló la protección de recuperación';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.pique_banda_debt_collections)<>1
    OR EXISTS (SELECT FROM public.wallets w WHERE w.balance_cents IS DISTINCT FROM
      (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END) FROM public.ledger WHERE user_id=w.user_id))
  THEN RAISE EXCEPTION 'Descuadre en saldos o deudas'; END IF;
  BEGIN
    INSERT INTO public.tables(name,game_type,min_entry_cents,min_pique_cents) VALUES('Exceso','primera',20000000,10000001);
    RAISE EXCEPTION 'Se creó una mesa con pique fuera de límite';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.tables SET min_pique_cents=10000001;
    RAISE EXCEPTION 'Pique configurado por encima del límite';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
ROLLBACK;
