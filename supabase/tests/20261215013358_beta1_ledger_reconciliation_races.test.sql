\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_reconcile_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de carreras de conciliación';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  VALUES ('88000000-0000-4000-8000-000000000001','573001234566',now(),'prueba');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"88000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
RESET ROLE;

-- El lector toma su instantánea antes del COMMIT y ejecuta la RPC después.
-- Esperar el bloqueo observado, no un retardo estimado del escritor.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  pid_writer int; pid_reader int; deadline timestamptz;
  before_report jsonb; during_report jsonb; after_report jsonb; receipt jsonb;
  charge text:=format('SELECT public.claim_beta_credit(''recharge'',%L)',gen_random_uuid());
BEGIN
  PERFORM extensions.dblink_connect('writer',conn);
  PERFORM extensions.dblink_connect('reader',conn);
  PERFORM extensions.dblink_exec('writer','SET statement_timeout=6000');
  PERFORM extensions.dblink_exec('reader','SET statement_timeout=6000');
  PERFORM extensions.dblink_exec('writer','SET ROLE authenticated');
  PERFORM extensions.dblink_exec('writer',format('SET request.jwt.claims=%L',current_setting('request.jwt.claims')));
  PERFORM extensions.dblink_exec('reader','SET ROLE service_role');
  PERFORM extensions.dblink_exec('reader',$q$SET request.jwt.claims='{"role":"service_role"}'$q$);
  SELECT pid INTO pid_writer FROM extensions.dblink('writer','SELECT pg_backend_pid()') t(pid int);
  SELECT pid INTO pid_reader FROM extensions.dblink('reader','SELECT pg_backend_pid()') t(pid int);
  SELECT r INTO STRICT before_report FROM extensions.dblink('reader','SELECT public.beta_reconcile_ledger()') t(r jsonb);
  PERFORM extensions.dblink_exec('writer','BEGIN');
  PERFORM * FROM extensions.dblink('writer','SELECT pg_advisory_xact_lock(38701)') t(v text);
  SELECT r INTO STRICT receipt FROM extensions.dblink('writer',charge) t(r jsonb);
  PERFORM extensions.dblink_send_query('reader',
    'SELECT public.beta_reconcile_ledger() FROM (SELECT pg_advisory_xact_lock(38701)) AS barrier');
  deadline:=clock_timestamp()+interval '3 seconds';
  WHILE NOT pid_writer=ANY(pg_blocking_pids(pid_reader)) LOOP
    IF extensions.dblink_is_busy('reader')=0 OR clock_timestamp()>deadline THEN
      RAISE EXCEPTION 'No se observó contención en el corte de conciliación';
    END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('writer','COMMIT');
  SELECT r INTO STRICT during_report FROM extensions.dblink_get_result('reader') t(r jsonb);
  PERFORM * FROM extensions.dblink_get_result('reader') t(r jsonb);
  IF receipt IS DISTINCT FROM (SELECT r FROM extensions.dblink('writer',charge) t(r jsonb)) THEN
    RAISE EXCEPTION 'El reintento cambió el recibo';
  END IF;
  SELECT r INTO STRICT after_report FROM extensions.dblink('reader','SELECT public.beta_reconcile_ledger()') t(r jsonb);
  IF NOT before_report @> '{"wallet_cents":1600000000,"ledger_cents":1600000000,"ledger_entries":1}'
    OR before_report IS DISTINCT FROM during_report
    OR after_report IS DISTINCT FROM before_report||'{"wallet_cents":3200000000,"ledger_cents":3200000000,
        "ledger_entries":2,"checked_entries":2}'::jsonb
  THEN RAISE EXCEPTION 'Cortes de recarga inconsistentes %, %, %',before_report,during_report,after_report; END IF;
  PERFORM extensions.dblink_disconnect('reader');
  PERFORM extensions.dblink_disconnect('writer');
END $$;
