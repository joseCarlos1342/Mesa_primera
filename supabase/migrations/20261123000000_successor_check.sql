-- Una orden de check sin importe sobre una captura privada. No es todavía
-- una captura de la fase siguiente. Nunca escribe en games, wallets o ledger.
CREATE TABLE public.game_recovery_successor_checks (
  game_id uuid NOT NULL, checkpoint_version bigint NOT NULL, fence bigint NOT NULL,
  actor_id uuid NOT NULL, operation_id uuid NOT NULL UNIQUE, state_hash text NOT NULL,
  accepted_at timestamptz NOT NULL, PRIMARY KEY(game_id,checkpoint_version),
  FOREIGN KEY(game_id,fence) REFERENCES public.game_recovery_successors(game_id,fence),
  FOREIGN KEY(game_id,checkpoint_version) REFERENCES public.game_recovery_turn_checkpoints(game_id,checkpoint_version)
);
ALTER TABLE public.game_recovery_successor_checks ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_successor_checks AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_successor_checks FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.accept_successor_check(p_game_id uuid,p_room_id text,p_owner_id uuid,p_fence bigint,
  p_checkpoint_version bigint,p_state_hash text,p_actor_id uuid,p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE denied constant jsonb:='{"accepted":false}'; i public.game_recovery_incidents%ROWTYPE;
  s public.game_recovery_successors%ROWTYPE; h public.game_recovery_turn_checkpoints%ROWTYPE;
  receipt public.game_recovery_successor_checks%ROWTYPE; actor jsonb; at_time timestamptz;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted')
    OR p_operation_id IS NULL OR p_actor_id IS NULL THEN RETURN denied; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR (i.status='resumed' AND i.resolution_reason='roster_rejoined' AND i.resolved_at IS NOT NULL) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO s FROM public.game_recovery_successors WHERE game_id=p_game_id ORDER BY fence DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR (s.owner_id,s.room_id,s.fence,s.checkpoint_version,s.state_hash)
    IS DISTINCT FROM (p_owner_id,p_room_id,p_fence,p_checkpoint_version,p_state_hash) THEN RETURN denied; END IF;
  SELECT * INTO h FROM public.game_recovery_turn_checkpoints WHERE game_id=p_game_id ORDER BY checkpoint_version DESC LIMIT 1;
  IF NOT FOUND OR (h.fence,h.owner_id,h.room_id,h.checkpoint_version,h.state_hash)
    IS DISTINCT FROM (s.source_fence,i.recovery_claim_owner_id,i.recovered_room_id,p_checkpoint_version,p_state_hash)
    OR (i.recovered_room_fence,i.recovered_room_owner_id,i.recovery_claim_fence)
    IS DISTINCT FROM (s.source_fence,h.owner_id,s.source_fence) THEN RETURN denied; END IF;
  IF (h.private_state->'gameState' @> '{"phase":"APUESTA_4_CARTAS","currentMaxBet":0}'::jsonb) IS NOT TRUE OR
    coalesce(h.private_state#>'{runtime,pendingPiqueSettlement}','null'::jsonb)<>'null'::jsonb THEN RETURN denied; END IF;
  SELECT p INTO actor FROM jsonb_array_elements(h.private_state->'players') p WHERE p->'sessionId'=h.private_state#>'{gameState,turnPlayerId}';
  IF (actor#>>'{serverState,supabaseUserId}'=p_actor_id::text AND p_actor_id=ANY(h.roster_user_ids)
    AND actor#>'{publicState,id}'=actor->'sessionId'
    AND (actor->'publicState') @> '{"isWaiting":false,"isFolded":false,"hasActed":false,"isAllIn":false,"passedWithJuego":false,"roundBet":0}'::jsonb
    AND actor#>'{serverState,declinedGuerraJuegoBet}'='false'::jsonb) IS NOT TRUE THEN RETURN denied; END IF;
  -- La clave de operación es global. También en dos partidas diferentes se
  -- debe esperar ANTES de leer el reloj, incluso si el otro escritor aborta.
  PERFORM pg_advisory_xact_lock(hashtext('successor-check'),hashtext(p_operation_id::text));
  LOCK TABLE public.game_recovery_successor_checks IN ROW EXCLUSIVE MODE;
  SELECT * INTO receipt FROM public.game_recovery_successor_checks WHERE game_id=p_game_id AND checkpoint_version=p_checkpoint_version;
  at_time:=clock_timestamp();
  IF (i.recovered_room_lease_expires_at<=at_time AND i.recovery_claim_expires_at<=at_time
    AND i.recovery_deadline_at>at_time AND s.expires_at>at_time) IS NOT TRUE THEN RETURN denied; END IF;
  IF receipt.operation_id IS NOT NULL THEN
    IF (receipt.operation_id,receipt.fence,receipt.actor_id,receipt.state_hash)
      IS DISTINCT FROM (p_operation_id,p_fence,p_actor_id,p_state_hash) THEN RETURN denied; END IF;
  ELSE
    INSERT INTO public.game_recovery_successor_checks(game_id,checkpoint_version,fence,actor_id,operation_id,state_hash,accepted_at)
      VALUES(p_game_id,p_checkpoint_version,p_fence,p_actor_id,p_operation_id,p_state_hash,at_time)
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
  END IF;
  RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id,'checkpoint_version',p_checkpoint_version);
END $$;

-- Conservar la validación de linaje de la RPC previa, pero dejar de entregar
-- una versión consumida. Ambas rutas toman game -> incidente antes de decidir.
ALTER FUNCTION public.claim_recovery_successor(uuid,bigint,bigint,uuid,text) RENAME TO claim_unconsumed_recovery_snapshot;
REVOKE ALL ON FUNCTION public.claim_unconsumed_recovery_snapshot(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.claim_recovery_successor(p_game_id uuid,p_source_fence bigint,p_checkpoint_version bigint,p_owner_id uuid,p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"claimed":false}'::jsonb; END IF;
  PERFORM FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT FROM public.game_recovery_successor_checks WHERE game_id=p_game_id AND checkpoint_version=p_checkpoint_version)
    THEN RETURN '{"claimed":false}'::jsonb; END IF;
  RETURN public.claim_unconsumed_recovery_snapshot(p_game_id,p_source_fence,p_checkpoint_version,p_owner_id,p_room_id);
END $$;
REVOKE ALL ON FUNCTION public.accept_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid),
  public.claim_recovery_successor(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.accept_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid),
  public.claim_recovery_successor(uuid,bigint,bigint,uuid,text) TO service_role;
