\set ON_ERROR_STOP on
-- Dos conexiones al clúster privado del ensayo. La segunda necesita ver la preparación.
BEGIN;
\ir fixtures/transfer_receipts.sql
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
COMMIT;

DO $$
DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  sender uuid:='93000003-0000-4000-8000-000000000001';
  recipient uuid:='93000002-0000-4000-8000-000000000001';
  op uuid:='93000000-0000-4000-8000-000000000041';
  order_sql text:=format('SELECT public.transfer_from_wallet(%L,%L,100000)',op,recipient);
  before_sender bigint;
  before_recipient bigint;
  entries bigint;
  notices bigint;
  writer text;
  waiting text;
  holder int;
  waiter int;
  deadline timestamptz;
  receipt jsonb;
  confirmed boolean;
BEGIN
  SELECT balance_cents INTO STRICT before_sender FROM public.wallets WHERE user_id=sender;
  SELECT balance_cents INTO STRICT before_recipient FROM public.wallets WHERE user_id=recipient;
  SELECT count(*) INTO entries FROM public.ledger;
  SELECT count(*) INTO notices FROM public.notifications;
  FOREACH writer IN ARRAY ARRAY['primera','segunda'] LOOP
    PERFORM extensions.dblink_connect(writer,conn);
    PERFORM extensions.dblink_exec(writer,'SET statement_timeout=10000');
    PERFORM extensions.dblink_exec(writer,'SET ROLE authenticated');
    PERFORM extensions.dblink_exec(writer,format('SET request.jwt.claims=%L',
      json_build_object('role','authenticated','sub',sender)));
  END LOOP;

  PERFORM extensions.dblink_exec('primera','BEGIN');
  SELECT r INTO STRICT receipt FROM extensions.dblink('primera',order_sql) AS t(r jsonb);
  IF receipt->>'idempotent' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Falló la orden inicial'; END IF;

  -- La segunda sesión reintenta mientras la primera retiene la orden. Al revertir
  -- la primera, la segunda se convierte en la escritora. Se invierten los papeles.
  FOR step IN 1..2 LOOP
    writer:=CASE step WHEN 1 THEN 'primera' ELSE 'segunda' END;
    waiting:=CASE step WHEN 1 THEN 'segunda' ELSE 'primera' END;
    SELECT pid INTO STRICT holder FROM extensions.dblink(writer,'SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO STRICT waiter FROM extensions.dblink(waiting,'SELECT pg_backend_pid()') t(pid int);
    PERFORM extensions.dblink_exec(waiting,'BEGIN');
    SELECT ok INTO STRICT confirmed FROM extensions.dblink(waiting,
      format('SELECT public.is_my_transfer_confirmed(%L)',op)) t(ok boolean);
    IF confirmed IS DISTINCT FROM false THEN RAISE EXCEPTION 'Se publicó un recibo sin confirmar'; END IF;
    PERFORM extensions.dblink_send_query(waiting,order_sql);
    deadline:=clock_timestamp()+interval '5 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy(waiting)=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'El reintento no esperó a la operación en curso (%)',step;
      END IF;
      PERFORM pg_sleep(0.005);
    END LOOP;
    PERFORM extensions.dblink_exec(writer,CASE step WHEN 1 THEN 'ROLLBACK' ELSE 'COMMIT' END);
    SELECT r INTO STRICT receipt FROM extensions.dblink_get_result(waiting) t(r jsonb);
    PERFORM * FROM extensions.dblink_get_result(waiting) t(r jsonb);
    IF receipt->>'success' IS DISTINCT FROM 'true'
       OR receipt->'idempotent' IS DISTINCT FROM to_jsonb(step=2)
       OR (receipt->>'sender_balance_after')::bigint IS DISTINCT FROM before_sender-100000
       OR receipt ? 'recipient_balance_after' THEN
      RAISE EXCEPTION 'Resultado incorrecto al recuperar la operación (%)',step;
    END IF;
  END LOOP;
  PERFORM extensions.dblink_exec('primera','COMMIT');
  PERFORM extensions.dblink_disconnect('primera');
  PERFORM extensions.dblink_disconnect('segunda');

  IF NOT public._transfer_has_pair(op)
    OR (SELECT count(*) FROM public.ledger)<>entries+2
    OR (SELECT count(*) FROM public.notifications)<>notices+1
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=sender) IS DISTINCT FROM before_sender-100000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id=recipient) IS DISTINCT FROM before_recipient+100000
  THEN RAISE EXCEPTION 'Los reintentos no dejaron exactamente un envío'; END IF;
END $$;
