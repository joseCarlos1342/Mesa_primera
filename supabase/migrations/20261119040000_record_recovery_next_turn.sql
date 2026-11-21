-- Recibos privados posteriores a roster_rejoined. No son checkpoints de arranque.
CREATE TABLE public.game_recovery_turn_checkpoints (
  game_id uuid NOT NULL,
  roster_checkpoint_version bigint NOT NULL,
  checkpoint_version bigint NOT NULL,
  base_version bigint NOT NULL CHECK (base_version BETWEEN 1 AND 9007199254740990),
  base_state_hash text NOT NULL,
  room_id text NOT NULL,
  owner_id uuid NOT NULL,
  fence bigint NOT NULL,
  state_hash text NOT NULL,
  private_state jsonb NOT NULL,
  roster_user_ids uuid[] NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (game_id, checkpoint_version),
  FOREIGN KEY (game_id, roster_checkpoint_version) REFERENCES public.game_recovery_roster_checkpoints(game_id, checkpoint_version),
  CHECK (base_version >= roster_checkpoint_version AND checkpoint_version = base_version + 1)
);
ALTER TABLE public.game_recovery_turn_checkpoints ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_turn_checkpoints AS RESTRICTIVE USING (false) WITH CHECK (false);
REVOKE ALL ON public.game_recovery_turn_checkpoints FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.record_recovery_next_turn(
  p_game_id uuid, p_room_id text, p_owner_id uuid, p_fence bigint, p_base_version bigint,
  p_base_state_hash text, p_state_hash text, p_private_state jsonb, p_roster_user_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  denied constant jsonb := '{"saved":false}';
  incident public.game_recovery_incidents%ROWTYPE;
  roster public.game_recovery_roster_checkpoints%ROWTYPE;
  head public.game_recovery_turn_checkpoints%ROWTYPE;
  retry boolean;
  base jsonb; snapshot jsonb; users_by_seat text[]; base_users_by_seat text[]; valid boolean;
  n int := cardinality(p_roster_user_ids);
  timeline jsonb; prev_timeline jsonb; prev_len int; checked_at timestamptz;
BEGIN
  -- Tras esperar al escritor anterior necesitamos ver su commit.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN RETURN denied; END IF;
  IF (p_game_id IS NOT NULL AND btrim(p_room_id) <> '' AND p_owner_id IS NOT NULL
      AND p_fence BETWEEN 1 AND 9007199254740991 AND p_base_version BETWEEN 1 AND 9007199254740990
      AND p_state_hash ~ '^[0-9a-f]{64}$' AND p_base_state_hash ~ '^[0-9a-f]{64}$' AND p_base_state_hash <> p_state_hash
      AND array_ndims(p_roster_user_ids) = 1 AND n >= 2 AND n = (SELECT count(DISTINCT u) FROM unnest(p_roster_user_ids) u)
     ) IS NOT TRUE THEN RETURN denied; END IF;

  -- Orden compartido con el writer de roster: game -> incidente -> evidencia.
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO incident FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR incident.status <> 'resumed' OR incident.resolution_reason IS DISTINCT FROM 'roster_rejoined'
     OR incident.resolved_at IS NULL OR (incident.recovered_room_id, incident.recovered_room_owner_id, incident.recovered_room_fence,
       incident.recovery_claim_owner_id, incident.recovery_claim_fence) IS DISTINCT FROM (p_room_id,p_owner_id,p_fence,p_owner_id,p_fence)
     THEN RETURN denied; END IF;
  SELECT r.* INTO roster FROM public.game_recovery_roster_checkpoints r JOIN public.game_recovery_checkpoints b
    ON b.game_id=r.game_id AND b.checkpoint_version=r.base_version AND b.state_hash=r.base_state_hash
      AND b.room_id=r.original_room_id AND b.roster_user_ids=r.roster_user_ids
    WHERE r.game_id=p_game_id AND r.original_room_id=incident.room_id AND r.room_id=p_room_id AND r.owner_id=p_owner_id
      AND r.fence=p_fence AND r.roster_user_ids=p_roster_user_ids FOR SHARE OF b,r;
  IF NOT FOUND OR p_base_version < roster.checkpoint_version THEN RETURN denied; END IF;

  LOCK TABLE public.game_recovery_turn_checkpoints IN ROW EXCLUSIVE MODE;
  SELECT * INTO head FROM public.game_recovery_turn_checkpoints WHERE game_id=p_game_id ORDER BY checkpoint_version DESC LIMIT 1 FOR SHARE;
  retry := FOUND AND head.checkpoint_version > p_base_version;
  IF retry THEN
    -- Una respuesta perdida, incluso si ya hay otro sucesor, no muta la cabeza.
    SELECT * INTO head FROM public.game_recovery_turn_checkpoints WHERE game_id=p_game_id AND checkpoint_version=p_base_version+1 FOR SHARE;
    IF NOT FOUND OR (head.roster_checkpoint_version,head.room_id,head.owner_id,head.fence,head.base_state_hash,head.state_hash,head.private_state,head.roster_user_ids)
      IS DISTINCT FROM (roster.checkpoint_version,p_room_id,p_owner_id,p_fence,p_base_state_hash,p_state_hash,p_private_state,p_roster_user_ids)
      THEN RETURN denied; END IF;
  ELSE
    IF head.game_id IS NULL THEN
      IF (roster.checkpoint_version,roster.state_hash) IS DISTINCT FROM (p_base_version,p_base_state_hash) THEN RETURN denied; END IF;
      base := roster.private_state;
    ELSE
      IF (head.roster_checkpoint_version,head.room_id,head.owner_id,head.fence,head.checkpoint_version,head.state_hash,head.roster_user_ids)
        IS DISTINCT FROM (roster.checkpoint_version,p_room_id,p_owner_id,p_fence,p_base_version,p_base_state_hash,p_roster_user_ids)
        THEN RETURN denied; END IF;
      base := head.private_state;
    END IF;

    -- El rejoin ya terminó. Los sessionId y usuarios por asiento no pueden rotar.
    FOREACH snapshot IN ARRAY ARRAY[base,p_private_state] LOOP
      IF (snapshot->'version' = '1'::jsonb AND snapshot->'currentGameId' = to_jsonb(p_game_id)
          AND snapshot->'rosterUserIds' = to_jsonb(p_roster_user_ids) AND jsonb_typeof(snapshot->'deck') = 'array'
          AND jsonb_typeof(snapshot->'players') = 'array' AND jsonb_typeof(snapshot->'seatOrder') = 'array'
          AND jsonb_typeof(snapshot#>'{runtime,currentTimeline}') = 'array'
          AND snapshot#>>'{gameState,phase}' IN ('PIQUE','DESCARTE','CANTICOS','DECLARAR_JUEGO','GUERRA','GUERRA_JUEGO','PIQUE_REVEAL','APUESTA_4_CARTAS')
          AND jsonb_typeof(snapshot#>'{gameState,turnPlayerId}')='string' AND (snapshot->'seatOrder') ? (snapshot#>>'{gameState,turnPlayerId}'))
          IS NOT TRUE THEN RETURN denied; END IF;
      IF jsonb_array_length(snapshot->'players') <> n OR jsonb_array_length(snapshot->'seatOrder') <> n THEN RETURN denied; END IF;
      SELECT array_agg(p#>>'{serverState,supabaseUserId}' ORDER BY pos),
             count(*)=n AND count(DISTINCT seat)=n AND count(DISTINCT p#>>'{serverState,supabaseUserId}')=n
        INTO users_by_seat,valid
        FROM jsonb_array_elements(snapshot->'seatOrder') WITH ORDINALITY s(seat,pos)
        JOIN jsonb_array_elements(snapshot->'players') p ON p->'sessionId'=seat AND p#>'{publicState,id}'=seat
        WHERE jsonb_typeof(seat)='string' AND btrim(p->>'sessionId')<>''
          AND to_jsonb(p_roster_user_ids) ? (p#>>'{serverState,supabaseUserId}');
      IF NOT valid OR (base_users_by_seat IS NOT NULL AND users_by_seat IS DISTINCT FROM base_users_by_seat) THEN RETURN denied; END IF;
      base_users_by_seat := users_by_seat;
    END LOOP;
    IF base->'seatOrder' <> p_private_state->'seatOrder' OR base#>'{gameState,turnPlayerId}' = p_private_state#>'{gameState,turnPlayerId}' THEN RETURN denied; END IF;

    -- PlayerActionCommand registra action antes de avanzar; pueden seguir eventos
    -- del motor en la misma acción. Contención JSON (@>) no respeta orden ni duplicados.
    prev_timeline := base#>'{runtime,currentTimeline}'; prev_len := jsonb_array_length(prev_timeline);
    timeline := p_private_state#>'{runtime,currentTimeline}';
    IF jsonb_array_length(timeline) <= prev_len OR EXISTS (
      SELECT FROM jsonb_array_elements(prev_timeline) WITH ORDINALITY e(event,pos) WHERE event <> timeline->(pos::int-1)
    ) OR EXISTS (
      SELECT FROM jsonb_array_elements(timeline) WITH ORDINALITY e(event,pos) WHERE pos > prev_len
        AND (jsonb_typeof(event->'event')='string' AND btrim(event->>'event')<>'') IS NOT TRUE
    ) OR NOT EXISTS (
      SELECT FROM jsonb_array_elements(timeline) WITH ORDINALITY e(event,pos) WHERE pos > prev_len
        AND event->>'event'='action' AND event->'player'=base#>'{gameState,turnPlayerId}' AND event->'phase'=base#>'{gameState,phase}'
        AND CASE event->>'phase' WHEN 'PIQUE' THEN event->>'action' IN ('paso','voy')
          WHEN 'DESCARTE' THEN event->>'action' IN ('paso','discard') ELSE event->>'phase' IN ('CANTICOS','APUESTA_4_CARTAS','GUERRA','GUERRA_JUEGO')
            AND event->>'action' IN ('paso','voy','igualar','resto') END
    ) THEN RETURN denied; END IF;
  END IF;

  -- Después de TODOS los locks y de validar el payload; también para el retry.
  checked_at := clock_timestamp();
  IF (incident.recovery_deadline_at > checked_at AND incident.recovered_room_lease_expires_at > checked_at
      AND incident.recovery_claim_expires_at > checked_at) IS NOT TRUE THEN RETURN denied; END IF;
  IF NOT retry THEN
    INSERT INTO public.game_recovery_turn_checkpoints(game_id,roster_checkpoint_version,checkpoint_version,base_version,base_state_hash,
      room_id,owner_id,fence,state_hash,private_state,roster_user_ids,captured_at)
      VALUES(p_game_id,roster.checkpoint_version,p_base_version+1,p_base_version,p_base_state_hash,p_room_id,p_owner_id,p_fence,
        p_state_hash,p_private_state,p_roster_user_ids,checked_at);
  END IF;
  RETURN jsonb_build_object('saved',true,'checkpoint_version',p_base_version+1);
END $$;
REVOKE ALL ON FUNCTION public.record_recovery_next_turn(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_recovery_next_turn(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[]) TO service_role;
