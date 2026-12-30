-- Solo Beta 1. La campaña conserva el límite de un envío y sus referencias.
BEGIN;
CREATE OR REPLACE FUNCTION public.beta_transfer_internal(
  op uuid, sender uuid, recipient uuid, amount bigint, origin_channel text,
  room text, sender_lease uuid, recipient_lease uuid, minimum bigint, target_env text, recipient_alias text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  receipt jsonb;
  display_ref text;
BEGIN
  receipt:=public.tracking_transfer_internal(op,sender,recipient,amount,origin_channel,
    room,sender_lease,recipient_lease,minimum,target_env,recipient_alias);

  -- El cursor del motor y el código de soporte deben pertenecer al mismo par.
  -- Un reintento devuelve los saldos del recibo, aunque hayan cambiado después.
  SELECT ref.display_reference INTO display_ref
    FROM public.player_transfers t
    JOIN public.ledger d ON d.id=t.debit_ledger_id
    JOIN public.ledger c ON c.id=t.credit_ledger_id
    JOIN public.tracking_references ref ON ref.kind='transfer' AND ref.source_id=t.operation_id::text
      AND ref.owner_id=t.sender_id AND ref.recipient_id=t.recipient_id
      AND ref.debit_id=d.id AND ref.credit_id=c.id
    WHERE t.operation_id=op AND t.sender_id=sender AND t.recipient_id=recipient AND t.amount_cents=amount
      AND t.origin=origin_channel AND t.room_id IS NOT DISTINCT FROM room
      AND d.sequence=(receipt->>'sender_cursor')::bigint AND c.sequence=(receipt->>'recipient_cursor')::bigint
      AND d.balance_after_cents=(receipt->>'sender_balance_after')::bigint
      AND c.balance_after_cents=(receipt->>'recipient_balance_after')::bigint
      AND (receipt->'idempotent'='true'::jsonb OR (
        d.balance_after_cents=(SELECT balance_cents FROM public.wallets WHERE user_id=sender)
        AND c.balance_after_cents=(SELECT balance_cents FROM public.wallets WHERE user_id=recipient)));

  IF display_ref IS NULL OR receipt->'success' IS DISTINCT FROM 'true'::jsonb
     OR NOT public._transfer_has_pair(op) THEN
    RAISE EXCEPTION 'No se pudo verificar el envío' USING ERRCODE='23514';
  END IF;
  RETURN receipt||jsonb_build_object('display_reference',display_ref);
END $$;
REVOKE ALL ON FUNCTION public.beta_transfer_internal(uuid,uuid,uuid,bigint,text,text,uuid,uuid,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
