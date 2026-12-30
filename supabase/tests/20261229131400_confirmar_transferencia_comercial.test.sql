\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/transfer_receipts.sql

-- Un error al insertar el recibo debe deshacer los dos movimientos, el aviso
-- y los cambios en ambas billeteras. El fallo solo existe dentro del clon.
CREATE FUNCTION pg_temp.break_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  CASE current_setting('qa.failure',true)
    WHEN 'omitido' THEN RETURN NULL;
    WHEN 'saldo' THEN NEW.sender_balance_after:=NEW.sender_balance_after+1;
    WHEN 'vínculo' THEN NEW.credit_ledger_id:=gen_random_uuid();
    ELSE NULL;
  END CASE;
  RETURN NEW;
END $$;
CREATE TRIGGER break_transfer BEFORE INSERT ON public.player_transfers
  FOR EACH ROW EXECUTE FUNCTION pg_temp.break_transfer();

CREATE TEMP VIEW transfer_state AS SELECT
  (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) accounts,
  (SELECT count(*) FROM public.ledger) entries,
  (SELECT count(*) FROM public.player_transfers) receipts,
  (SELECT count(*) FROM public.notifications) notices,
  (SELECT count(*) FROM public.notification_outbox) outbox;
CREATE TEMP TABLE snapshot AS TABLE transfer_state;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"93000003-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ DECLARE
  op uuid:='93000000-0000-4000-8000-000000000021';
  other_user uuid:='93000002-0000-4000-8000-000000000001';
  scenario text;
  errors text[]:='{}';
BEGIN
  FOREACH scenario IN ARRAY ARRAY['omitido','saldo','vínculo'] LOOP
    PERFORM set_config('qa.failure',scenario,true);
    BEGIN
      IF to_regclass('public.beta_campaign') IS NOT NULL THEN
        PERFORM public.transfer_beta_wallet(op,other_user,100000);
      ELSE
        PERFORM public.transfer_from_wallet(op,other_user,100000);
      END IF;
      -- Revertir también al reproducir la versión defectuosa para probar el caso siguiente.
      RAISE SQLSTATE 'P9211';
    EXCEPTION WHEN SQLSTATE 'P9211' THEN errors:=array_append(errors,scenario);
      WHEN check_violation THEN
        IF SQLERRM<>'No se pudo verificar el envío' THEN RAISE; END IF;
    END;
  END LOOP;
  IF cardinality(errors)>0 THEN RAISE EXCEPTION 'Se confirmó un recibo defectuoso en %',errors; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF EXISTS (SELECT FROM snapshot a,transfer_state b WHERE ROW(a.*) IS DISTINCT FROM ROW(b.*)) THEN
    RAISE EXCEPTION 'El envío fallido dejó movimientos, saldo o avisos';
  END IF;
END $$;

-- Un fallo de escritura no consume el cupo. Con el mismo identificador, el
-- primer intento válido genera exactamente un aviso y dos movimientos.
SET LOCAL qa.failure='ninguno';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"93000003-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ DECLARE
  op uuid:='93000000-0000-4000-8000-000000000021';
  other_user uuid:='93000002-0000-4000-8000-000000000001';
  result jsonb;
BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    result:=public.transfer_beta_wallet(op,other_user,100000);
  ELSE
    result:=public.transfer_from_wallet(op,other_user,100000);
  END IF;
  IF result->>'idempotent' IS DISTINCT FROM 'false' OR NOT public.is_my_transfer_confirmed(op) THEN
    RAISE EXCEPTION 'No se recuperó la orden tras el fallo controlado';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.player_transfers)<>2 OR
     (SELECT count(*) FROM public.ledger)<>(SELECT entries+2 FROM snapshot) OR
     (SELECT count(*) FROM public.notifications)<>(SELECT notices+1 FROM snapshot) THEN
    RAISE EXCEPTION 'El reintento válido no generó un solo envío';
  END IF;
END $$;

-- Reproducir una importación incompleta mediante la RPC del ledger. No se
-- añade la contrapartida faltante ni se inventa un recibo a partir de asientos.
DO $$ DECLARE
  a uuid:='93000001-0000-4000-8000-000000000001';
  b uuid:='93000002-0000-4000-8000-000000000001';
  op uuid;
  meta jsonb;
  result jsonb;
  before_a bigint;
  before_b bigint;
  previous_entries bigint;
BEGIN
  FOR i IN 1..4 LOOP
    op:=('93000000-0000-4000-8000-00000000003'||i)::uuid;
    meta:=jsonb_build_object('operation_id',op,'origin','wallet','room_id',NULL);
    IF i IN (1,3) THEN
      result:=public.process_ledger_entry(a,100000,'transfer','debit',NULL,NULL,'Transferencia a Recibo2',
        'transfer:'||op||':debit',b,NULL,meta);
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta el débito'; END IF;
    END IF;
    IF i IN (2,3) THEN
      result:=public.process_ledger_entry(b,100000,'transfer','credit',NULL,NULL,'Transferencia de Recibo1',
        'transfer:'||op||':credit',a,NULL,meta);
      IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta el crédito'; END IF;
    END IF;
    IF i=4 THEN
      INSERT INTO public.player_transfers(operation_id,sender_id,recipient_id,amount_cents,origin,
        debit_ledger_id,credit_ledger_id,sender_balance_after)
        VALUES (op,a,b,100000,'wallet',gen_random_uuid(),gen_random_uuid(),0);
    END IF;
    SELECT balance_cents INTO STRICT before_a FROM public.wallets WHERE user_id=a;
    SELECT balance_cents INTO STRICT before_b FROM public.wallets WHERE user_id=b;
    SELECT count(*) INTO previous_entries FROM public.ledger;
    PERFORM set_config('request.jwt.claims',json_build_object('sub',a,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.transfer_from_wallet(op,b,100000);
      RAISE EXCEPTION 'Se aceptó un envío sin respaldo, caso %',i;
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM<>'No se pudo verificar el envío' THEN RAISE; END IF;
    END;
    IF public.is_my_transfer_confirmed(op) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Se publicó un recibo inválido'; END IF;
    RESET ROLE;
    IF (SELECT count(*) FROM public.ledger)<>previous_entries
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=a) IS DISTINCT FROM before_a
      OR (SELECT balance_cents FROM public.wallets WHERE user_id=b) IS DISTINCT FROM before_b
      OR (SELECT count(*) FROM public.player_transfers WHERE operation_id=op)<>(i=4)::int
    THEN RAISE EXCEPTION 'Se alteró una operación pendiente de revisión (%)',i; END IF;
  END LOOP;
  IF has_function_privilege('authenticated','public._post_player_transfer(uuid,uuid,uuid,bigint,text,text)','execute')
    OR has_function_privilege('service_role','public._post_player_transfer(uuid,uuid,uuid,bigint,text,text)','execute') THEN
    RAISE EXCEPTION 'El escritor sin validación es accesible';
  END IF;
END $$;
ROLLBACK;
