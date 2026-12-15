\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'beta_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local de Beta 1';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  VALUES ('73000000-0000-4000-8000-000000000001','573001234567',now(),'prueba');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"73000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
RESET ROLE;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('local',true,now()-interval '1 hour',now()+interval '30 days');

INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  VALUES ('73000000-0000-4000-8000-000000000002','573001234568',now(),'prueba');
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"73000000-0000-4000-8000-000000000002","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
RESET ROLE;

-- Dos altas, dos reintentos de la misma recarga y dos confirmaciones
-- con identificadores distintos sobre el único cupo del segundo jugador.
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  c text; holder int; waiter int; deadline timestamptz;
  player_id uuid; kind text; first_id uuid; retry_id uuid;
  original jsonb; retry jsonb;
BEGIN
  FOR player_id,kind,first_id,retry_id IN VALUES
    ('73000000-0000-4000-8000-000000000001'::uuid,'welcome',NULL::uuid,NULL::uuid),
    ('73000000-0000-4000-8000-000000000001','recharge','74000000-0000-4000-8000-000000000001','74000000-0000-4000-8000-000000000001'),
    ('73000000-0000-4000-8000-000000000002','recharge','74000000-0000-4000-8000-000000000002','74000000-0000-4000-8000-000000000003')
  LOOP
    FOREACH c IN ARRAY ARRAY['first','retry'] LOOP
      PERFORM extensions.dblink_connect(c,conn);
      PERFORM extensions.dblink_exec(c,'SET statement_timeout = 6000');
      PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
      PERFORM extensions.dblink_exec(c,format('SET request.jwt.claims = %L',
        jsonb_build_object('sub',player_id,'role','authenticated')));
    END LOOP;
    SELECT pid INTO holder FROM extensions.dblink('first','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('retry','SELECT pg_backend_pid()') t(pid int);
    PERFORM extensions.dblink_exec('first','BEGIN');
    SELECT r INTO STRICT original FROM extensions.dblink('first',
      format('SELECT public.claim_beta_credit(%L,%L)',kind,first_id)) t(r jsonb);
    PERFORM extensions.dblink_send_query('retry',format('SELECT public.claim_beta_credit(%L,%L)',kind,retry_id));
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('retry')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'Sin contención real';
      END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('first','COMMIT');
    BEGIN
      SELECT r INTO STRICT retry FROM extensions.dblink_get_result('retry') t(r jsonb);
      IF first_id IS DISTINCT FROM retry_id OR original IS DISTINCT FROM retry THEN
        RAISE EXCEPTION 'Segundo abono indebido o recibo inconsistente';
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      IF first_id IS NOT DISTINCT FROM retry_id OR SQLERRM NOT LIKE 'Ya utilizaste tu recarga%' THEN RAISE; END IF;
    END;
    PERFORM extensions.dblink_disconnect('first');
    PERFORM extensions.dblink_disconnect('retry');
    IF original->>'success' IS DISTINCT FROM 'true'
       OR (SELECT count(*) FROM public.ledger WHERE user_id=player_id AND type='demo_'||kind) <> 1
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=player_id)
         IS DISTINCT FROM (CASE kind WHEN 'welcome' THEN 1600000000 ELSE 3200000000 END) THEN
      RAISE EXCEPTION 'Saldo duplicado o truncado';
    END IF;
  END LOOP;
END $$;
