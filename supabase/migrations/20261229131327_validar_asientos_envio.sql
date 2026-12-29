-- Una fila de player_transfers por sí sola no prueba que el envío llegó.
-- Validar el estado de la operación original sin exigir que los saldos de hoy
-- coincidan con los de ese momento.
BEGIN;
CREATE FUNCTION public._transfer_has_pair(p_operation_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  WITH edition AS (
    SELECT to_regclass('public.beta_campaign') IS NOT NULL AS demo
  ), refs AS (
    SELECT CASE WHEN demo THEN 'demo_transfer' ELSE 'transfer' END AS kind,
      CASE WHEN demo THEN 'beta1:transfer:'||p_operation_id ELSE 'transfer:'||p_operation_id||':debit' END AS outgoing,
      CASE WHEN demo THEN 'beta1:transfer:'||p_operation_id ELSE 'transfer:'||p_operation_id||':credit' END AS incoming
    FROM edition
  )
  SELECT EXISTS (
    SELECT FROM public.player_transfers t
    JOIN public.ledger d ON d.id=t.debit_ledger_id
    JOIN public.ledger c ON c.id=t.credit_ledger_id
    CROSS JOIN refs r
    WHERE t.operation_id=p_operation_id
      AND d.sequence<c.sequence AND d.status='completed' AND c.status='completed'
      AND d.type=r.kind AND d.direction='debit' AND d.reference_id=r.outgoing
      AND c.type=r.kind AND c.direction='credit' AND c.reference_id=r.incoming
      AND d.user_id=t.sender_id AND d.counterpart_id=t.recipient_id
      AND c.user_id=t.recipient_id AND c.counterpart_id=t.sender_id
      AND d.amount_cents=t.amount_cents AND c.amount_cents=t.amount_cents
      AND d.balance_after_cents=t.sender_balance_after AND d.balance_after_cents>=0
      AND d.balance_before_cents::numeric-d.balance_after_cents=t.amount_cents
      AND c.balance_before_cents>=0 AND c.balance_after_cents::numeric-c.balance_before_cents=t.amount_cents
      AND d.game_id IS NULL AND c.game_id IS NULL AND d.table_id IS NULL AND c.table_id IS NULL
      AND d.approved_by IS NULL AND c.approved_by IS NULL
      AND (r.kind='demo_transfer' OR (d.metadata=c.metadata AND d.metadata=jsonb_build_object(
        'operation_id',t.operation_id,'origin',t.origin,'room_id',t.room_id)))
      AND NOT EXISTS (SELECT FROM public.ledger l WHERE l.reference_id IN (r.outgoing,r.incoming)
        AND l.id NOT IN (d.id,c.id))
  )
$$;
REVOKE ALL ON FUNCTION public._transfer_has_pair(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- La política necesita cotejar los dos asientos sin dar acceso al historial
-- de la otra persona. Una operación ajena y una desconocida responden igual.
CREATE FUNCTION public.is_my_transfer_confirmed(p_operation_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  account uuid:=auth.uid();
BEGIN
  IF account IS NULL OR NOT EXISTS (SELECT FROM public.player_transfers t
      WHERE t.operation_id=p_operation_id AND account IN (t.sender_id,t.recipient_id)) THEN
    RETURN false;
  END IF;
  RETURN public._transfer_has_pair(p_operation_id);
END $$;
REVOKE ALL ON FUNCTION public.is_my_transfer_confirmed(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.is_my_transfer_confirmed(uuid) TO authenticated;

ALTER POLICY player_transfers_select_own ON public.player_transfers
  USING ((sender_id=(SELECT auth.uid()) OR recipient_id=(SELECT auth.uid()))
    AND public.is_my_transfer_confirmed(operation_id));
COMMIT;
