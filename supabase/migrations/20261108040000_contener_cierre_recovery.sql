-- Contención reversible: hoy no existe evidencia verificable que permita
-- demostrar que todas las obligaciones financieras de recovery se resolvieron.
-- Un conjunto vacío de refunds o un ledger_id no demuestran procedencia.
-- Hasta que exista conciliación auditada y verificable no se crean cierres
-- nuevos. Los incidentes ya cerrados conservan su respuesta idempotente.
CREATE OR REPLACE FUNCTION public.close_game_recovery_incident(
  p_incident_id uuid, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := auth.uid();
  v_incident public.game_recovery_incidents%ROWTYPE;
  v_reason text := trim(COALESCE(p_reason, ''));
BEGIN
  IF v_admin_id IS NULL OR NOT COALESCE((SELECT public.is_admin()), false) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF p_incident_id IS NULL OR length(v_reason) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'Motivo de cierre inválido' USING ERRCODE = '22023';
  END IF;
  SELECT incident.* INTO v_incident
    FROM public.game_recovery_incidents AS incident
    INNER JOIN public.games AS game ON game.id = incident.game_id
    WHERE incident.id = p_incident_id AND game.status = 'finished'
    FOR UPDATE OF incident;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Incidente no disponible para cierre' USING ERRCODE = 'P0002';
  END IF;
  IF v_incident.status = 'closed' THEN
    RETURN jsonb_build_object('success', true, 'incident_id', v_incident.id,
      'closed_at', v_incident.closed_at, 'already_closed', true);
  END IF;
  IF v_incident.status <> 'manual_review' OR v_incident.acknowledged_at IS NULL THEN
    RAISE EXCEPTION 'El incidente requiere reconocimiento previo' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'Cierre bloqueado: falta conciliación financiera verificable y auditada'
    USING ERRCODE = '23514';
END;
$$;
