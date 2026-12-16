\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'beta_transfer_races' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon local de transferencias demo';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');

-- Los primeros 64 bits de cada UUID deben diferir para probar bloqueos por cuenta.
CREATE FUNCTION pg_temp.player(n int) RETURNS uuid LANGUAGE sql AS $$
  SELECT ('7600000'||n||'-0000-4000-8000-00000000000'||n)::uuid
$$;
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT pg_temp.player(n),'57300123456'||n,now(),'prueba' FROM generate_series(1,8) n;
SET ROLE authenticated;
DO $$ BEGIN
  FOR n IN 1..8 LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.player(n),'role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
UPDATE public.profiles SET username='Jugador'||right(id::text,1);

-- Cada carrera tiene dos cuentas nuevas. La primera transacción retiene los
-- bloqueos hasta verificar que la segunda petición espera de verdad.
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  c text; holder int; waiter int; deadline timestamptz;
  a uuid; b uuid; op uuid; lease_a uuid; lease_b uuid;
  first_sql text; second_sql text; original jsonb; result jsonb; delta bigint;
BEGIN
  FOR n IN 1..4 LOOP
    a:=pg_temp.player(2*n-1);
    b:=pg_temp.player(2*n);
    op:=gen_random_uuid();
    FOREACH c IN ARRAY ARRAY['first','second'] LOOP
      PERFORM extensions.dblink_connect(c,conn);
      PERFORM extensions.dblink_exec(c,'SET statement_timeout = 6000');
      IF n=4 AND c='first' THEN
        PERFORM extensions.dblink_exec(c,'SET ROLE service_role');
      ELSE
        PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
        PERFORM extensions.dblink_exec(c,format('SET request.jwt.claims = %L',
          jsonb_build_object('sub',CASE WHEN n=3 AND c='second' THEN b ELSE a END,'role','authenticated')));
      END IF;
    END LOOP;
    SELECT pid INTO holder FROM extensions.dblink('first','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('second','SELECT pg_backend_pid()') t(pid int);

    -- 1. Dos operaciones distintas desde la billetera.
    first_sql:=format('SELECT public.transfer_beta_wallet(%L,%L,5000000)',op,b);
    second_sql:=format('SELECT public.transfer_beta_wallet(%L,%L,100000)',gen_random_uuid(),b);
    IF n=2 THEN
      -- 2. Reintento concurrente del mismo envío.
      second_sql:=first_sql;
    ELSIF n=3 THEN
      -- 3. A envía a B y B a A. Recibir no consume el cupo propio.
      second_sql:=format('SELECT public.transfer_beta_wallet(%L,%L,100000)',gen_random_uuid(),a);
    ELSIF n=4 THEN
      -- 4. El jugador envía en mesa y sale mientras intenta enviar desde la
      -- billetera. Al liberarse la cuenta ya no hay asientos que lo impidan.
      lease_a:=gen_random_uuid();
      lease_b:=gen_random_uuid();
      SELECT r INTO STRICT result FROM extensions.dblink('first',format(
        'SELECT public.reserve_beta_seat(%L,''sala'',''local'',5000000,%L)',a,lease_a)) t(r jsonb);
      IF result IS NULL THEN RAISE EXCEPTION 'Reserva de A rechazada'; END IF;
      SELECT r INTO STRICT result FROM extensions.dblink('first',format(
        'SELECT public.reserve_beta_seat(%L,''sala'',''local'',5000000,%L)',b,lease_b)) t(r jsonb);
      IF result IS NULL THEN RAISE EXCEPTION 'Reserva de B rechazada'; END IF;
      first_sql:=format('SELECT public.transfer_beta_table(%L,%L,%L,5000000,''sala'',%L,%L,5000000,''local'',%L)',
                        op,a,b,lease_a,lease_b,'Jugador'||(2*n));
    END IF;

    PERFORM extensions.dblink_exec('first','BEGIN');
    SELECT r INTO STRICT original FROM extensions.dblink('first',first_sql) t(r jsonb);
    IF original->>'success' IS DISTINCT FROM 'true' OR original->>'idempotent' IS DISTINCT FROM 'false'
      THEN RAISE EXCEPTION 'Primer envío no confirmado en carrera %',n; END IF;
    IF n=4 THEN
      PERFORM extensions.dblink_exec('first','DELETE FROM public.table_seats WHERE room_id=''sala''');
    END IF;
    PERFORM extensions.dblink_send_query('second',second_sql);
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
      IF n IN (1,4) THEN RAISE EXCEPTION 'Se permitió el segundo envío en carrera %',n; END IF;
      IF n=2 AND (result->>'idempotent' IS DISTINCT FROM 'true'
           OR (result-'idempotent') IS DISTINCT FROM (original-'idempotent'))
        THEN RAISE EXCEPTION 'El reintento no recuperó el recibo'; END IF;
      IF n=3 AND (result->>'success' IS DISTINCT FROM 'true' OR result->>'idempotent' IS DISTINCT FROM 'false')
        THEN RAISE EXCEPTION 'Recibir consumió el cupo de envío de B'; END IF;
    EXCEPTION WHEN OTHERS THEN
      IF n NOT IN (1,4) OR SQLERRM NOT LIKE 'Envío ya utilizado%' THEN RAISE; END IF;
    END;
    PERFORM extensions.dblink_disconnect('first');
    PERFORM extensions.dblink_disconnect('second');

    delta:=CASE WHEN n=3 THEN 4900000 ELSE 5000000 END;
    IF coalesce(original->>'display_reference','') !~ '^TRF-[1-9][0-9]*$'
       OR (n=3 AND original->>'display_reference'=result->>'display_reference')
    THEN RAISE EXCEPTION 'Referencias inconsistentes en carrera %',n; END IF;
    IF (SELECT count(*) FROM public.player_transfers WHERE sender_id IN (a,b)) <> (CASE WHEN n=3 THEN 2 ELSE 1 END)
      OR (SELECT count(*) FROM public.ledger WHERE user_id IN (a,b) AND type='demo_transfer') <> (CASE WHEN n=3 THEN 4 ELSE 2 END)
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=a) IS DISTINCT FROM 1600000000-delta
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=b) IS DISTINCT FROM 1600000000+delta
      OR EXISTS (SELECT FROM public.wallets w WHERE w.user_id IN (a,b) AND w.balance_cents IS DISTINCT FROM
        (SELECT sum(CASE l.direction WHEN 'credit' THEN l.amount_cents ELSE -l.amount_cents END)
         FROM public.ledger l WHERE l.user_id=w.user_id))
    THEN RAISE EXCEPTION 'Transferencias, ledger o saldos inconsistentes en carrera %',n; END IF;
  END LOOP;
END $$;
