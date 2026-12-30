\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/pot_receipts.sql
DO $$ DECLARE
  rpc regprocedure:='public.award_pot(uuid,bigint,bigint,uuid)';
BEGIN
  IF has_function_privilege('anon',rpc,'execute') OR has_function_privilege('authenticated',rpc,'execute')
     OR NOT has_function_privilege('service_role',rpc,'execute') THEN
    RAISE EXCEPTION 'Permisos incorrectos en la firma antigua';
  END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  other_user uuid:='92000002-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000011';
  original jsonb;
  retry jsonb;
  initial bigint;
BEGIN
  SELECT balance_cents INTO STRICT initial FROM public.wallets WHERE user_id=u;
  PERFORM public.process_ledger_entry(u,10000,'bet','debit',g,NULL,NULL,'aporte');
  original:=public.award_pot(u,9500::bigint,500::bigint,g);
  retry:=public.award_pot(u,9500::bigint,500::bigint,g);
  IF original->>'success' IS DISTINCT FROM 'true' OR original->>'ledger_id' IS NULL
     OR (original->>'new_balance_cents')::bigint IS DISTINCT FROM initial-500
     OR retry IS DISTINCT FROM original THEN RAISE EXCEPTION 'El reintento perdió el recibo antiguo'; END IF;
  IF NOT (public.award_pot(other_user,9500::bigint,500::bigint,g) ? 'error')
     OR NOT (public.award_pot(u,9499::bigint,501::bigint,g) ? 'error')
     OR NOT (public.award_pot(u,0::bigint,500::bigint,g) ? 'error') THEN
    RAISE EXCEPTION 'La firma antigua aceptó un pago incompatible';
  END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  IF public.award_pot(u,9500::bigint,500::bigint,g) IS DISTINCT FROM original
     OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM initial-500
     OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>3
     OR NOT EXISTS (SELECT FROM public.ledger WHERE id=(original->>'ledger_id')::uuid
       AND type='win' AND amount_cents=10000 AND balance_before_cents=initial-10000)
     OR NOT EXISTS (SELECT FROM public.ledger WHERE game_id=g AND type='rake' AND amount_cents=500) THEN
    RAISE EXCEPTION 'El premio y la comisión no cuadran con el recibo';
  END IF;
END $$;

-- Simular el único abono neto de una versión anterior. Nunca volverlo a pagar.
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  g uuid:='92000000-0000-4000-8000-000000000012';
  prior jsonb;
  r jsonb;
BEGIN
  INSERT INTO public.games(id,table_id,status)
    VALUES (g,'92000000-0000-4000-8000-000000000001','in_progress');
  prior:=public.process_ledger_entry(u,9500,'win','credit',g,NULL,NULL,g::text,NULL,NULL,
    jsonb_build_object('game_id',g,'rake_cents',500,'gross_pot',10000));
  r:=public.award_pot(u,9500::bigint,500::bigint,g);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'ledger_id' IS DISTINCT FROM prior->>'ledger_id'
    OR r->>'new_balance_cents' IS DISTINCT FROM prior->>'balance_after'
    OR NOT (public.award_pot(u,9500::bigint,499::bigint,g) ? 'error')
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>1 THEN
    RAISE EXCEPTION 'Se modificó un pago histórico o se perdió su comprobante';
  END IF;
END $$;

-- La versión antigua liquida la partida completa. Las referencias por ganador
-- permiten dividir el pozo, pero no sumar además el premio de toda la partida.
DO $$ DECLARE
  u uuid:='92000001-0000-4000-8000-000000000001';
  v uuid:='92000002-0000-4000-8000-000000000001';
  g uuid;
  result jsonb;
  saved bigint;
  movements bigint;
  failures integer[]:='{}';
BEGIN
  FOR i IN 1..3 LOOP
    g:=('92000000-0000-4000-8000-00000000002'||i)::uuid;
    INSERT INTO public.games(id,table_id,status)
      VALUES (g,'92000000-0000-4000-8000-000000000001','in_progress');
    IF i=1 THEN
      result:=public.process_ledger_entry(u,9500,'win','credit',g,NULL,NULL,g::text,NULL,NULL,
        jsonb_build_object('game_id',g,'rake_cents',500,'gross_pot',10000));
    ELSIF i=2 THEN
      result:=public.award_pot(u,9500::bigint,500::bigint,g);
    ELSE
      result:=public.award_pot(v,4750,250,g,NULL,jsonb_build_object('operation_id','showdown-'||g||'-v'));
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta el primer ganador'; END IF;
      result:=public.award_pot(u,4750,250,g,NULL,jsonb_build_object('operation_id','showdown-'||g||'-u'));
    END IF;
    IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta el control %',i; END IF;
    SELECT balance_cents INTO STRICT saved FROM public.wallets WHERE user_id=u;
    SELECT count(*) INTO movements FROM public.ledger WHERE game_id=g;
    IF i=3 THEN
      result:=public.award_pot(u,9500::bigint,500::bigint,g);
    ELSE
      result:=public.award_pot(u,9500,500,g,NULL,jsonb_build_object('operation_id','showdown-'||g||'-u'));
    END IF;
    IF result->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict'
       OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>movements
       OR (SELECT balance_cents FROM public.wallets WHERE user_id=u) IS DISTINCT FROM saved THEN
      failures:=array_append(failures,i);
    END IF;
  END LOOP;
  IF cardinality(failures)>0 THEN
    RAISE EXCEPTION 'Se mezclaron premios totales e individuales en %',failures;
  END IF;
END $$;
-- Si el historial ya contiene un abono total y un premio individual, ninguna
-- de las dos firmas puede confirmar el cierre como si el recibo fuera único.
DO $$ DECLARE
  g uuid:='92000000-0000-4000-8000-000000000024';
  u uuid:='92000001-0000-4000-8000-000000000001';
  v uuid:='92000002-0000-4000-8000-000000000001';
  details jsonb:='{"operation_id":"parte-historica"}';
  initial bigint;
  old_receipt jsonb;
  new_receipt jsonb;
BEGIN
  INSERT INTO public.games(id,table_id,status)
    VALUES (g,'92000000-0000-4000-8000-000000000001','in_progress');
  IF public.award_pot(u,4750,250,g,NULL,details)->>'success' IS DISTINCT FROM 'true'
    OR public.process_ledger_entry(v,9500,'win','credit',g,NULL,NULL,g::text,NULL,NULL,
      jsonb_build_object('game_id',g,'rake_cents',500,'gross_pot',10000))->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'No se pudo crear el control de historial mixto';
  END IF;
  SELECT sum(balance_cents) INTO initial FROM public.wallets WHERE user_id IN (u,v);
  old_receipt:=public.award_pot(v,9500::bigint,500::bigint,g);
  new_receipt:=public.award_pot(u,4750,250,g,NULL,details);
  IF (old_receipt ? 'error') IS NOT TRUE OR new_receipt->>'error_code' IS DISTINCT FROM 'pot_receipt_conflict'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=g)<>3
    OR (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (u,v)) IS DISTINCT FROM initial THEN
    RAISE EXCEPTION 'Se confirmó un historial mixto de premios';
  END IF;
END $$;
ROLLBACK;
