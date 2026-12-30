\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'commercial_ledger_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo para el clon local commercial_ledger_test';
  END IF;
END $$;

SET ROLE service_role;
DO $$ BEGIN
  IF public.audit_commercial_ledger() IS DISTINCT FROM '{
    "accounts":0,"checked":0,"ledger_entries":0,"checked_entries":0,
    "invalid_accounts":0,"invalid_entries":0,"invalid_requests":0,"invalid_transfers":0,"invalid_games":0,
    "wallet_cents":0,"ledger_cents":0,"difference_cents":0,"rake_cents":0,"volume_24h_cents":0,
    "alerts_created":0}'::jsonb THEN RAISE EXCEPTION 'Inventario vacío incorrecto'; END IF;
END $$;
RESET ROLE;

-- El límite habitual de una página es de 1.000. Las cuentas con actividad
-- están al final del inventario y deben incluirse aunque sobren filas vacías.
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
CREATE SCHEMA qa;
GRANT USAGE ON SCHEMA qa TO authenticated;
CREATE FUNCTION qa.uid(i int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('87000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid
$$;
INSERT INTO auth.users(id,email) SELECT qa.uid(i),'qa'||i||'@ledger.invalid' FROM generate_series(1,1205) i;
UPDATE public.profiles SET role='admin' WHERE id=qa.uid(1);
INSERT INTO public.tables(id,name,game_type) VALUES(qa.uid(1),'Control comercial','Mesa');
INSERT INTO public.games(id,table_id,status) VALUES(qa.uid(2),qa.uid(1),'in_progress');
UPDATE public.feature_flags SET enabled=true WHERE key='transfers_enabled';
DO $$
DECLARE
  u uuid;
  r jsonb;
  op uuid := gen_random_uuid();
BEGIN
  FOREACH u IN ARRAY ARRAY[qa.uid(1204),qa.uid(1205)] LOOP
    IF public.process_ledger_entry(u,200000,'deposit','credit')->>'success' IS DISTINCT FROM 'true'
       OR public.process_ledger_entry(u,50000,'bet','debit',qa.uid(2),NULL,NULL,'qa-bet')->>'success'
         IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Depósito o apuesta fallidos'; END IF;
  END LOOP;
  r:=public.audit_commercial_ledger();
  IF NOT r @> '{"invalid_games":0,"accounts":1205,"checked":1205,"wallet_cents":300000,"alerts_created":0}' THEN
    RAISE EXCEPTION 'La partida en curso no es un descuadre %',r;
  END IF;
  FOR attempt IN 1..2 LOOP
    IF public.award_pot(qa.uid(1204),95000,5000,qa.uid(2),NULL,'{"operation_id":"qa-win"}')->>'success'
        IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio rechazado'; END IF;
  END LOOP;
  UPDATE public.games SET status='finished' WHERE id=qa.uid(2);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',qa.uid(1204),'role','authenticated')::text,true);
  IF public.transfer_from_wallet(gen_random_uuid(),qa.uid(1205),300000)->>'error' IS NULL
    THEN RAISE EXCEPTION 'Se aceptó saldo insuficiente'; END IF;
  FOR attempt IN 1..2 LOOP
    r:=public.transfer_from_wallet(op,qa.uid(1205),100000);
    IF r->>'success' IS DISTINCT FROM 'true' OR (r->>'idempotent')::boolean IS DISTINCT FROM (attempt=2)
      THEN RAISE EXCEPTION 'Envío o reintento rechazado'; END IF;
  END LOOP;
END $$;
CREATE TEMP TABLE initial AS SELECT public.audit_commercial_ledger() AS report;
GRANT SELECT ON initial TO authenticated;
DO $$ BEGIN
  IF (SELECT report FROM initial) IS DISTINCT FROM '{
    "accounts":1205,"checked":1205,"ledger_entries":8,"checked_entries":8,
    "invalid_accounts":0,"invalid_entries":0,"invalid_requests":0,"invalid_transfers":0,"invalid_games":0,
    "wallet_cents":395000,"ledger_cents":395000,"difference_cents":0,"rake_cents":5000,
    "volume_24h_cents":100000,"alerts_created":0}'::jsonb
    OR EXISTS(SELECT FROM public.server_alerts WHERE category='discrepancy') THEN
    RAISE EXCEPTION 'Informe incompleto o cálculo inválido %',(SELECT report FROM initial); END IF;
  IF has_function_privilege('anon','public.commercial_ledger_snapshot()','EXECUTE')
    OR has_function_privilege('anon','public.audit_commercial_ledger()','EXECUTE')
    OR has_function_privilege('authenticated','public.audit_commercial_ledger()','EXECUTE')
    OR has_function_privilege('authenticated','public.commercial_ledger_report()','EXECUTE')
    OR has_function_privilege('service_role','public.commercial_ledger_report()','EXECUTE') THEN
    RAISE EXCEPTION 'Permisos excesivos de conciliación'; END IF;
END $$;
SET ROLE authenticated;
DO $$
DECLARE i int;
BEGIN
  FOR i IN 1..3 LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',qa.uid(CASE WHEN i=2 THEN 2 ELSE 1 END),
      'role','authenticated','aal',CASE WHEN i=1 THEN 'aal1' ELSE 'aal2' END)::text,true);
    IF i<3 THEN
      BEGIN
        PERFORM public.commercial_ledger_snapshot();
        RAISE EXCEPTION 'Se consultó sin rol o segundo factor';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    ELSIF public.commercial_ledger_snapshot() IS DISTINCT FROM (SELECT report-'alerts_created' FROM initial) THEN
      RAISE EXCEPTION 'El panel recibe otro corte o datos privados';
    END IF;
  END LOOP;
