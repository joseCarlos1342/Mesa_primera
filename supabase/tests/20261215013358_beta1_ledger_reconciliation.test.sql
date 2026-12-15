\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_reconcile' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de conciliación';
  END IF;
END $$;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('8700000'||n||'-0000-4000-8000-000000000001')::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,3) n;

-- Las lecturas antiguas dan verde a dos anomalías que se compensan.
SAVEPOINT opposed;
INSERT INTO public.ledger(user_id,type,amount_cents,direction,balance_before_cents,balance_after_cents,reference_id)
  VALUES ('87000001-0000-4000-8000-000000000001','adjustment',1000000,'credit',0,1000000,'a'),
         ('87000002-0000-4000-8000-000000000001','adjustment',1000000,'debit',1000000,0,'b');
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ DECLARE report jsonb;
BEGIN
  IF public.get_ledger_net_balance() <> public.get_total_users_balance() THEN
    RAISE EXCEPTION 'El caso de control debe tener diferencia global cero';
  END IF;
  report:=public.beta_reconcile_ledger();
  IF report->>'difference_cents' IS DISTINCT FROM '0' OR report->>'invalid_accounts' IS DISTINCT FROM '2'
     OR report->>'invalid_entries' IS DISTINCT FROM '2'
  THEN RAISE EXCEPTION 'Descuadres opuestos ignorados %',report; END IF;
END $$;
ROLLBACK TO opposed;

-- Tres jugadores con abono automático. El resto todavía no ha terminado el alta.
-- El último perfil sin billetera debe detectarse aunque esté más allá de una página REST.
INSERT INTO auth.users(id)
  SELECT (lpad(n::text,8,'0')||'-0000-4000-8000-000000000001')::uuid FROM generate_series(1,1001) n;
