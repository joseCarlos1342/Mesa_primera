\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'commercial_ledger_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo para el clon local commercial_ledger_races';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO auth.users(id,email) VALUES('87000000-0000-4000-8000-000000000001','qa@audit.invalid');
SET statement_timeout='20s';

-- Reproducir la comparación partida en dos consultas. Un depósito legítimo
-- confirmado entre ambas provoca una diferencia ficticia de 100.000 centavos.
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
    current_setting('port'),current_database());
  charge text := $rpc$SELECT public.process_ledger_entry('87000000-0000-4000-8000-000000000001',
    100000,'deposit','credit',NULL,NULL,NULL,'aviso-1')$rpc$;
  before_report jsonb;
  during_report jsonb;
  after_report jsonb;
  receipt jsonb;
  old_wallet bigint;
  new_ledger bigint;
BEGIN
  PERFORM extensions.dblink_connect('reader',conn);
  PERFORM extensions.dblink_connect('writer',conn);
  PERFORM extensions.dblink_exec('reader',$q$SET ROLE service_role; SET request.jwt.claims='{"role":"service_role"}'$q$);
  PERFORM extensions.dblink_exec('writer','SET ROLE service_role; BEGIN');
  SELECT r INTO STRICT old_wallet FROM extensions.dblink('reader','SELECT public.get_total_users_balance()') t(r bigint);
  SELECT r INTO STRICT before_report FROM extensions.dblink('reader','SELECT public.audit_commercial_ledger()') t(r jsonb);
  SELECT r INTO STRICT receipt FROM extensions.dblink('writer',charge) t(r jsonb);
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falló la recarga de prueba'; END IF;
  SELECT r INTO STRICT during_report FROM extensions.dblink('reader','SELECT public.audit_commercial_ledger()') t(r jsonb);
  PERFORM extensions.dblink_exec('writer','COMMIT');
  IF (receipt||'{"idempotent":true}'::jsonb) IS DISTINCT FROM (SELECT r FROM extensions.dblink('writer',charge) t(r jsonb)) THEN
    RAISE EXCEPTION 'El recibo de recarga cambió tras el reintento';
  END IF;
  SELECT r INTO STRICT new_ledger FROM extensions.dblink('reader','SELECT public.get_ledger_net_balance()') t(r bigint);
  SELECT r INTO STRICT after_report FROM extensions.dblink('reader','SELECT public.audit_commercial_ledger()') t(r jsonb);
  IF new_ledger-old_wallet IS DISTINCT FROM 100000 OR before_report IS DISTINCT FROM during_report
    OR NOT before_report @> '{"checked":1,"wallet_cents":0,"ledger_cents":0,"alerts_created":0,"difference_cents":0}'
    OR after_report IS DISTINCT FROM (before_report||'{"wallet_cents":100000,"ledger_cents":100000,"ledger_entries":1,"checked_entries":1}')
    OR EXISTS (SELECT FROM public.server_alerts WHERE category='discrepancy') THEN
    RAISE EXCEPTION 'Descuadre ficticio o recarga duplicada';
  END IF;
END $$;

-- Dos revisores de la misma recarga y el barrido horario. Mantener abierta
-- la primera aprobación hasta observar que la segunda espera por ella.
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id,email) VALUES('87000000-0000-4000-8000-000000000002','admin@audit.invalid');
UPDATE public.profiles SET role='admin' WHERE id='87000000-0000-4000-8000-000000000002';
INSERT INTO public.deposit_requests(id,user_id,amount_cents) VALUES
  ('87000000-0000-4000-8000-000000000003','87000000-0000-4000-8000-000000000001',1000000);
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
    current_setting('port'),current_database());
  reviewer text := $q$SET ROLE authenticated;
    SET request.jwt.claims='{"role":"authenticated","aal":"aal2","sub":"87000000-0000-4000-8000-000000000002"}'$q$;
  approve text := $q$SELECT public.process_admin_transaction('87000000-0000-4000-8000-000000000003','completed')$q$;
  scan text := 'SELECT public.audit_commercial_ledger()';
  before_report jsonb; during_report jsonb; after_report jsonb;
  first_receipt jsonb; second_receipt jsonb; first_pid int; second_pid int;
  deadline timestamptz;