END $$;
RESET ROLE;

-- El formato antiguo abonaba el neto y guardaba la comisión en el recibo.
-- Algunas versiones solo guardaron el identificador en la referencia.
BEGIN;
DO $$
DECLARE i integer; g uuid; r jsonb;
BEGIN
  FOR i IN 3..5 LOOP
    g:=qa.uid(i);
    INSERT INTO public.games(id,table_id,status) VALUES(g,qa.uid(1),'in_progress');
    PERFORM public.process_ledger_entry(qa.uid(1204),10000,'bet','debit',g,NULL,NULL,'apuesta-'||g);
    PERFORM public.process_ledger_entry(qa.uid(1204),CASE WHEN i=4 THEN 10000 ELSE 9500 END,'win','credit',g,
      NULL,NULL,g::text,NULL,NULL,jsonb_build_object('game_id',g,'rake_cents',CASE WHEN i=4 THEN 0 ELSE 500 END,'gross_pot',CASE WHEN i=5 THEN 9999 ELSE 10000 END));
    UPDATE public.games SET status='finished' WHERE id=g;
    r:=public.commercial_ledger_report();
    IF (r->>'invalid_games')::int IS DISTINCT FROM (CASE WHEN i=5 THEN 1 ELSE 0 END)
      OR (r->>'rake_cents')::int IS DISTINCT FROM 5500
      OR NOT r @> '{"invalid_entries":0,"invalid_accounts":0,"difference_cents":0}' THEN
      RAISE EXCEPTION 'Conciliación incorrecta del recibo histórico %: %',i,r;
    END IF;
  END LOOP;
END $$;
-- Solo la vista reproduce los identificadores nulos. Las escrituras actuales
-- exigen una partida válida, incluso en el clon de pruebas.
ALTER TABLE public.ledger RENAME TO ledger_fixture;
CREATE VIEW public.ledger AS
  SELECT id,user_id,CASE WHEN type='win' AND game_id=qa.uid(3) THEN NULL ELSE game_id END AS game_id,
    type,direction,amount_cents,status,sequence,created_at,metadata,counterpart_id,approved_by,
    reference_id,balance_before_cents,balance_after_cents FROM public.ledger_fixture;
DO $$ BEGIN
  IF NOT public.commercial_ledger_report() @> '{"invalid_entries":0,"invalid_games":1,"rake_cents":5500}' THEN
    RAISE EXCEPTION 'Se perdió el premio histórico sin game_id';
  END IF;
END $$;
ROLLBACK;

-- Alterar solo la lectura del clon. El dinero se movió únicamente mediante RPC.
BEGIN;
ALTER TABLE public.wallets RENAME TO wallets_fixture;
CREATE VIEW public.wallets AS SELECT user_id,balance_cents+CASE user_id
  WHEN qa.uid(1204) THEN 500 WHEN qa.uid(1205) THEN -500 ELSE 0 END AS balance_cents FROM public.wallets_fixture;
CREATE FUNCTION pg_temp.reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Fallo simulado de auditoría' USING ERRCODE='P1234'; END $$;
CREATE TRIGGER reject_audit BEFORE INSERT ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_audit();
DO $$ BEGIN
  BEGIN PERFORM public.audit_commercial_ledger(); RAISE EXCEPTION 'Se omitió la auditoría';
  EXCEPTION WHEN SQLSTATE 'P1234' THEN NULL; END;
  IF EXISTS(SELECT FROM public.server_alerts WHERE category='discrepancy') THEN RAISE EXCEPTION 'Aviso sin auditoría'; END IF;
