-- Mantener en un único lugar los topes, sanciones, asientos y avisos del envío.
-- Ambos canales pasan por la misma comprobación antes de entregar una respuesta.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El verificador comercial no se instala en Beta 1';
  END IF;
END $$;
ALTER FUNCTION public._transfer_core(uuid,uuid,uuid,bigint,text,text)
  RENAME TO _post_player_transfer;
REVOKE ALL ON FUNCTION public._post_player_transfer(uuid,uuid,uuid,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public._transfer_core(
  p_operation_id uuid, p_sender_id uuid, p_recipient_id uuid,
  p_amount_cents bigint, p_origin text, p_room_id text
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  account_key bigint;
  prior boolean;
  sender_before bigint;
  recipient_before bigint;
  result jsonb;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'El envío requiere una lectura actualizada' USING ERRCODE='55000';
  END IF;
  -- Mismo orden de claves con signo que los cobros de banda. Los bloqueos de
  -- cada cuenta son reentrantes. La operación cubre incluso dos parejas distintas.
  FOR account_key IN
    SELECT DISTINCT ('x'||left(replace(id::text,'-',''),16))::bit(64)::bigint
      FROM unnest(ARRAY[p_sender_id,p_recipient_id]) id WHERE id IS NOT NULL ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(account_key);
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtext('player_transfers'),hashtext(p_operation_id::text));

  prior:=EXISTS (SELECT FROM public.player_transfers WHERE operation_id=p_operation_id);
  IF NOT prior THEN
    -- No completar automáticamente un envío sin recibo, ni siquiera si existen
    -- los dos asientos. Una nueva orden solo puede partir de una referencia libre.
    IF EXISTS (SELECT FROM public.ledger WHERE reference_id IN (
        'transfer:'||p_operation_id||':debit','transfer:'||p_operation_id||':credit')) THEN
      RAISE EXCEPTION 'No se pudo verificar el envío' USING ERRCODE='23514';
    END IF;
    SELECT balance_cents INTO sender_before FROM public.wallets WHERE user_id=p_sender_id;
    SELECT balance_cents INTO recipient_before FROM public.wallets WHERE user_id=p_recipient_id;
  END IF;

  result:=public._post_player_transfer(p_operation_id,p_sender_id,p_recipient_id,
    p_amount_cents,p_origin,p_room_id);

  -- Un error posterior al débito debe abortar la operación completa. No convertir
  -- la falta de confirmación en un rechazo que permita crear una segunda orden.
  IF (result->'success'='true'::jsonb AND result->'idempotent'=to_jsonb(prior)
      AND public._transfer_has_pair(p_operation_id)
      AND EXISTS (
        SELECT FROM public.player_transfers t
        JOIN public.ledger d ON d.id=t.debit_ledger_id
        JOIN public.ledger c ON c.id=t.credit_ledger_id
        WHERE t.operation_id=p_operation_id AND t.sender_id=p_sender_id AND t.recipient_id=p_recipient_id
          AND t.amount_cents=p_amount_cents AND t.origin=p_origin AND t.room_id IS NOT DISTINCT FROM p_room_id
          AND t.sender_balance_after=(result->>'sender_balance_after')::bigint
          AND (prior OR (d.balance_before_cents=sender_before AND c.balance_before_cents=recipient_before
            AND d.balance_after_cents=(SELECT balance_cents FROM public.wallets WHERE user_id=p_sender_id)
            AND c.balance_after_cents=(SELECT balance_cents FROM public.wallets WHERE user_id=p_recipient_id)))
      )) IS NOT TRUE THEN
    RAISE EXCEPTION 'No se pudo verificar el envío' USING ERRCODE='23514';
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public._transfer_core(uuid,uuid,uuid,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