BEGIN
  PERFORM extensions.dblink_connect('first',conn);
  PERFORM extensions.dblink_connect('second',conn);
  PERFORM extensions.dblink_exec('first',reviewer||'; BEGIN');
  PERFORM extensions.dblink_exec('second',reviewer);
  SELECT r INTO STRICT before_report FROM extensions.dblink('reader',scan) t(r jsonb);
  SELECT pid INTO STRICT first_pid FROM extensions.dblink('first','SELECT pg_backend_pid()') t(pid int);
  SELECT pid INTO STRICT second_pid FROM extensions.dblink('second','SELECT pg_backend_pid()') t(pid int);
  SELECT r INTO STRICT first_receipt FROM extensions.dblink('first',approve) t(r jsonb);
  PERFORM extensions.dblink_send_query('second',approve);
  deadline:=clock_timestamp()+interval '5 seconds';
  WHILE NOT first_pid=ANY(pg_blocking_pids(second_pid)) LOOP
    IF extensions.dblink_is_busy('second')=0 OR clock_timestamp()>=deadline THEN
      RAISE EXCEPTION 'Las aprobaciones no compiten por la misma solicitud';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  SELECT r INTO STRICT during_report FROM extensions.dblink('reader',scan) t(r jsonb);
  PERFORM extensions.dblink_exec('first','COMMIT');
  SELECT r INTO STRICT second_receipt FROM extensions.dblink_get_result('second') t(r jsonb);
  SELECT r INTO STRICT after_report FROM extensions.dblink('reader',scan) t(r jsonb);
  PERFORM extensions.dblink_disconnect('first');
  PERFORM extensions.dblink_disconnect('second');
  IF first_receipt->>'success' IS DISTINCT FROM 'true' OR second_receipt->>'error' IS NULL
    OR before_report IS DISTINCT FROM during_report
    OR NOT before_report @> '{"invalid_requests":0,"difference_cents":0,"alerts_created":0}'
    OR after_report IS DISTINCT FROM (before_report||'{"wallet_cents":1100000,"ledger_cents":1100000,"ledger_entries":2,"checked_entries":2}')
    OR (SELECT count(*) FROM public.ledger WHERE reference_id='87000000-0000-4000-8000-000000000003')<>1
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='transaction_approved'
      AND target_id='87000000-0000-4000-8000-000000000003')<>1
    OR EXISTS (SELECT FROM public.server_alerts WHERE category='discrepancy') THEN
    RAISE EXCEPTION 'Doble aprobación o falsa alarma durante la recarga';
  END IF;
END $$;

-- Dos motores intentan registrar al mismo tiempo una diferencia de lectura.
ALTER TABLE public.wallets RENAME TO wallets_fixture;
CREATE VIEW public.wallets AS SELECT user_id,
  balance_cents+CASE WHEN user_id='87000000-0000-4000-8000-000000000001' THEN 1 ELSE 0 END AS balance_cents
  FROM public.wallets_fixture;
DO $$
DECLARE
  a int;
  b int;
  first_result jsonb;
  second_result jsonb;
  deadline timestamptz;
BEGIN
  PERFORM extensions.dblink_exec('reader','BEGIN');
  SELECT pid,r INTO STRICT a,first_result FROM extensions.dblink('reader',
    'SELECT pg_backend_pid(),public.audit_commercial_ledger()') t(pid int,r jsonb);
  IF NOT first_result @> '{"difference_cents":-1,"alerts_created":2,"invalid_accounts":1}' THEN
    RAISE EXCEPTION 'Falta la alerta de cuenta o el descuadre general %',first_result;
  END IF;
  SELECT pid INTO STRICT b FROM extensions.dblink('writer','SELECT pg_backend_pid()') t(pid int);
  PERFORM extensions.dblink_send_query('writer','SELECT public.audit_commercial_ledger()');
  deadline:=clock_timestamp()+interval '5 seconds';
  WHILE NOT a=ANY(pg_blocking_pids(b)) LOOP
    IF extensions.dblink_is_busy('writer')=0 OR clock_timestamp()>=deadline THEN
      RAISE EXCEPTION 'Los barridos no compiten por la misma alerta';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('reader','COMMIT');
  SELECT r INTO STRICT second_result FROM extensions.dblink_get_result('writer') t(r jsonb);
  PERFORM extensions.dblink_disconnect('reader');
  PERFORM extensions.dblink_disconnect('writer');
  IF second_result IS DISTINCT FROM (first_result||'{"alerts_created":0}')
    OR (SELECT count(*) FROM public.server_alerts WHERE category='discrepancy')<>2
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='SYSTEM_INTEGRITY_ALERT')<>2
    OR (SELECT count(*) FROM public.ledger)<>2 THEN
    RAISE EXCEPTION 'Repetición de alerta, auditoría o asiento';
  END IF;
END $$;
