\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_hand_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local del límite por mano';
  END IF;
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
SET ROLE authenticated;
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

CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
-- Dos subidas por encima del tope conjunto, reintento idéntico y una banda
-- pendiente compitiendo con la última apuesta de la misma mano.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  c text; holder int; waiter int; deadline timestamptz;
  u uuid:='77000001-0000-4000-8000-000000000001';
  winner uuid:='77000002-0000-4000-8000-000000000001';
  g uuid; first_sql text; second_sql text; original jsonb; result jsonb;
BEGIN
  FOR n IN 1..3 LOOP
    g:=('77000000-0000-4000-8000-00000000001'||n)::uuid;
    FOREACH c IN ARRAY ARRAY['first','second'] LOOP
      PERFORM extensions.dblink_connect(c,conn);
      PERFORM extensions.dblink_exec(c,'SET statement_timeout = 6000');
      PERFORM extensions.dblink_exec(c,'SET ROLE service_role');
    END LOOP;
    SELECT pid INTO holder FROM extensions.dblink('first','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('second','SELECT pg_backend_pid()') t(pid int);
    first_sql:=format('SELECT public.process_ledger_entry(%L,6000000,''bet'',''debit'',%L,NULL,NULL,%L)',u,g,'primera-'||n);
    second_sql:=format('SELECT public.process_ledger_entry(%L,4000001,''bet'',''debit'',%L,NULL,NULL,%L)',u,g,'segunda-'||n);
    IF n=2 THEN second_sql:=first_sql;
    ELSIF n=3 THEN
      SELECT r INTO STRICT result FROM extensions.dblink('first',format(
        'SELECT public.process_ledger_entry(%L,500000,''bet'',''debit'',%L,NULL,NULL,%L)',winner,g,'pique:'||g||':1:bet')) t(r jsonb);
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Aporte inicial rechazado'; END IF;
      first_sql:=format('SELECT public.settle_pique_restart(gen_random_uuid(),%L,1,%L,500000,%L)',g,winner,
        jsonb_build_array(jsonb_build_object('user_id',u,'owed_cents',200000,'charged_cents',100000)));
      second_sql:=replace(second_sql,'4000001','9800001');
    END IF;
    PERFORM extensions.dblink_exec('first','BEGIN');
    SELECT r INTO STRICT original FROM extensions.dblink('first',first_sql) t(r jsonb);
    IF original->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Primera operación rechazada'; END IF;
    PERFORM extensions.dblink_send_query('second',second_sql);
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('second')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'Sin contención real en la carrera %',n;
      END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('first','COMMIT');
    SELECT r INTO STRICT result FROM extensions.dblink_get_result('second') t(r jsonb);
    PERFORM extensions.dblink_disconnect('first');
    PERFORM extensions.dblink_disconnect('second');
    IF n=2 THEN
      IF result->>'idempotent' IS DISTINCT FROM 'true' OR result->>'ledger_id' IS DISTINCT FROM original->>'ledger_id'
        THEN RAISE EXCEPTION 'El reintento duplicó un cobro'; END IF;
    ELSIF result->>'error_code' IS DISTINCT FROM 'beta_hand_limit' THEN
      RAISE EXCEPTION 'Dos operaciones rebasaron el tope por mano en la carrera %',n;
    END IF;
    IF (SELECT count(*) FROM public.ledger WHERE game_id=g AND user_id=u)<>1
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM
        (CASE n WHEN 1 THEN 1594000000 WHEN 2 THEN 1588000000 ELSE 1587900000 END)
    THEN RAISE EXCEPTION 'Descuadre después de la carrera %',n; END IF;
  END LOOP;
END $$;
