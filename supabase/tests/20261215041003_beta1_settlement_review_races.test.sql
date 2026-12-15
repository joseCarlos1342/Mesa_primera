\set ON_ERROR_STOP on
\ir fixtures/beta_settlement.sql
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
-- El premio ya quedó confirmado en otra transacción y aún no llegó saveReplay.
SET ROLE service_role;
SELECT public.process_ledger_entry('91000001-0000-4000-8000-000000000001',500000,'bet','debit',
  '91000000-0000-4000-8000-000000000011',NULL,NULL,'primera');
SELECT public.award_pot('91000001-0000-4000-8000-000000000001',475000,25000,
  '91000000-0000-4000-8000-000000000011',NULL,'{"operation_id":"primero"}');
RESET ROLE;
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  holder int; waiter int; deadline timestamptz;
  g uuid:='91000000-0000-4000-8000-000000000011';
  b uuid:='91000002-0000-4000-8000-000000000001';
  receipt jsonb;
BEGIN
  PERFORM extensions.dblink_connect('bet',conn);
  PERFORM extensions.dblink_connect('close',conn);
  PERFORM extensions.dblink_exec('bet','SET statement_timeout=6000; SET ROLE service_role');
  PERFORM extensions.dblink_exec('close','SET statement_timeout=6000; SET ROLE service_role');
  SELECT pid INTO holder FROM extensions.dblink('bet','SELECT pg_backend_pid()') t(pid int);
  SELECT pid INTO waiter FROM extensions.dblink('close','SELECT pg_backend_pid()') t(pid int);
  PERFORM extensions.dblink_exec('bet','BEGIN');
  SELECT r INTO receipt FROM extensions.dblink('bet',format(
    'SELECT public.process_ledger_entry(%L,100000,''bet'',''debit'',%L,NULL,NULL,''segunda'')',b,g)) t(r jsonb);
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'No se registró la segunda apuesta'; END IF;
  PERFORM extensions.dblink_send_query('close','UPDATE public.games SET status=''finished'' RETURNING id');
  deadline:=clock_timestamp()+interval '3 seconds';
  WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
    IF extensions.dblink_is_busy('close')=0 OR clock_timestamp()>deadline THEN
      RAISE EXCEPTION 'No hubo contención al cerrar';
    END IF;
    PERFORM pg_sleep(.005);
  END LOOP;
  PERFORM extensions.dblink_exec('bet','COMMIT');
  BEGIN
    PERFORM * FROM extensions.dblink_get_result('close') t(id uuid);
    RAISE EXCEPTION 'Una apuesta concurrente quedó fuera del pozo liquidado';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'Liquidación de mano incompleta' THEN RAISE; END IF;
  END;
  PERFORM extensions.dblink_disconnect('bet');
  PERFORM extensions.dblink_disconnect('close');
  IF (SELECT status FROM public.games WHERE id=g) IS DISTINCT FROM 'in_progress'
     OR (SELECT finished_at FROM public.games WHERE id=g) IS NOT NULL
     OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>4
     OR public.process_ledger_entry(b,100000,'bet','debit',g,NULL,NULL,'segunda')->>'idempotent' IS DISTINCT FROM 'true'
     THEN RAISE EXCEPTION 'El rechazo del cierre alteró los recibos'; END IF;
  -- Una segunda liquidación verificada, nunca un ajuste de saldo, permite cerrar.
  receipt:=public.award_pot(b,100000,0,g,NULL,'{"operation_id":"segundo"}');
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'No se pagó el segundo pozo'; END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  IF (SELECT finished_at FROM public.games WHERE id=g) IS NULL THEN
    RAISE EXCEPTION 'Falta la fecha de liquidación';
  END IF;
  IF public.beta_reconcile_ledger()->>'invalid_games' IS DISTINCT FROM '0'
     OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>5
     THEN RAISE EXCEPTION 'No conciliaron los dos premios'; END IF;
END $$;