END $$;
DROP TRIGGER reject_audit ON public.admin_audit_log;
DO $$ DECLARE r jsonb; BEGIN
  r:=public.audit_commercial_ledger();
  IF r IS DISTINCT FROM (SELECT report||'{"invalid_accounts":2,"alerts_created":2}' FROM initial)
    OR public.audit_commercial_ledger() IS DISTINCT FROM (r||'{"alerts_created":0}')
    OR (SELECT count(DISTINCT player_id) FROM public.server_alerts WHERE category='discrepancy'
      AND severity='critical' AND player_id IN (qa.uid(1204),qa.uid(1205)))<>2
    OR (SELECT count(*) FROM public.admin_audit_log WHERE actor_kind='system' AND admin_id IS NULL
      AND action='SYSTEM_INTEGRITY_ALERT')<>2 THEN
    RAISE EXCEPTION 'Diferencias compensadas, aviso repetido o auditoría incorrecta %',r;
  END IF;
END $$;
ROLLBACK;

-- Faltan una billetera y un recibo. Ambos asientos son de un único envío.
BEGIN;
ALTER TABLE public.wallets RENAME TO wallets_fixture;
CREATE VIEW public.wallets AS SELECT * FROM public.wallets_fixture WHERE user_id<>qa.uid(1205);
ALTER TABLE public.player_transfers RENAME TO transfers_fixture;
CREATE VIEW public.player_transfers AS SELECT * FROM public.transfers_fixture WHERE false;
DO $$ DECLARE r jsonb := public.audit_commercial_ledger(); BEGIN
  IF (r->>'invalid_transfers')::int<>1 OR NOT r @> '{"invalid_accounts":1,"difference_cents":250000,"checked":1205}'
    THEN RAISE EXCEPTION 'Falta una billetera o un recibo %',r; END IF;
END $$;
ROLLBACK;
BEGIN;
ALTER TABLE public.player_transfers RENAME TO transfers_fixture;
CREATE VIEW public.player_transfers AS
  SELECT operation_id,sender_id,recipient_id,amount_cents,sender_balance_after,
    debit_ledger_id,debit_ledger_id AS credit_ledger_id FROM public.transfers_fixture;
DO $$ DECLARE r jsonb := public.audit_commercial_ledger(); BEGIN
  IF NOT r @> '{"invalid_transfers":1,"difference_cents":0,"alerts_created":1}' THEN
    RAISE EXCEPTION 'No se detectó un recibo con abono equivocado %',r; END IF;
END $$;
ROLLBACK;
BEGIN;
ALTER TABLE public.ledger RENAME TO ledger_fixture;
CREATE VIEW public.ledger AS
  SELECT id,user_id,game_id,type,direction,amount_cents,status,sequence,created_at,metadata,counterpart_id,approved_by,
    CASE WHEN type='win' THEN 'qa-bet' ELSE reference_id END AS reference_id,
    CASE WHEN type='deposit' THEN 100 ELSE balance_before_cents END AS balance_before_cents,balance_after_cents
  FROM public.ledger_fixture;
DO $$ DECLARE r jsonb := public.audit_commercial_ledger(); BEGIN
  IF NOT r @> '{"invalid_entries":4,"invalid_games":1,"difference_cents":0}' THEN
    RAISE EXCEPTION 'Referencia repetida o discontinuidad no detectada %',r; END IF;
END $$;
ROLLBACK;
BEGIN;
ALTER TABLE public.ledger RENAME TO ledger_fixture;
CREATE VIEW public.ledger AS SELECT * FROM public.ledger_fixture WHERE type<>'rake';
DO $$ DECLARE r jsonb := public.audit_commercial_ledger(); BEGIN
  IF NOT r @> '{"invalid_games":1,"difference_cents":5000}' THEN RAISE EXCEPTION 'Premio sin comisión %',r; END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
  IF public.audit_commercial_ledger() IS DISTINCT FROM (SELECT report FROM initial)
    OR (SELECT count(*) FROM public.player_transfers)<>1
    OR (SELECT count(*) FROM public.ledger)<>8 THEN RAISE EXCEPTION 'El barrido alteró los movimientos'; END IF;
END $$;

-- Dos decisiones reales dejan el mismo saldo. Un importe que no coincida
-- con la decisión debe generar un aviso incluso con la billetera cuadrada.
INSERT INTO public.deposit_requests(id,user_id,amount_cents) VALUES
  (qa.uid(31),qa.uid(2),1000000),(qa.uid(32),qa.uid(2),1000000);
