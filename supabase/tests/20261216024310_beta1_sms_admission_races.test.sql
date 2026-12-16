\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('local',true,now()-interval '1 hour',now()+interval '1 day');
INSERT INTO public.beta_sms_limits(enabled,total_cap,day_cap,phone_cap) VALUES(true,1,1,1);
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  target_name text; ticket uuid; holder int; waiter int; deadline timestamptz;
BEGIN
  PERFORM extensions.dblink_connect('a',conn);
  PERFORM extensions.dblink_connect('b',conn);
  FOR scenario IN 1..2 LOOP
    IF scenario=2 THEN
      -- Queda una sola alta inicial, aunque aún hay margen diario y mensual.
      PERFORM extensions.dblink_exec('a',$q$
        RESET ROLE;
        UPDATE public.beta_campaign SET target='beta1-demo';
        UPDATE public.beta_sms_limits SET total_cap=150,day_cap=30,phone_cap=3;
        INSERT INTO public.beta_sms_attempts(phone_hash,purpose)
          SELECT sha256(n::text::bytea),'register' FROM generate_series(1,19) n;
      $q$);
    END IF;
    target_name:=CASE WHEN scenario=1 THEN 'local' ELSE 'beta1-demo' END;
    PERFORM extensions.dblink_exec('a','SET ROLE service_role; BEGIN');
    PERFORM extensions.dblink_exec('b','SET ROLE service_role; SET statement_timeout=6000');
    SELECT pid INTO holder FROM extensions.dblink('a','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('b','SELECT pg_backend_pid()') t(pid int);
    SELECT id INTO ticket FROM extensions.dblink('a',
      format($q$SELECT public.beta_reserve_sms(%L,'+573000000001','register')$q$,target_name)) t(id uuid);
    IF ticket IS NULL THEN RAISE EXCEPTION 'Falta primera reserva'; END IF;
    PERFORM extensions.dblink_send_query('b',CASE WHEN scenario=1 THEN
      $q$SELECT public.beta_reserve_sms('local','+573000000002','recovery')$q$ ELSE
      $q$SELECT public.beta_reserve_sms('beta1-demo','+573000000002','register')$q$ END);
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('b')=0 OR clock_timestamp()>deadline THEN RAISE EXCEPTION 'No hubo contención'; END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('a','COMMIT');
    SELECT id INTO ticket FROM extensions.dblink_get_result('b') t(id uuid);
    PERFORM * FROM extensions.dblink_get_result('b') t(id uuid);
    IF ticket IS NOT NULL OR (SELECT count(*) FROM public.beta_sms_attempts)<>(CASE WHEN scenario=1 THEN 1 ELSE 21 END)
    THEN RAISE EXCEPTION 'Doble consumo en escenario %',scenario; END IF;
  END LOOP;
  PERFORM extensions.dblink_disconnect('a');
  PERFORM extensions.dblink_disconnect('b');
END $$;
