\set ON_ERROR_STOP on
BEGIN;
\ir fixtures/transfer_receipts.sql
SET LOCAL ROLE authenticated;

-- Identidades en orden de prueba. Receptor, emisor, tercero y administrador con segundo factor.
DO $$ DECLARE
  u uuid;
  total integer;
  col text;
  i int;
BEGIN
  FOREACH i IN ARRAY ARRAY[2,1,3,4] LOOP
    u:=('9300000'||i||'-0000-4000-8000-000000000001')::uuid;
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated','aal','aal2')::text,true);
    SELECT count(*) INTO total FROM public.player_transfers
      WHERE operation_id='93000000-0000-4000-8000-000000000011' AND amount_cents=100000
        AND sender_id='93000001-0000-4000-8000-000000000001'
        AND recipient_id='93000002-0000-4000-8000-000000000001'
        AND origin='wallet' AND created_at IS NOT NULL;
    IF total<>(CASE WHEN i IN (1,2) THEN 1 ELSE 0 END) THEN
      RAISE EXCEPTION 'El recibo no está limitado a sus dos participantes (%)',i;
    END IF;
    FOREACH col IN ARRAY ARRAY['sender_balance_after','room_id','shared_table_recently','debit_ledger_id','credit_ledger_id'] LOOP
      BEGIN
        EXECUTE format('SELECT %I FROM public.player_transfers',col);
        RAISE EXCEPTION 'Lectura privada permitida para cuenta % en columna %',i,col;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
  END LOOP;
END $$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM amount_cents FROM public.player_transfers;
  RAISE EXCEPTION 'Una conexión anónima puede consultar recibos';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

-- La comprobación de la sala y la conciliación mantienen sus permisos internos.
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.player_transfers t
    JOIN public.ledger d ON d.id=t.debit_ledger_id
    JOIN public.ledger c ON c.id=t.credit_ledger_id
    WHERE t.room_id IS NULL AND t.sender_balance_after=d.balance_after_cents AND d.sequence<c.sequence)<>1
  THEN RAISE EXCEPTION 'No se pudo verificar el par de asientos'; END IF;
END $$;
ROLLBACK;
