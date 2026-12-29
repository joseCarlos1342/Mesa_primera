\set ON_ERROR_STOP on
\ir fixtures/pot_receipts.sql
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;

-- Ninguno de los dos clientes conoce el resultado del otro. Una referencia de
-- la misma mano no puede pagar dos veces, tampoco si cambia el destinatario.
DO $$
DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  u uuid:='92000001-0000-4000-8000-000000000001';
  other_user uuid:='92000002-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000011';
  holder integer;
  waiter integer;
  deadline timestamptz;
  op text;
  statement text:=$q$SELECT public.award_pot(%L,9500,500,%L,NULL,jsonb_build_object('operation_id',%L))$q$;
  original jsonb;
  retry jsonb;
  initial bigint;
  other_initial bigint;
BEGIN
  PERFORM extensions.dblink_connect('payer',conn);
  PERFORM extensions.dblink_connect('retry',conn);
  PERFORM extensions.dblink_exec('payer','SET statement_timeout=10000; SET ROLE service_role');
  PERFORM extensions.dblink_exec('retry','SET statement_timeout=10000; SET ROLE service_role');
  SELECT pid INTO STRICT holder FROM extensions.dblink('payer','SELECT pg_backend_pid()') AS t(pid integer);
  SELECT pid INTO STRICT waiter FROM extensions.dblink('retry','SELECT pg_backend_pid()') AS t(pid integer);
  FOREACH op IN ARRAY ARRAY['otro-ganador','mismo-ganador','revertido','parcial'] LOOP
    SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
    SELECT balance_cents INTO STRICT other_initial FROM public.wallets WHERE user_id=other_user;
    PERFORM extensions.dblink_exec('payer','BEGIN');
    IF op='parcial' THEN
      SELECT r INTO STRICT original FROM extensions.dblink('payer',format($q$
        SELECT public.process_ledger_entry(%L,10000,'win','credit',%L,NULL,'Ganancia bruta de pozo',
          'pot-win-parcial',NULL,NULL,
          '{"operation_id":"parcial","settlement_operation_id":"parcial","payout_net":9500,"payout_gross":10000}')
        $q$,u,g)) AS t(r jsonb);
    ELSE
      SELECT r INTO STRICT original FROM extensions.dblink('payer',format(statement,u,g,op)) AS t(r jsonb);
    END IF;
    IF original->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Sin control positivo %',op; END IF;
    PERFORM extensions.dblink_send_query('retry',format(statement,
      CASE WHEN op='otro-ganador' THEN other_user ELSE u END,g,op));
    deadline:=clock_timestamp()+interval '5 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('retry')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'El reintento no esperó la confirmación del premio (%)',op;
      END IF;
      PERFORM pg_sleep(0.005);
    END LOOP;
    PERFORM extensions.dblink_exec('payer',CASE WHEN op='revertido' THEN 'ROLLBACK' ELSE 'COMMIT' END);
    SELECT r INTO STRICT retry FROM extensions.dblink_get_result('retry') AS t(r jsonb);
    PERFORM * FROM extensions.dblink_get_result('retry') AS t(r jsonb);

    IF op IN ('otro-ganador','parcial') THEN
      IF retry->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict' THEN RAISE EXCEPTION 'Conflicto ignorado %',op; END IF;
    ELSIF retry->>'success' IS DISTINCT FROM 'true'
       OR (retry->>'idempotent')::boolean IS DISTINCT FROM (op='mismo-ganador')
       OR (op='mismo-ganador' AND (original#>>'{win_result,ledger_id}' IS DISTINCT FROM retry#>>'{win_result,ledger_id}'
           OR original#>>'{rake_result,ledger_id}' IS DISTINCT FROM retry#>>'{rake_result,ledger_id}')) THEN
      RAISE EXCEPTION 'El reintento perdió la identidad del recibo (%)',op;
    END IF;
    IF (SELECT balance_cents FROM public.wallets WHERE user_id=u)
         IS DISTINCT FROM initial+(CASE WHEN op='parcial' THEN 10000 ELSE 9500 END)
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=other_user) IS DISTINCT FROM other_initial
       OR (SELECT count(*) FROM public.ledger WHERE game_id=g AND reference_id IN ('pot-win-'||op,'rake-'||op))
         <>(CASE WHEN op='parcial' THEN 1 ELSE 2 END) THEN
      RAISE EXCEPTION 'Movimientos o saldos incorrectos (%)',op;
    END IF;
  END LOOP;
  PERFORM extensions.dblink_disconnect('retry');
  PERFORM extensions.dblink_disconnect('payer');
END $$;
