\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'beta_seat_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local de asientos demo';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('75000000-0000-4000-8000-00000000000'||n)::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,3) n;
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"75000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
SET request.jwt.claims='{"sub":"75000000-0000-4000-8000-000000000002","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
SET request.jwt.claims='{"sub":"75000000-0000-4000-8000-000000000003","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
RESET ROLE;

-- Carrera 1: primero reserva. Carrera 2: primero recarga. Carrera 3: dos salas.
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  c text; holder int; waiter int; deadline timestamptz;
  u uuid; seat text; credit text; result jsonb; expected bigint;
BEGIN
  FOR n IN 1..3 LOOP
    u := ('75000000-0000-4000-8000-00000000000'||n)::uuid;
    seat := format('SELECT public.reserve_beta_seat(%L,''sala'',''local'',5000000,gen_random_uuid())',u);
    credit := 'SELECT public.claim_beta_credit(''recharge'',gen_random_uuid())';
    FOREACH c IN ARRAY ARRAY['first','second'] LOOP
      PERFORM extensions.dblink_connect(c,conn);
      PERFORM extensions.dblink_exec(c,'SET statement_timeout = 6000');
      IF (n=1 AND c='second') OR (n=2 AND c='first') THEN
        PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
        PERFORM extensions.dblink_exec(c,format('SET request.jwt.claims = %L',
          jsonb_build_object('sub',u,'role','authenticated')));
      ELSE
        PERFORM extensions.dblink_exec(c,'SET ROLE service_role');
      END IF;
    END LOOP;
    SELECT pid INTO holder FROM extensions.dblink('first','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('second','SELECT pg_backend_pid()') t(pid int);
    PERFORM extensions.dblink_exec('first','BEGIN');
    SELECT r INTO STRICT result FROM extensions.dblink('first',CASE WHEN n=2 THEN credit ELSE seat END) t(r jsonb);
    IF result IS NULL THEN RAISE EXCEPTION 'Primera operación rechazada'; END IF;
    PERFORM extensions.dblink_send_query('second',CASE n WHEN 1 THEN credit WHEN 2 THEN seat ELSE replace(seat,'sala','otra') END);
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('second')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'Sin contención real en carrera %',n;
      END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('first','COMMIT');
    BEGIN
      SELECT r INTO STRICT result FROM extensions.dblink_get_result('second') t(r jsonb);
      IF n=1 OR (n=3 AND result IS NOT NULL) THEN RAISE EXCEPTION 'Se admitió un segundo asiento o una recarga estando sentado'; END IF;
      IF n=2 AND ((result->>'balance_cents')::bigint IS DISTINCT FROM 3200000000
        OR (result->>'cursor')::bigint IS DISTINCT FROM (SELECT max(sequence) FROM public.ledger WHERE user_id=u))
      THEN RAISE EXCEPTION 'Saldo o cursor anterior a la recarga'; END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      IF n<>1 OR SQLERRM NOT LIKE 'Abono no disponible%' THEN RAISE; END IF;
    END;
    PERFORM extensions.dblink_disconnect('first');
    PERFORM extensions.dblink_disconnect('second');
    expected := CASE WHEN n=2 THEN 3200000000 ELSE 1600000000 END;
    IF (SELECT count(*) FROM public.ledger WHERE user_id=u) <> (CASE WHEN n=2 THEN 2 ELSE 1 END)
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM expected
       OR (SELECT room_id FROM public.table_seats WHERE user_id=u) IS DISTINCT FROM 'sala'
    THEN RAISE EXCEPTION 'Error de conciliación en carrera %',n; END IF;
  END LOOP;
END $$;
