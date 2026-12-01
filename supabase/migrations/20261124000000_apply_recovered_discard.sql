-- Primer descarte de la Mano en una captura privada de DESCARTE. No repartir
-- reemplazos ni ejecutar fin de fase aquí. La elección se conserva en orden.
CREATE TABLE public.game_recovery_discard_actions (
  game_id uuid NOT NULL, base_version bigint NOT NULL, fence bigint NOT NULL,
  operation_id uuid NOT NULL UNIQUE, actor_id uuid NOT NULL, cards text[] NOT NULL,
  private_state jsonb NOT NULL, accepted_at timestamptz NOT NULL,
  PRIMARY KEY(game_id,base_version),
  FOREIGN KEY(game_id,base_version) REFERENCES public.game_recovery_discards(game_id,base_version),
  FOREIGN KEY(game_id,fence) REFERENCES public.game_recovery_successors(game_id,fence)
);
ALTER TABLE public.game_recovery_discard_actions ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_discard_actions AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_discard_actions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.apply_recovered_discard(p_game_id uuid,p_room_id text,p_source_fence bigint,p_base_version bigint,
  p_owner_id uuid,p_actor_id uuid,p_operation_id uuid,p_cards text[],p_connected uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE denied constant jsonb:='{"accepted":false}'; i public.game_recovery_incidents%ROWTYPE;
  s public.game_recovery_successors%ROWTYPE; d public.game_recovery_discards%ROWTYPE;
  prior public.game_recovery_discard_actions%ROWTYPE; v jsonb; gs jsonb; rt jsonb; actor jsonb; seat text; next_seat text;
  idx int; hand text[]; kept text[]; roster uuid[]; n int:=cardinality(p_cards); rng bigint; at_time timestamptz;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') OR
     (p_actor_id IS NOT NULL AND p_operation_id IS NOT NULL AND p_owner_id IS NOT NULL AND n BETWEEN 0 AND 4
      AND (n=0 OR array_ndims(p_cards)=1) AND n=(SELECT count(DISTINCT x) FROM unnest(p_cards) x)) IS NOT TRUE THEN RETURN denied; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR (i.status='resumed' AND i.resolved_at IS NOT NULL AND i.resolution_reason='roster_rejoined'
    AND i.recovered_room_fence=p_source_fence AND i.recovery_claim_fence=p_source_fence
    AND i.recovered_room_owner_id=i.recovery_claim_owner_id) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO s FROM public.game_recovery_successors WHERE game_id=p_game_id ORDER BY fence DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR (s.room_id,s.owner_id,s.source_fence,s.checkpoint_version)
    IS DISTINCT FROM (p_room_id,p_owner_id,p_source_fence,p_base_version) THEN RETURN denied; END IF;
  -- Ya se bloqueó la última reserva de este mismo propietario y sala. La
  -- comprobación canónica del linaje no puede crearle otra ni renovársela.
  IF public.claim_unconsumed_recovery_snapshot(p_game_id,p_source_fence,p_base_version,p_owner_id,p_room_id)->'claimed'
     IS DISTINCT FROM 'true'::jsonb THEN RETURN denied; END IF;
  SELECT * INTO d FROM public.game_recovery_discards WHERE game_id=p_game_id AND base_version=p_base_version FOR SHARE;
  IF NOT FOUND OR d.private_state IS NULL OR d.base_state_hash<>s.state_hash THEN RETURN denied; END IF;
  v:=d.private_state; gs:=v->'gameState'; rt:=v->'runtime'; seat:=gs->>'turnPlayerId';
  IF (gs->>'phase'='DESCARTE' AND gs->>'activeManoId'=seat AND p_base_version<=9007199254740989) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT array_agg(x::uuid ORDER BY x::uuid) INTO roster FROM jsonb_array_elements_text(v->'rosterUserIds') x;
  IF (p_actor_id=ANY(p_connected)) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT p,(pos-1)::int INTO actor,idx FROM jsonb_array_elements(v->'players') WITH ORDINALITY t(p,pos)
    WHERE p->>'sessionId'=seat AND p#>>'{serverState,supabaseUserId}'=p_actor_id::text;
  IF NOT FOUND OR (actor->'publicState' @> '{"hasActed":false,"isWaiting":false,"isFolded":false,"cardCount":4}' AND
     actor#>'{serverState,pendingDiscardCards}'='[]'::jsonb) IS NOT TRUE THEN RETURN denied; END IF;
  hand:=string_to_array(actor#>>'{serverState,cards}',',');
  IF (cardinality(hand)=4 AND p_cards<@hand) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT coalesce(array_agg(x ORDER BY pos),ARRAY[]::text[]) INTO kept FROM unnest(hand) WITH ORDINALITY t(x,pos) WHERE NOT x=ANY(p_cards);
  -- Orden circular de asientos, no de inserción en el Schema.
  WITH seats AS (SELECT id,pos FROM jsonb_array_elements_text(v->'seatOrder') WITH ORDINALITY t(id,pos))
    SELECT id INTO next_seat FROM seats JOIN jsonb_array_elements(v->'players') p ON p->>'sessionId'=id
      WHERE id<>seat AND p->'publicState' @> '{"hasActed":false,"isWaiting":false,"isFolded":false}'
      ORDER BY (pos<=(SELECT pos FROM seats WHERE id=seat)),pos LIMIT 1;
  IF next_seat IS NULL THEN RETURN denied; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('successor-discard'),hashtext(p_operation_id::text));
  LOCK TABLE public.game_recovery_discard_actions IN ROW EXCLUSIVE MODE;
  SELECT * INTO prior FROM public.game_recovery_discard_actions WHERE game_id=p_game_id AND base_version=p_base_version;
  at_time:=clock_timestamp();
  IF (i.recovered_room_lease_expires_at<=at_time AND i.recovery_claim_expires_at<=at_time
    AND i.recovery_deadline_at>at_time AND s.expires_at>at_time) IS NOT TRUE THEN RETURN denied; END IF;
  IF prior.operation_id IS NOT NULL THEN
    IF (prior.operation_id,prior.actor_id,prior.cards) IS DISTINCT FROM (p_operation_id,p_actor_id,p_cards) THEN RETURN denied; END IF;
  ELSE
    -- Una escritura requiere testigo completo; reconocer el recibo existente
    -- del mismo actor no modifica la partida ni exige que vuelvan los demás.
    IF roster IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(p_connected) x) THEN RETURN denied; END IF;
    rng:=(rt->>'rngCounter')::bigint+1;
    IF rng>9007199254740991 THEN RETURN denied; END IF;
    actor:=actor||jsonb_build_object(
      'publicState',(actor->'publicState')||jsonb_build_object('hasActed',true,'cardCount',cardinality(kept)),
      'serverState',(actor->'serverState')||jsonb_build_object('pendingDiscardCards',to_jsonb(p_cards),'cards',array_to_string(kept,',')));
    v:=jsonb_set(v,ARRAY['players',idx::text],actor)||jsonb_build_object(
      'deck',(v->'deck')||to_jsonb(p_cards),
      'gameState',gs||jsonb_build_object('turnPlayerId',next_seat,'lastAction',(actor#>>'{publicState,nickname}')||
        CASE WHEN n=0 THEN ' mantiene su mano' ELSE ' bota '||n||' carta'||CASE WHEN n=1 THEN '' ELSE 's' END END),
      'runtime',rt||jsonb_build_object('rngCounter',rng,'currentTimeline',(rt->'currentTimeline')||jsonb_build_array(jsonb_build_object(
        'event','action','phase','DESCARTE','player',seat,'action','discard','droppedCards',to_jsonb(p_cards),
        'time',floor(extract(epoch FROM at_time)*1000)::bigint,'rng_state',left(encode(sha256(convert_to((gs->>'lastSeed')||':'||rng,'UTF8')),'hex'),16)))));
    INSERT INTO public.game_recovery_discard_actions(game_id,base_version,fence,operation_id,actor_id,cards,private_state,accepted_at)
      VALUES(p_game_id,p_base_version,s.fence,p_operation_id,p_actor_id,p_cards,v,at_time) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN denied; END IF;
  END IF;
  RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id);
END $$;
ALTER FUNCTION public.load_successor_discard(uuid,bigint,bigint,uuid,text) RENAME TO load_successor_discard_origin;
REVOKE ALL ON FUNCTION public.load_successor_discard_origin(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.load_successor_discard(p_game_id uuid,p_source_fence bigint,p_checkpoint_version bigint,p_owner_id uuid,p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE origin jsonb; a public.game_recovery_discard_actions%ROWTYPE;
BEGIN
  origin:=public.load_successor_discard_origin(p_game_id,p_source_fence,p_checkpoint_version,p_owner_id,p_room_id);
  IF origin->'loaded' IS DISTINCT FROM 'true'::jsonb THEN RETURN '{"loaded":false}'::jsonb; END IF;
  SELECT * INTO a FROM public.game_recovery_discard_actions WHERE game_id=p_game_id AND base_version=p_checkpoint_version;
  IF NOT FOUND THEN RETURN origin; END IF;
  RETURN origin||jsonb_build_object('discard_operation_id',a.operation_id,'checkpoint_version',p_checkpoint_version+2,'private_state',a.private_state);
END $$;
REVOKE ALL ON FUNCTION public.apply_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[]),
  public.load_successor_discard(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.apply_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[]),
  public.load_successor_discard(uuid,bigint,bigint,uuid,text) TO service_role;
