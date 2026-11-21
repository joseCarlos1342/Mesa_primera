-- Conserva firma, permisos y condiciones del fence de 20260714020000.
-- UPDATE ... RETURNING INTO deja NULL al no encontrar filas. FOUND da un
-- booleano tanto para la sala vigente como para una que ya perdió el lease.
CREATE OR REPLACE FUNCTION public.resolve_game_recovery_incident(
  p_game_id uuid, p_recovered_room_id text, p_owner_id uuid, p_claim_fence bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_recovered_room_id IS NULL OR length(trim(p_recovered_room_id)) = 0
     OR p_owner_id IS NULL OR p_claim_fence IS NULL OR p_claim_fence <= 0 THEN
    RETURN jsonb_build_object('error', 'La sala recuperada, owner y fence son obligatorios');
  END IF;

  UPDATE public.game_recovery_incidents
     SET status = 'resumed', resolution_reason = 'roster_rejoined', resolved_at = now()
   WHERE game_id = p_game_id AND status = 'recovery_pending' AND recovery_deadline_at > now()
     AND recovered_room_id = trim(p_recovered_room_id)
     AND recovered_room_owner_id = p_owner_id AND recovered_room_fence = p_claim_fence
     AND recovered_room_lease_expires_at > now()
     AND recovery_claim_owner_id = p_owner_id AND recovery_claim_fence = p_claim_fence
     AND recovery_claim_expires_at > now();
  RETURN jsonb_build_object('success', true, 'updated', FOUND);
END;
$$;
REVOKE ALL ON FUNCTION public.resolve_game_recovery_incident(uuid,text,uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_game_recovery_incident(uuid,text,uuid,bigint) TO service_role;
