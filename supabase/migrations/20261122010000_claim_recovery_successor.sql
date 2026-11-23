-- Reserva privada para reconstruir el último turno en cuarentena. Separada
-- del mapping público y del ledger: no otorga derechos de juego ni de pago.
CREATE TABLE public.game_recovery_successors (
  game_id uuid NOT NULL, source_fence bigint NOT NULL, fence bigint NOT NULL,
  owner_id uuid NOT NULL, room_id text NOT NULL, checkpoint_version bigint NOT NULL,
  state_hash text NOT NULL, expires_at timestamptz NOT NULL,
  PRIMARY KEY(game_id,fence), UNIQUE(game_id,owner_id), UNIQUE(game_id,room_id),
  FOREIGN KEY(game_id,source_fence) REFERENCES public.game_recovery_expiry_reviews(game_id,fence),
  FOREIGN KEY(game_id,checkpoint_version) REFERENCES public.game_recovery_turn_checkpoints(game_id,checkpoint_version),
  CHECK (fence>source_fence AND fence<=9007199254740991)
);
ALTER TABLE public.game_recovery_successors ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_successors AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_successors FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.claim_recovery_successor(
  p_game_id uuid,p_source_fence bigint,p_checkpoint_version bigint,p_owner_id uuid,p_room_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE denied constant jsonb:='{"claimed":false}'; i public.game_recovery_incidents%ROWTYPE;
  h public.game_recovery_turn_checkpoints%ROWTYPE; last_claim public.game_recovery_successors%ROWTYPE;
  checked_at timestamptz; next_fence bigint;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') OR
     (p_game_id IS NOT NULL AND p_owner_id IS NOT NULL AND p_source_fence BETWEEN 1 AND 9007199254740990
       AND p_checkpoint_version BETWEEN 1 AND 9007199254740991 AND p_room_id=btrim(p_room_id)
       AND length(p_room_id) BETWEEN 1 AND 128) IS NOT TRUE THEN RETURN denied; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  -- Mismo orden game -> incidente que los escritores. El reloj se lee tras
  -- esperar al otro proceso; una respuesta perdida no prolonga el permiso.
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR (i.status='resumed' AND i.resolution_reason='roster_rejoined' AND i.resolved_at IS NOT NULL
      AND i.recovered_room_fence=p_source_fence AND i.recovery_claim_fence=p_source_fence
      AND i.recovered_room_owner_id=i.recovery_claim_owner_id AND i.recovery_claim_owner_id<>p_owner_id
      AND p_room_id NOT IN (i.room_id,i.recovered_room_id)) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO h FROM public.game_recovery_turn_checkpoints WHERE game_id=p_game_id ORDER BY checkpoint_version DESC LIMIT 1;
  IF NOT FOUND OR (h.checkpoint_version,h.owner_id,h.fence,h.room_id)
    IS DISTINCT FROM (p_checkpoint_version,i.recovery_claim_owner_id,p_source_fence,i.recovered_room_id)
    OR coalesce(h.private_state#>'{runtime,pendingPiqueSettlement}','null'::jsonb)<>'null'::jsonb
    OR NOT EXISTS (
      SELECT FROM public.game_recovery_expiry_reviews v JOIN public.game_recovery_roster_checkpoints r ON r.game_id=v.game_id
        JOIN public.game_recovery_checkpoints b ON b.game_id=r.game_id AND b.room_id=r.original_room_id
          AND b.checkpoint_version=r.base_version AND b.state_hash=r.base_state_hash AND b.roster_user_ids=r.roster_user_ids
      WHERE v.game_id=p_game_id AND v.fence=p_source_fence AND v.checkpoint_version=h.checkpoint_version
        AND r.original_room_id=i.room_id AND r.checkpoint_version=h.roster_checkpoint_version AND r.room_id=h.room_id
        AND r.owner_id=h.owner_id AND r.fence=h.fence AND r.roster_user_ids=h.roster_user_ids
    ) THEN RETURN denied; END IF;

  SELECT * INTO last_claim FROM public.game_recovery_successors WHERE game_id=p_game_id ORDER BY fence DESC LIMIT 1 FOR UPDATE;
  checked_at:=clock_timestamp();
  IF (i.recovery_claim_expires_at<=checked_at AND i.recovered_room_lease_expires_at<=checked_at
      AND i.recovery_deadline_at>checked_at) IS NOT TRUE THEN RETURN denied; END IF;
  IF last_claim.expires_at>checked_at THEN
    IF (last_claim.owner_id,last_claim.room_id,last_claim.source_fence,last_claim.checkpoint_version,last_claim.state_hash)
      IS DISTINCT FROM (p_owner_id,p_room_id,p_source_fence,p_checkpoint_version,h.state_hash) THEN RETURN denied; END IF;
    next_fence:=last_claim.fence;
  ELSE
    IF EXISTS(SELECT FROM public.game_recovery_successors WHERE game_id=p_game_id AND (owner_id=p_owner_id OR room_id=p_room_id))
      THEN RETURN denied; END IF;
    next_fence:=greatest(last_claim.fence,p_source_fence)+1;
    IF next_fence>9007199254740991 THEN RETURN denied; END IF;
    INSERT INTO public.game_recovery_successors(game_id,source_fence,fence,owner_id,room_id,checkpoint_version,state_hash,expires_at)
      VALUES (p_game_id,p_source_fence,next_fence,p_owner_id,p_room_id,
      p_checkpoint_version,h.state_hash,least(i.recovery_deadline_at,checked_at+interval '30 seconds'));
  END IF;
  RETURN jsonb_build_object('claimed',true,'game_id',p_game_id,'room_id',p_room_id,'owner_id',p_owner_id,
    'fence',next_fence,'checkpoint_version',p_checkpoint_version,'state_hash',h.state_hash,'private_state',h.private_state);
END $$;
REVOKE ALL ON FUNCTION public.claim_recovery_successor(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_recovery_successor(uuid,bigint,bigint,uuid,text) TO service_role;
