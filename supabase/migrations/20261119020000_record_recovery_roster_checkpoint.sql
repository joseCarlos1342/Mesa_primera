-- Evidencia privada. Nunca se usa como checkpoint de arranque ni como autorización para reanudar.
CREATE TABLE public.game_recovery_roster_checkpoints (
  game_id uuid NOT NULL REFERENCES public.game_recovery_incidents(game_id),
  checkpoint_version bigint NOT NULL,
  base_version bigint NOT NULL CHECK (base_version BETWEEN 1 AND 9007199254740990),
  base_state_hash text NOT NULL,
  original_room_id text NOT NULL,
  room_id text NOT NULL,
  owner_id uuid NOT NULL,
  fence bigint NOT NULL,
  state_hash text NOT NULL,
  private_state jsonb NOT NULL,
  roster_user_ids uuid[] NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (game_id, checkpoint_version),
  CHECK (checkpoint_version = base_version + 1)
);
ALTER TABLE public.game_recovery_roster_checkpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.game_recovery_roster_checkpoints FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.record_recovery_roster_checkpoint(
  p_game_id uuid, p_room_id text, p_owner_id uuid, p_fence bigint, p_base_version bigint,
  p_state_hash text, p_private_state jsonb, p_roster_user_ids uuid[], p_base_state_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  denied constant jsonb := '{"saved":false}';
  incident public.game_recovery_incidents%ROWTYPE;
  base public.game_recovery_checkpoints%ROWTYPE;
  prior public.game_recovery_roster_checkpoints%ROWTYPE;
  snapshot jsonb; seats text[]; original_seats text[];
  n integer := cardinality(p_roster_user_ids); valid boolean; checked_at timestamptz;
BEGIN
  -- Después de esperar por otro escritor se requiere un snapshot fresco del recibo.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN RETURN denied; END IF;
  IF (p_game_id IS NOT NULL AND btrim(p_room_id) <> '' AND p_owner_id IS NOT NULL
      AND p_fence BETWEEN 1 AND 9007199254740991 AND p_base_version BETWEEN 1 AND 9007199254740990
      AND p_state_hash ~ '^[0-9a-f]{64}$' AND p_base_state_hash ~ '^[0-9a-f]{64}$'
      AND array_ndims(p_roster_user_ids) = 1 AND n > 0
      AND n = (SELECT count(DISTINCT u) FROM unnest(p_roster_user_ids) u)) IS NOT TRUE THEN RETURN denied; END IF;

  PERFORM 1 FROM public.games WHERE id = p_game_id AND status = 'in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO incident FROM public.game_recovery_incidents WHERE game_id = p_game_id FOR UPDATE;
  IF NOT FOUND OR incident.status <> 'recovery_pending' OR incident.recovered_room_id IS DISTINCT FROM p_room_id
     OR incident.recovered_room_owner_id IS DISTINCT FROM p_owner_id OR incident.recovered_room_fence IS DISTINCT FROM p_fence
     OR incident.recovery_claim_owner_id IS DISTINCT FROM p_owner_id OR incident.recovery_claim_fence IS DISTINCT FROM p_fence
     THEN RETURN denied; END IF;
  SELECT * INTO base FROM public.game_recovery_checkpoints WHERE game_id = p_game_id FOR SHARE;
  IF NOT FOUND OR base.room_id IS DISTINCT FROM incident.room_id OR base.checkpoint_version <> p_base_version
     OR base.state_hash IS DISTINCT FROM p_base_state_hash OR base.roster_user_ids IS DISTINCT FROM p_roster_user_ids
     THEN RETURN denied; END IF;

  -- Las sesiones pueden cambiar; cada usuario debe conservar su asiento original.
  FOREACH snapshot IN ARRAY ARRAY[base.private_state,p_private_state] LOOP
    IF (jsonb_typeof(snapshot) = 'object' AND snapshot->'version' = '1'::jsonb
        AND snapshot->'currentGameId' = to_jsonb(p_game_id) AND snapshot->'rosterUserIds' = to_jsonb(p_roster_user_ids)
        AND jsonb_typeof(snapshot->'players') = 'array' AND jsonb_typeof(snapshot->'seatOrder') = 'array'
        AND jsonb_typeof(snapshot->'deck') = 'array' AND jsonb_typeof(snapshot->'runtime') = 'object'
        AND jsonb_typeof(snapshot#>'{gameState,phase}') = 'string') IS NOT TRUE THEN RETURN denied; END IF;
    IF jsonb_array_length(snapshot->'players') <> n OR jsonb_array_length(snapshot->'seatOrder') <> n THEN RETURN denied; END IF;
    SELECT array_agg(p#>>'{serverState,supabaseUserId}' ORDER BY pos),
           count(*) = n AND count(DISTINCT seat) = n AND count(DISTINCT p#>>'{serverState,supabaseUserId}') = n
      INTO seats, valid
      FROM jsonb_array_elements(snapshot->'seatOrder') WITH ORDINALITY s(seat,pos)
      JOIN jsonb_array_elements(snapshot->'players') p ON p->'sessionId' = seat AND p#>'{publicState,id}' = seat
      WHERE jsonb_typeof(seat) = 'string' AND btrim(p->>'sessionId') <> ''
        AND to_jsonb(p_roster_user_ids) @> jsonb_build_array(p#>'{serverState,supabaseUserId}');
    IF NOT valid OR (original_seats IS NOT NULL AND seats IS DISTINCT FROM original_seats) THEN RETURN denied; END IF;
    original_seats := seats;
  END LOOP;

  LOCK TABLE public.game_recovery_roster_checkpoints IN ROW EXCLUSIVE MODE;
  SELECT * INTO prior FROM public.game_recovery_roster_checkpoints
    WHERE game_id = p_game_id AND checkpoint_version = p_base_version + 1 FOR SHARE;
  -- now() puede preceder incluso a la espera del lock. También se revalida al reintentar.
  checked_at := clock_timestamp();
  IF (incident.recovery_deadline_at > checked_at AND incident.recovery_claim_expires_at > checked_at
      AND incident.recovered_room_lease_expires_at > checked_at) IS NOT TRUE THEN RETURN denied; END IF;
  IF prior.game_id IS NULL THEN
    INSERT INTO public.game_recovery_roster_checkpoints(game_id,checkpoint_version,base_version,base_state_hash,original_room_id,
      room_id,owner_id,fence,state_hash,private_state,roster_user_ids)
    VALUES(p_game_id,p_base_version+1,p_base_version,p_base_state_hash,base.room_id,p_room_id,p_owner_id,p_fence,p_state_hash,p_private_state,p_roster_user_ids);
  ELSIF (prior.base_state_hash,prior.original_room_id,prior.room_id,prior.owner_id,prior.fence,prior.state_hash,prior.private_state,prior.roster_user_ids)
    IS DISTINCT FROM (p_base_state_hash,base.room_id,p_room_id,p_owner_id,p_fence,p_state_hash,p_private_state,p_roster_user_ids) THEN RETURN denied;
  END IF;
  RETURN jsonb_build_object('saved',true,'checkpoint_version',p_base_version+1);
END $$;
REVOKE ALL ON FUNCTION public.record_recovery_roster_checkpoint(uuid,text,uuid,bigint,bigint,text,jsonb,uuid[],text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_recovery_roster_checkpoint(uuid,text,uuid,bigint,bigint,text,jsonb,uuid[],text) TO service_role;
