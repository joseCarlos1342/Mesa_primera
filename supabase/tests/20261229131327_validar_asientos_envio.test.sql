\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/transfer_receipts.sql

-- Montar recibos defectuosos sin cambiar ningún movimiento.
INSERT INTO public.player_transfers(operation_id,sender_id,recipient_id,amount_cents,origin,
  debit_ledger_id,credit_ledger_id,sender_balance_after)
SELECT ('93000000-0000-4000-8000-00000000001'||n)::uuid,sender_id,recipient_id,amount_cents,origin,
  CASE WHEN n=2 THEN gen_random_uuid() ELSE credit_ledger_id END,
  CASE WHEN n=2 THEN gen_random_uuid() ELSE debit_ledger_id END,sender_balance_after
FROM public.player_transfers CROSS JOIN generate_series(2,3) n;
SET LOCAL ROLE authenticated;
DO $$ DECLARE
  u uuid;
  expected int;
BEGIN
  FOR i IN 1..4 LOOP
    u:=('9300000'||i||'-0000-4000-8000-000000000001')::uuid;
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated','aal','aal2')::text,true);
    expected:=CASE WHEN i<3 THEN 1 ELSE 0 END;
    IF (SELECT count(*) FROM public.player_transfers)<>expected THEN
      RAISE EXCEPTION 'Un recibo sin respaldo se ofrece como confirmación (%)',i;
    END IF;
    IF public.is_my_transfer_confirmed('93000000-0000-4000-8000-000000000011') IS DISTINCT FROM (i<3)
       OR public.is_my_transfer_confirmed('93000000-0000-4000-8000-000000000012') IS DISTINCT FROM false
       OR public.is_my_transfer_confirmed(NULL) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Resultado indebido al consultar el comprobante (%)',i;
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims','{}',true);
  IF public.is_my_transfer_confirmed('93000000-0000-4000-8000-000000000011') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Se confirmó un recibo sin sesión';
  END IF;
END $$;
RESET ROLE;
DO $$ DECLARE
  actor text;
BEGIN
  FOREACH actor IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_function_privilege(actor,'public._transfer_has_pair(uuid)','execute')
      OR has_function_privilege(actor,'public.is_my_transfer_confirmed(uuid)','execute')<>(actor='authenticated')
    THEN RAISE EXCEPTION 'Permiso incorrecto para el rol %',actor; END IF;
  END LOOP;
END $$;
ROLLBACK;
