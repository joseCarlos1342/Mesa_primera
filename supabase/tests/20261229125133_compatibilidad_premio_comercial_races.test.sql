\set ON_ERROR_STOP on
\ir fixtures/pot_receipts.sql
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
INSERT INTO public.games(id,table_id,status)
  SELECT ('92000000-0000-4000-8000-00000000001'||i)::uuid,'92000000-0000-4000-8000-000000000001','in_progress'
  FROM generate_series(2,4) i;

-- Dos versiones del motor se reintentan entre sí. Una confirmación del
-- cliente anterior debe identificar el mismo crédito que el recibo nuevo.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  u uuid:='92000001-0000-4000-8000-000000000001';
  v uuid:='92000002-0000-4000-8000-000000000001';
  g uuid;
  holder integer;
  waiter integer;
  deadline timestamptz;
  original jsonb;
  retry jsonb;
  initial bigint;
  other_initial bigint;
  pending text;
BEGIN
  PERFORM extensions.dblink_connect('first_client',conn);
  PERFORM extensions.dblink_connect('second_client',conn);
  PERFORM extensions.dblink_exec('first_client','SET statement_timeout=10000; SET ROLE service_role');
  PERFORM extensions.dblink_exec('second_client','SET statement_timeout=10000; SET ROLE service_role');
  SELECT pid INTO STRICT holder FROM extensions.dblink('first_client','SELECT pg_backend_pid()') t(pid integer);
  SELECT pid INTO STRICT waiter FROM extensions.dblink('second_client','SELECT pg_backend_pid()') t(pid integer);
  FOR i IN 1..4 LOOP
    g:=('92000000-0000-4000-8000-00000000001'||i)::uuid;
    SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
    SELECT balance_cents INTO STRICT other_initial FROM public.wallets WHERE user_id=v;
    PERFORM extensions.dblink_exec('first_client','BEGIN');
    pending:=format('SELECT public.award_pot(%L,9500::bigint,500::bigint,%L)',CASE WHEN i=3 THEN v ELSE u END,g);
    IF i=2 THEN
      PERFORM extensions.dblink_exec('first_client',format(
        'UPDATE public.games SET status=''finished'' WHERE id=%L',g));
    ELSIF i=4 THEN
      -- La partida se liquida completa antes de que llegue un pago individual.
      SELECT r INTO STRICT original FROM extensions.dblink('first_client',pending) t(r jsonb);
      pending:=format($q$SELECT public.award_pot(%L,9500,500,%L,NULL,jsonb_build_object('operation_id',%L))$q$,
        v,g,'showdown-'||g||'-v');
    ELSE
      -- En el tercer caso se invierte el orden y cambian también los titulares.
      SELECT r INTO STRICT original FROM extensions.dblink('first_client',format($q$
        SELECT public.award_pot(%L,9500,500,%L,NULL,jsonb_build_object('operation_id',%L))$q$,
        u,g,CASE WHEN i=1 THEN g::text ELSE 'showdown-'||g||'-u' END)) t(r jsonb);
    END IF;
    IF i<>2 AND original->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Sin premio de control %',i; END IF;
    PERFORM extensions.dblink_send_query('second_client',pending);
    deadline:=clock_timestamp()+interval '5 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('second_client')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'La segunda solicitud no esperó la operación en curso %',i;
      END IF;
      PERFORM pg_sleep(0.005);
    END LOOP;
    PERFORM extensions.dblink_exec('first_client','COMMIT');
    SELECT r INTO STRICT retry FROM extensions.dblink_get_result('second_client') t(r jsonb);
    PERFORM * FROM extensions.dblink_get_result('second_client') t(r jsonb);
    IF i=1 AND (retry->>'ledger_id' IS DISTINCT FROM original#>>'{win_result,ledger_id}'
       OR retry->>'new_balance_cents' IS DISTINCT FROM original->>'balance_after'
       OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>2
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial+9500) THEN
      RAISE EXCEPTION 'El cambio de firma perdió o repitió el premio';
    ELSIF i=2 AND (retry->>'error' IS NULL OR EXISTS (SELECT FROM public.ledger WHERE game_id=g)
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial) THEN
      RAISE EXCEPTION 'El premio tardío no respetó el cierre';
    ELSIF i IN (3,4) AND (retry->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict'
       OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>2
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial+9500
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=v) IS DISTINCT FROM other_initial) THEN
      RAISE EXCEPTION 'Se pagó con las dos firmas en la carrera %',i;
    END IF;
  END LOOP;
  PERFORM extensions.dblink_disconnect('second_client');
  PERFORM extensions.dblink_disconnect('first_client');
END $$;
