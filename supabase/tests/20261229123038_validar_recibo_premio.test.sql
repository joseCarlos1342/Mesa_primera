\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/pot_receipts.sql

DO $$ DECLARE
  rpc regprocedure:='public.award_pot(uuid,integer,integer,uuid,uuid,jsonb)';
BEGIN
  IF has_function_privilege('anon',rpc,'execute') OR has_function_privilege('authenticated',rpc,'execute')
     OR NOT has_function_privilege('service_role',rpc,'execute') THEN
    RAISE EXCEPTION 'La liquidación debe estar reservada al motor';
  END IF;
END $$;
SET LOCAL ROLE service_role;

-- Un premio confirmado sigue siendo legible tras otras operaciones. Una comisión
-- opcional de cero deja un único asiento y el reintento no retrocede el saldo.
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  other_user uuid:='92000002-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000011';
  details jsonb:='{"operation_id":"completo"}';
  original jsonb;
  r jsonb;
  initial bigint;
  other_initial bigint;
BEGIN
  SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
  SELECT balance_cents INTO STRICT other_initial FROM public.wallets WHERE user_id=other_user;
  r:=public.process_ledger_entry(u,2000000000,'bet','debit',g,NULL,NULL,'sin-saldo');
  IF NOT (r ? 'error') OR EXISTS (SELECT FROM public.ledger WHERE reference_id='sin-saldo') THEN
    RAISE EXCEPTION 'Se cobró sin saldo';
  END IF;
  original:=public.award_pot(u,9500,500,g,NULL,details);
  IF original->>'success' IS DISTINCT FROM 'true' OR original->>'idempotent' IS DISTINCT FROM 'false'
    OR (original->>'balance_after')::bigint IS DISTINCT FROM initial+9500 THEN
    RAISE EXCEPTION 'Premio inicial sin recibo';
  END IF;
  r:=public.award_pot(other_user,9500,500,g,NULL,details);
  IF r->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict' OR
     (SELECT balance_cents FROM public.wallets WHERE user_id=other_user) IS DISTINCT FROM other_initial THEN
    RAISE EXCEPTION 'El mismo premio se pagó a dos jugadores';
  END IF;
  FOR attempt IN 1..2 LOOP
    r:=public.award_pot(u,400,0,g,NULL,'{"operation_id":"sin-comision"}');
    IF r->>'success' IS DISTINCT FROM 'true' OR (r->>'idempotent')::boolean IS DISTINCT FROM (attempt=2)
       OR r->'rake_result' IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Premio sin comisión inválido'; END IF;
  END LOOP;
  r:=public.award_pot(u,9500,500,g,NULL,details);
  IF r->>'idempotent' IS DISTINCT FROM 'true' OR r->>'balance_after' IS DISTINCT FROM original->>'balance_after'
     OR r#>>'{win_result,ledger_id}' IS DISTINCT FROM original#>>'{win_result,ledger_id}'
     OR r#>>'{rake_result,ledger_id}' IS DISTINCT FROM original#>>'{rake_result,ledger_id}'
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial+9900
     OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>3 THEN
    RAISE EXCEPTION 'El reintento perdió el recibo, cobró dos veces o sobrescribió un saldo posterior';
  END IF;
END $$;

-- Construir cada antecedente con la misma RPC interna y los metadatos de award_pot.
-- Un asiento previo no autoriza a crear en otro intento la mitad que falta.
DO $$
DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000011';
  op text;
  fee integer;
  result jsonb;
  details jsonb;
  initial bigint;
  movements bigint;
  errors text[]:='{}';
