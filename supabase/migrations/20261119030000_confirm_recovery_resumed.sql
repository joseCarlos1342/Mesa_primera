-- Acredita la resolución ya persistida. No renueva leases ni autoriza otro resolve.
CREATE FUNCTION public.confirm_recovery_resumed(
  p_game_id uuid, p_recovered_room_id text, p_owner_id uuid, p_claim_fence bigint,
  p_checkpoint_version bigint, p_state_hash text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('confirmed', EXISTS (
    SELECT FROM public.games g
      JOIN public.game_recovery_incidents i ON i.game_id = g.id
      JOIN public.game_recovery_roster_checkpoints r ON r.game_id = g.id
      JOIN public.game_recovery_checkpoints b ON b.game_id = g.id
    WHERE g.id = p_game_id AND g.status = 'in_progress'
      AND i.status = 'resumed' AND i.resolution_reason = 'roster_rejoined' AND i.resolved_at IS NOT NULL
      AND i.recovered_room_id = p_recovered_room_id AND i.recovered_room_owner_id = p_owner_id
      AND i.recovered_room_fence = p_claim_fence
      AND i.recovery_claim_owner_id = p_owner_id AND i.recovery_claim_fence = p_claim_fence
      AND r.room_id = p_recovered_room_id AND r.owner_id = p_owner_id AND r.fence = p_claim_fence
      AND r.checkpoint_version = p_checkpoint_version AND r.state_hash = p_state_hash
      AND b.room_id = i.room_id AND b.room_id = r.original_room_id
      AND b.checkpoint_version = r.base_version AND b.state_hash = r.base_state_hash
      AND b.roster_user_ids = r.roster_user_ids
  ));
$$;
REVOKE ALL ON FUNCTION public.confirm_recovery_resumed(uuid,text,uuid,bigint,bigint,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_recovery_resumed(uuid,text,uuid,bigint,bigint,text) TO service_role;