INSERT INTO public.withdrawal_requests(id,user_id,amount_cents) VALUES
  (qa.uid(33),qa.uid(2),1000000),(qa.uid(34),qa.uid(2),1000000);
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',qa.uid(1),'role','authenticated','aal','aal2')::text,true);
  IF public.process_admin_transaction(qa.uid(31),'completed')->>'success' IS DISTINCT FROM 'true'
    OR public.process_admin_transaction(qa.uid(31),'completed')->>'error' IS NULL
    OR public.process_admin_transaction(qa.uid(32),'failed')->>'success' IS DISTINCT FROM 'true'
    OR public.process_admin_transaction(qa.uid(33),'completed')->>'success' IS DISTINCT FROM 'true'
    OR public.process_admin_transaction(qa.uid(34),'completed')->>'error' IS NULL THEN
    RAISE EXCEPTION 'Falló la aprobación, el rechazo, el reintento o el control de saldo insuficiente';
  END IF;
END $$;
RESET ROLE;
CREATE TEMP TABLE settled AS SELECT public.audit_commercial_ledger() AS report;
DO $$ BEGIN
  IF (SELECT report FROM settled) IS DISTINCT FROM
    (SELECT report||'{"ledger_entries":10,"checked_entries":10}'::jsonb FROM initial)
    THEN RAISE EXCEPTION 'Falsa alarma por una solicitud correcta, rechazada o pendiente'; END IF;
END $$;
BEGIN;
ALTER TABLE public.deposit_requests RENAME TO deposits_fixture;
CREATE VIEW public.deposit_requests AS
  SELECT id,user_id,amount_cents+100000 AS amount_cents,status,reviewed_by,reviewed_at FROM public.deposits_fixture;
DO $$ DECLARE r jsonb := public.audit_commercial_ledger(); BEGIN
  IF NOT r @> '{"difference_cents":0,"alerts_created":1,"invalid_requests":1}'
    OR public.audit_commercial_ledger() IS DISTINCT FROM (r||'{"alerts_created":0}')
    OR (SELECT count(*) FROM public.server_alerts WHERE category='discrepancy' AND severity='critical'
      AND metadata @> '{"invalid_requests":1}' AND message LIKE '%recargas y retiros (1)%')<>1
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='SYSTEM_INTEGRITY_ALERT'
      AND details @> '{"invalid_requests":1}')<>1 THEN
    RAISE EXCEPTION 'Recarga aprobada con importe distinto al asiento sin alerta única %',r;
  END IF;
END $$;
ROLLBACK;

-- Variar solo la solicitud en la vista. Los saldos, los asientos y las
-- decisiones reales permanecen intactos durante todos los casos.
BEGIN;
ALTER TABLE public.withdrawal_requests RENAME TO withdrawals_fixture;
CREATE VIEW public.withdrawal_requests AS
  WITH scenario AS (SELECT current_setting('qa.retiro') AS fault)
  SELECT id,
    CASE WHEN fault='titular' THEN qa.uid(3) ELSE user_id END AS user_id,
    CASE WHEN fault='importe' THEN amount_cents+100000 ELSE amount_cents END AS amount_cents,
    CASE WHEN fault IN ('pending','rejected') THEN fault ELSE status END AS status,
    CASE WHEN fault='revisor' THEN qa.uid(3) ELSE reviewed_by END AS reviewed_by,
    CASE WHEN fault='fecha' THEN NULL ELSE reviewed_at END AS reviewed_at
  FROM public.withdrawals_fixture CROSS JOIN scenario WHERE id=qa.uid(33) AND fault<>'sin solicitud'
  UNION ALL
  SELECT CASE WHEN fault='colisión' THEN qa.uid(31) ELSE qa.uid(34) END,
    qa.uid(2),1000000,'approved',qa.uid(1),now()
  FROM scenario WHERE fault IN ('sin débito','colisión');
DO $$
DECLARE fault text; r jsonb;
BEGIN
  FOREACH fault IN ARRAY ARRAY['titular','importe','revisor','fecha','pending','rejected','sin solicitud','sin débito','colisión'] LOOP
    PERFORM set_config('qa.retiro',fault,true);
    r:=public.commercial_ledger_report()-'affected';
    IF r IS DISTINCT FROM (SELECT (report-'alerts_created')||'{"invalid_requests":1}' FROM settled) THEN
      RAISE EXCEPTION 'Conciliación incorrecta para el retiro de prueba (%) %',fault,r;
    END IF;
  END LOOP;
END $$;
ROLLBACK;
DO $$ BEGIN
  IF public.audit_commercial_ledger() IS DISTINCT FROM (SELECT report FROM settled)
    OR (SELECT count(*) FROM public.ledger)<>10 OR (SELECT count(*) FROM public.admin_audit_log
      WHERE action IN ('transaction_approved','transaction_rejected'))<>3 THEN
    RAISE EXCEPTION 'La revisión alteró el saldo, los movimientos o las decisiones';
  END IF;
END $$;