UPDATE public.profiles SET role='admin' WHERE id='00001001-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  FOR n IN 1..3 LOOP
    PERFORM set_config('request.jwt.claims',json_build_object(
      'sub','8700000'||n||'-0000-4000-8000-000000000001','role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
UPDATE public.profiles SET username='Jugador'||substr(id::text,8,1) WHERE id::text LIKE '8700000%';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"87000001-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}';
DO $$ DECLARE op uuid:=gen_random_uuid(); r jsonb;
BEGIN
  BEGIN
    PERFORM public.beta_reconcile_ledger();
    RAISE EXCEPTION 'Un jugador leyó la conciliación';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  r:=public.claim_beta_credit('recharge',op);
  IF r IS DISTINCT FROM public.claim_beta_credit('recharge',op) THEN RAISE EXCEPTION 'Recarga duplicada'; END IF;
  r:=public.transfer_beta_wallet(op,'87000002-0000-4000-8000-000000000001',5000000);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Transferencia rechazada'; END IF;
END $$;
RESET ROLE;
SELECT set_config('test.admin',(SELECT id::text FROM public.profiles WHERE role='admin'),true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE claims jsonb:=jsonb_build_object('sub',current_setting('test.admin'),'role','authenticated');
BEGIN
  PERFORM set_config('request.jwt.claims',claims::text,true);
  BEGIN
    PERFORM public.beta_reconcile_ledger();
    RAISE EXCEPTION 'Un administrador sin AAL2 leyó la conciliación';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF has_function_privilege('anon','public.beta_reconcile_ledger()','EXECUTE')
    OR has_function_privilege('authenticated','public.get_total_users_balance()','EXECUTE')
    OR has_function_privilege('authenticated','public.get_ledger_net_balance()','EXECUTE')
    OR (SELECT provolatile FROM pg_proc WHERE oid='public.beta_reconcile_ledger()'::regprocedure)<>'s'
  THEN RAISE EXCEPTION 'Permisos o instantánea incorrectos'; END IF;
  PERFORM set_config('request.jwt.claims',(claims||'{"aal":"aal1"}')::text,true);
  BEGIN
    PERFORM public.beta_reconcile_ledger();
    RAISE EXCEPTION 'Un administrador AAL1 leyó la conciliación';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',(claims||'{"aal":"aal2"}')::text,true);
  IF public.beta_reconcile_ledger() IS DISTINCT FROM jsonb_build_object(
    'accounts',1004,'checked',1004,'ledger_entries',6,'checked_entries',6,
    'invalid_accounts',0,'invalid_entries',0,'invalid_credits',0,'invalid_transfers',0,'invalid_games',0,
    'ledger_cents',6400000000,'wallet_cents',6400000000,'difference_cents',0)
  THEN RAISE EXCEPTION 'El panel omitió cuentas, expuso datos o perdió precisión %',public.beta_reconcile_ledger(); END IF;
END $$;
RESET ROLE;
SET LOCAL request.jwt.claims='{"role":"service_role"}';

CREATE FUNCTION pg_temp.expect_report(expected jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE report jsonb:=public.beta_reconcile_ledger();
BEGIN
  IF (report @> expected) IS NOT TRUE OR report->>'checked' IS DISTINCT FROM report->>'accounts'
     OR report->>'checked_entries' IS DISTINCT FROM report->>'ledger_entries'
  THEN RAISE EXCEPTION 'Se esperaba % y se obtuvo %',expected,report; END IF;
END $$;

SAVEPOINT missing;
DELETE FROM public.wallets WHERE user_id='87000002-0000-4000-8000-000000000001';
SELECT pg_temp.expect_report('{"accounts":1004,"invalid_accounts":1,"difference_cents":1605000000}');
ROLLBACK TO missing;
SAVEPOINT orphan_receipt;
INSERT INTO public.player_transfers(operation_id,sender_id,recipient_id,amount_cents,origin,
  debit_ledger_id,credit_ledger_id,sender_balance_after)
VALUES (gen_random_uuid(),'87000003-0000-4000-8000-000000000001','87000002-0000-4000-8000-000000000001',
  100000,'wallet',gen_random_uuid(),gen_random_uuid(),1599900000);
SELECT pg_temp.expect_report('{"invalid_transfers":1,"difference_cents":0,"invalid_accounts":0}');
ROLLBACK TO orphan_receipt;
SAVEPOINT corrupt;
-- Asientos sintéticos sin contrapartida, sin modificar ni un saldo ni un asiento previo.
INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,reference_id)
 VALUES (NULL,'deposit','credit',1000000,0,1000000,'historico'),
 ('87000003-0000-4000-8000-000000000001','demo_recharge','credit',1,1600000000,1600000001,'inventado'),
 ('87000002-0000-4000-8000-000000000001','demo_transfer','credit',100000,1605000000,1605100000,'sin-recibo');
SELECT pg_temp.expect_report('{"invalid_credits":1,"invalid_transfers":1,"difference_cents":1100001,"invalid_accounts":2}');
ROLLBACK TO corrupt;

INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('87000000-0000-4000-8000-000000000010','Prueba','primera','custom',20000000,1000000);
INSERT INTO public.games(id,table_id,status)
  VALUES ('87000000-0000-4000-8000-000000000011','87000000-0000-4000-8000-000000000010','in_progress');
SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid; g uuid:='87000000-0000-4000-8000-000000000011'; r jsonb;
BEGIN
  FOR n IN 1..3 LOOP
    u:=('8700000'||n||'-0000-4000-8000-000000000001')::uuid;
    r:=public.process_ledger_entry(u,1000000,'bet','debit',g,NULL,NULL,'pique');
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta fallida %',r; END IF;
  END LOOP;
  PERFORM public.process_ledger_entry(u,100000,'refund','credit',g,NULL,NULL,'sobrante');
  PERFORM pg_temp.expect_report('{"invalid_games":0,"invalid_entries":0,"invalid_accounts":0,"ledger_cents":6397100000}');
END $$;
RESET ROLE;
SAVEPOINT premature;
DO $$ BEGIN
  UPDATE public.games SET status='finished';
  RAISE EXCEPTION 'Se cerró una mano sin pagar';
EXCEPTION WHEN check_violation THEN
  IF SQLERRM<>'Liquidación de mano incompleta' THEN RAISE; END IF;
END $$;
-- Una recuperación vencida congela el saldo a la espera de revisión. La
-- conciliación debe señalar la mano aunque la base ya la haya cerrado.
INSERT INTO public.game_recovery_incidents(game_id,room_id,detected_at,recovery_deadline_at,cause_code)
  SELECT id,'conciliacion',now()-interval '2 minutes',now()-interval '1 minute','process_restart' FROM public.games;
DO $$ DECLARE r jsonb;
BEGIN
  r:=public.expire_game_recovery_incident('87000000-0000-4000-8000-000000000011','[]');
  IF r->>'status' IS DISTINCT FROM 'manual_review' OR (SELECT status FROM public.games) IS DISTINCT FROM 'finished'
    THEN RAISE EXCEPTION 'No se conservó la revisión manual de la mano'; END IF;
END $$;
SELECT pg_temp.expect_report('{"invalid_games":1,"difference_cents":0}');
ROLLBACK TO premature;

SAVEPOINT no_fee;
SET LOCAL ROLE service_role;
SELECT public.award_pot('87000001-0000-4000-8000-000000000001',2900000,0,
  '87000000-0000-4000-8000-000000000011',NULL,'{"operation_id":"sin-comision"}'::jsonb);
RESET ROLE;
UPDATE public.games SET status='finished';
SELECT pg_temp.expect_report('{"invalid_games":0,"invalid_entries":0,"ledger_entries":11,"difference_cents":0}');
ROLLBACK TO no_fee;

-- ECO-06. Forzar en el clon el empate histórico con el UUID mayor en el premio.
CREATE FUNCTION pg_temp.tie_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.id := CASE WHEN NEW.type = 'win' THEN 'ffffffff-ffff-4fff-8fff-ffffffffffff'::uuid
                 ELSE '00000000-0000-4000-8000-000000000001'::uuid END;
  RETURN NEW;
END $$;
CREATE TRIGGER tie_settlement BEFORE INSERT ON public.ledger
  FOR EACH ROW WHEN (NEW.type IN ('win','rake'))
  EXECUTE FUNCTION pg_temp.tie_settlement();

-- Premio bruto de 2.900.000, comisión de 95.000 y pago neto de 2.805.000.
SET LOCAL ROLE service_role;
DO $$ DECLARE r jsonb;
BEGIN
  r:=public.award_pot('87000001-0000-4000-8000-000000000001',2805000,95000,
    '87000000-0000-4000-8000-000000000011',NULL,'{"operation_id":"premio"}'::jsonb);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio fallido %',r; END IF;
END $$;
RESET ROLE;
DROP TRIGGER tie_settlement ON public.ledger;
SAVEPOINT paid;
UPDATE public.games SET status='finished';
SELECT pg_temp.expect_report('{"invalid_accounts":0,"invalid_entries":0,"invalid_credits":0,"invalid_transfers":0,
  "invalid_games":0,"ledger_entries":12,"wallet_cents":6399905000,"difference_cents":0}');

-- La siguiente mano debe arrancar con el premio neto incluso si el UUID
-- del premio bruto es mayor y ambos asientos comparten la misma fecha.
INSERT INTO public.games(id,table_id,status)
  VALUES ('87000000-0000-4000-8000-000000000012','87000000-0000-4000-8000-000000000010','in_progress');
DO $$
DECLARE
  winner uuid := '87000001-0000-4000-8000-000000000001';
  gross bigint;
  net bigint;
  r jsonb;
BEGIN
  SELECT w.balance_after_cents, f.balance_after_cents INTO STRICT gross, net
    FROM public.ledger w JOIN public.ledger f USING (user_id, game_id)
   WHERE w.user_id = winner AND w.type = 'win' AND f.type = 'rake'
     AND w.created_at = f.created_at AND w.id > f.id AND w.sequence < f.sequence;
  IF gross - net <> 95000 THEN RAISE EXCEPTION 'Comisión de control incorrecta'; END IF;
  r := public.process_ledger_entry(winner,1000000,'bet','debit',
    '87000000-0000-4000-8000-000000000012',NULL,NULL,'pique-siguiente');
  IF r->>'success' IS DISTINCT FROM 'true' OR (r->>'balance_before')::bigint IS DISTINCT FROM net THEN
    RAISE EXCEPTION 'La siguiente mano debe partir del premio neto de %, recibió %',net,r->>'balance_before';
  END IF;
END $$;
SELECT pg_temp.expect_report('{"invalid_accounts":0,"invalid_entries":0,"invalid_games":0,"difference_cents":0}');

-- Construir las anomalías antes del cierre, que rechaza nuevos asientos.
ROLLBACK TO paid;
SAVEPOINT excess;
SELECT public.process_ledger_entry('87000002-0000-4000-8000-000000000001',1,'rake','debit',
  '87000000-0000-4000-8000-000000000011',NULL,NULL,'rake-falso');
UPDATE public.games SET status='finished';
SELECT pg_temp.expect_report('{"invalid_games":1,"difference_cents":0}');
ROLLBACK TO excess;

-- Una cadena rota que vuelve al saldo original no debe pasar por válida.
SAVEPOINT broken;
INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,game_id,reference_id,created_at)
  SELECT '87000002-0000-4000-8000-000000000001',kind,dir,100,1604000000,1604000000,
    '87000000-0000-4000-8000-000000000011',ref,'2026-09-01'
  FROM (VALUES ('bet','debit','salida'),('refund','credit','entrada')) AS sample(kind,dir,ref);
UPDATE public.games SET status='finished';
SELECT pg_temp.expect_report('{"invalid_entries":2,"invalid_accounts":0,"difference_cents":0}');
ROLLBACK TO broken;
-- Dos referencias iguales anteriores al índice parcial, con saldos correctos.
INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,game_id,reference_id,created_at)
  SELECT '87000002-0000-4000-8000-000000000001',kind,dir,100,prev,post,
    '87000000-0000-4000-8000-000000000011','duplicado','2026-09-01'
  FROM (VALUES ('bet','debit',1604000000,1603999900),('refund','credit',1603999900,1604000000))
    AS sample(kind,dir,prev,post);
UPDATE public.games SET status='finished';
SELECT pg_temp.expect_report('{"invalid_entries":2,"invalid_accounts":0,"difference_cents":0}');
ROLLBACK;
