-- Contención temporal: el ledger actual no identifica de forma verificable qué
-- apuestas siguen en pozos pendientes. Ninguna lista, ni siquiera vacía, prueba
-- que sea seguro acreditar o cerrar automáticamente como cancelled_crash.
-- No cambia historial ni limita los mecanismos existentes de revisión manual.
CREATE OR REPLACE FUNCTION public.derive_game_recovery_refunds(p_game_id uuid)
RETURNS TABLE (user_id uuid, amount_cents integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Recovery requiere revisión manual: evidencia financiera insuficiente'
    USING ERRCODE = '55000';
END;
$$;

-- Cubre también callers que omiten la derivación o reintentan con datos antiguos.
-- No se adquieren locks de usuarios ni se crean refunds o movimientos de ledger.
CREATE OR REPLACE FUNCTION public.expire_game_recovery_incident(p_game_id uuid, p_refunds jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_incident public.game_recovery_incidents%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_refunds) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('error', 'Los refunds deben ser un arreglo');
  END IF;

  SELECT * INTO v_incident FROM public.game_recovery_incidents
    WHERE game_id = p_game_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Incidente de recuperación no encontrado');
  END IF;
  IF v_incident.status <> 'recovery_pending' THEN
    RETURN jsonb_build_object('success', true, 'status', v_incident.status, 'already_resolved', true);
  END IF;
  IF now() < v_incident.recovery_deadline_at THEN
    RETURN jsonb_build_object('success', true, 'status', 'recovery_pending', 'expired', false);
  END IF;

  UPDATE public.game_recovery_incidents
    SET status = 'manual_review', resolution_reason = 'financial_evidence_insufficient', resolved_at = now()
    WHERE id = v_incident.id;
  UPDATE public.games SET status = 'finished' WHERE id = p_game_id;
  RETURN jsonb_build_object('success', true, 'status', 'manual_review', 'completed_refunds', 0);
END;
$$;
