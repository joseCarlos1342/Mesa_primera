-- Mitigación temporal, no conciliación financiera: ni el refund pendiente ni
-- un ledger aislado prueban que el importe sea una obligación pendiente.
-- Mantiene propietario, permisos y controles de administrador existentes.
CREATE OR REPLACE FUNCTION public.reconcile_game_recovery_refund(
  p_refund_id uuid, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := auth.uid();
  v_reason text := trim(COALESCE(p_reason, ''));
  v_refund public.game_recovery_refunds%ROWTYPE;
  v_game_id uuid;
BEGIN
  IF v_admin_id IS NULL OR NOT COALESCE((SELECT public.is_admin()), false) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'Se requiere autenticación multifactor' USING ERRCODE = '42501';
  END IF;
  IF p_refund_id IS NULL OR length(v_reason) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'Motivo de reconciliación inválido' USING ERRCODE = '22023';
  END IF;
  SELECT refund.* INTO v_refund FROM public.game_recovery_refunds AS refund
    WHERE refund.id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refund no disponible para reconciliación' USING ERRCODE = 'P0002';
  END IF;
  SELECT incident.game_id INTO v_game_id
    FROM public.game_recovery_incidents AS incident
    JOIN public.games AS game ON game.id = incident.game_id
    WHERE incident.id = v_refund.incident_id
      AND incident.status IN ('manual_review', 'cancelled_crash')
      AND game.status = 'finished';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refund no disponible para reconciliación' USING ERRCODE = '23514';
  END IF;

  -- Solo reconoce un resultado ya completado y vinculado al movimiento exacto.
  -- Esta coincidencia no verifica que el crédito fuera una obligación legítima.
  -- No modifica el refund ni crea auditorías duplicadas en el reintento.
  IF v_refund.status = 'completed' AND v_refund.ledger_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.ledger AS ledger
      WHERE ledger.id = v_refund.ledger_id
        AND ledger.user_id = v_refund.user_id
        AND ledger.amount_cents = v_refund.amount_cents
        AND ledger.direction = 'credit' AND ledger.type = 'refund'
        AND ledger.game_id = v_game_id AND ledger.status = 'completed'
        AND ledger.reference_id = 'recovery-refund-' || v_refund.operation_id::text
        AND ledger.metadata->>'operation_id' = v_refund.operation_id::text
        AND ledger.metadata->>'recovery_incident_id' = v_refund.incident_id::text
    ) THEN
    RETURN jsonb_build_object('success', true, 'refund_id', v_refund.id,
      'ledger_id', v_refund.ledger_id, 'already_reconciled', true);
  END IF;

  RAISE EXCEPTION 'Reconciliación bloqueada: falta evidencia financiera verificable'
    USING ERRCODE = '55000';
END;
$$;