BEGIN
  FOREACH op IN ARRAY ARRAY['solo-premio','solo-comision','comision-inesperada','orden-inverso'] LOOP
    details:=jsonb_build_object('operation_id',op);
    fee:=CASE WHEN op='comision-inesperada' THEN 0 ELSE 500 END;
    IF op<>'solo-premio' THEN
      result:=public.process_ledger_entry(u,500,'rake','debit',g,NULL,'Comisión de la casa (5%)',
        'rake-'||op,NULL,NULL,jsonb_build_object('settlement_operation_id',op,'commission_pct',0.05));
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta comisión de control'; END IF;
    END IF;
    IF op IN ('solo-premio','orden-inverso') THEN
      result:=public.process_ledger_entry(u,10000,'win','credit',g,NULL,'Ganancia bruta de pozo',
        'pot-win-'||op,NULL,NULL,details||jsonb_build_object(
          'settlement_operation_id',op,'payout_net',9500,'payout_gross',10000));
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta premio de control'; END IF;
    END IF;
    SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
    SELECT count(*) INTO movements FROM public.ledger WHERE user_id=u;
    FOR attempt IN 1..2 LOOP
      result:=public.award_pot(u,9500,fee,g,NULL,details);
      IF result->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict' OR result ? 'success'
        OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial
        OR (SELECT count(*) FROM public.ledger WHERE user_id=u)<>movements THEN
        errors:=array_append(errors,format('%s (intento %s, éxito %s, movimientos %s, saldo %s)',
          op,attempt,result->>'success',(SELECT count(*) FROM public.ledger WHERE user_id=u)-movements,
          (SELECT balance_cents FROM public.wallets WHERE user_id=u)-initial));
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  IF cardinality(errors)>0 THEN
    RAISE EXCEPTION 'Reintento sin recibo completo. %',array_to_string(errors,', ');
  END IF;
END $$;

-- Una mano cerrada conserva el recibo existente. Un nuevo pago queda bloqueado.
RESET ROLE;
INSERT INTO public.games(id,table_id,status)
  VALUES ('92000000-0000-4000-8000-000000000012','92000000-0000-4000-8000-000000000001','in_progress');
SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000012';
  initial bigint;
  r jsonb;
BEGIN
  IF public.process_ledger_entry(u,10000,'bet','debit',g,NULL,NULL,'aporte-cierre')->>'success' IS DISTINCT FROM 'true'
    OR public.award_pot(u,10000,0,g,NULL,'{"operation_id":"antes"}')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Falta el premio original'; END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
  r:=public.award_pot(u,10000,0,g,NULL,'{"operation_id":"antes"}');
  IF r->>'idempotent' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Se perdió el recibo al cerrar'; END IF;
  BEGIN
    PERFORM public.award_pot(u,10000,0,g,NULL,'{"operation_id":"tardio"}');
    RAISE EXCEPTION 'Se aceptó otro premio después del cierre';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  IF (SELECT count(*) FROM public.ledger WHERE game_id=g)<>2
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial THEN
    RAISE EXCEPTION 'El cierre no protegió el saldo';
  END IF;
END $$;

-- Un trigger del clon que omite el INSERT simula una respuesta sin identificador
-- aunque la RPC interna haya intentado actualizar la billetera.
RESET ROLE;
CREATE FUNCTION pg_temp.omit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.type=current_setting('qa.omit_type',true) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER qa_omit_entry BEFORE INSERT ON public.ledger FOR EACH ROW EXECUTE FUNCTION pg_temp.omit_entry();
SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000011';
  initial bigint;
  entries bigint;
  kind text;
BEGIN
  SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
  SELECT count(*) INTO entries FROM public.ledger WHERE user_id=u;
  FOREACH kind IN ARRAY ARRAY['win','rake'] LOOP
    PERFORM set_config('qa.omit_type',kind,true);
    BEGIN
      PERFORM public.award_pot(u,9500,CASE WHEN kind='win' THEN 0 ELSE 500 END,
        g,NULL,jsonb_build_object('operation_id','fallo-'||kind));
      RAISE EXCEPTION 'Se aceptó un recibo sin asiento de %',kind;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'Liquidación sin recibo completo' THEN RAISE; END IF;
    END;
    IF (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial
       OR (SELECT count(*) FROM public.ledger WHERE user_id=u)<>entries THEN
      RAISE EXCEPTION 'El fallo de % dejó cambios parciales',kind;
    END IF;
  END LOOP;
END $$;
ROLLBACK;
