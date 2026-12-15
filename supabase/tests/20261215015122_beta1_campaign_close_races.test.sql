\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_close_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de carreras de cierre';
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
  VALUES ('89000000-0000-4000-8000-000000000001','573001234567',now(),'prueba');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"89000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
RESET ROLE;
INSERT INTO public.tables(id,name,game_type,table_category,min_entry_cents,min_pique_cents)
  VALUES ('89000000-0000-4000-8000-000000000010','Cierre','primera','custom',5000000,500000);
INSERT INTO public.games(id,table_id,status)
  VALUES ('89000000-0000-4000-8000-000000000011','89000000-0000-4000-8000-000000000010','in_progress');

-- Las tres escrituras llegan antes del COMMIT y esperan el bloqueo correspondiente.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  holder int; waiter int; deadline timestamptz; operation text;
BEGIN
  PERFORM extensions.dblink_connect('closing',conn);
  PERFORM extensions.dblink_exec('closing','SET statement_timeout=6000');
  SELECT pid INTO holder FROM extensions.dblink('closing','SELECT pg_backend_pid()') t(pid int);
  FOR n IN 1..3 LOOP
    PERFORM extensions.dblink_connect('request',conn);
    PERFORM extensions.dblink_exec('request','SET statement_timeout=6000');
    SELECT pid INTO waiter FROM extensions.dblink('request','SELECT pg_backend_pid()') t(pid int);
    PERFORM extensions.dblink_exec('closing','BEGIN');
    IF n=1 THEN
      PERFORM extensions.dblink_exec('closing','UPDATE public.beta_campaign SET enabled=false');
      PERFORM extensions.dblink_exec('request','SET ROLE authenticated');
      PERFORM extensions.dblink_exec('request',format('SET request.jwt.claims=%L',current_setting('request.jwt.claims')));
      operation:='SELECT public.claim_beta_credit(''recharge'',gen_random_uuid())';
    ELSIF n=2 THEN
      PERFORM extensions.dblink_exec('closing','UPDATE public.beta_campaign SET ends_at=now()-interval ''1 minute''');
      PERFORM extensions.dblink_exec('request','SET ROLE service_role');
      operation:=$q$INSERT INTO public.games(table_id,status) SELECT table_id,'in_progress' FROM public.games RETURNING id$q$;
    ELSE
      PERFORM extensions.dblink_exec('closing','UPDATE public.games SET status=''finished''');
      PERFORM extensions.dblink_exec('request','SET ROLE service_role');
      operation:=$q$SELECT public.process_ledger_entry('89000000-0000-4000-8000-000000000001',100000,
        'bet','debit','89000000-0000-4000-8000-000000000011',NULL,NULL,'ultima')$q$;
    END IF;
    PERFORM extensions.dblink_send_query('request',operation);
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('request')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'Sin contención real en el cierre %',n;
      END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('closing','COMMIT');
    BEGIN
      PERFORM * FROM extensions.dblink_get_result('request') t(result text);
      RAISE EXCEPTION 'Se aceptó la operación % tras el cierre',n;
    EXCEPTION WHEN insufficient_privilege THEN
      IF n=3 THEN RAISE; END IF;
    WHEN SQLSTATE '55000' THEN
      IF n<>3 OR SQLERRM<>'La mano no admite nuevos movimientos' THEN RAISE; END IF;
    END;
    PERFORM extensions.dblink_disconnect('request');
    IF n=1 THEN PERFORM extensions.dblink_exec('closing','UPDATE public.beta_campaign SET enabled=true'); END IF;
  END LOOP;
  PERFORM extensions.dblink_disconnect('closing');
  IF (SELECT count(*) FROM public.games)<>1 OR (SELECT count(*) FROM public.ledger)<>1
     OR (SELECT balance_cents FROM public.wallets) IS DISTINCT FROM 1600000000
  THEN RAISE EXCEPTION 'El cierre concurrente dejó efectos parciales'; END IF;
END $$;
