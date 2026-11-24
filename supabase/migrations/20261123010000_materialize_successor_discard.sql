-- Sin testigo contemporáneo no inferir conectividad ni reconstruir un estado.
-- El endpoint legacy puede confirmar un paso, pero no aportar el testigo después.
ALTER TABLE public.game_recovery_successor_checks ADD COLUMN witnessed_state_digest bytea, ADD COLUMN witnessed_roster uuid[];
CREATE FUNCTION public.accept_witnessed_successor_check(p_game_id uuid,p_room_id text,p_owner_id uuid,p_fence bigint,
  p_checkpoint_version bigint,p_state_hash text,p_actor_id uuid,p_operation_id uuid,p_connected uuid[],p_canonical_state text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE h public.game_recovery_turn_checkpoints%ROWTYPE; old_op uuid; result jsonb; denied constant jsonb:='{"accepted":false}';
BEGIN
  IF p_canonical_state IS NULL OR encode(sha256(convert_to(p_canonical_state,'UTF8')),'hex') IS DISTINCT FROM p_state_hash
    THEN RETURN denied; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN denied; END IF;
  PERFORM FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO h FROM public.game_recovery_turn_checkpoints WHERE game_id=p_game_id AND checkpoint_version=p_checkpoint_version FOR SHARE;
  IF NOT FOUND OR h.state_hash IS DISTINCT FROM p_state_hash OR h.private_state IS DISTINCT FROM p_canonical_state::jsonb
    OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_connected) x) IS DISTINCT FROM
       (SELECT array_agg(x ORDER BY x) FROM unnest(h.roster_user_ids) x) THEN RETURN denied; END IF;
  SELECT operation_id INTO old_op FROM public.game_recovery_successor_checks WHERE game_id=p_game_id AND checkpoint_version=p_checkpoint_version;
  result:=public.accept_successor_check(p_game_id,p_room_id,p_owner_id,p_fence,p_checkpoint_version,p_state_hash,p_actor_id,p_operation_id);
  IF result->'accepted'='true' AND old_op IS NULL THEN
    UPDATE public.game_recovery_successor_checks SET witnessed_state_digest=sha256(convert_to(h.private_state::text,'UTF8')),witnessed_roster=h.roster_user_ids
      WHERE operation_id=p_operation_id;
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.accept_witnessed_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid,uuid[],text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.accept_witnessed_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid,uuid[],text) TO service_role;

-- Proyección privada e idempotente del último check, no un nuevo comando.
-- private_state NULL = fuera de la transición certificada; conservar evidencia.
CREATE TABLE public.game_recovery_discards (
  game_id uuid NOT NULL, base_version bigint NOT NULL, checkpoint_version bigint NOT NULL,
  operation_id uuid NOT NULL UNIQUE REFERENCES public.game_recovery_successor_checks(operation_id),
  base_state_hash text NOT NULL, private_state jsonb,
  PRIMARY KEY(game_id,base_version),
  FOREIGN KEY(game_id,base_version) REFERENCES public.game_recovery_successor_checks(game_id,checkpoint_version),
  CHECK(checkpoint_version=base_version+1)
);
ALTER TABLE public.game_recovery_discards ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_discards AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_discards FROM PUBLIC,anon,authenticated,service_role;

-- Función pura, sin entrada de estado del cliente. El origen es el recibo
-- privado escrito por MesaRoom; el tiempo de ambos eventos es el del comando.
CREATE FUNCTION public.project_final_check_discard(v jsonb, actor_id uuid, event_ms bigint)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE gs jsonb:=v->'gameState'; rt jsonb:=v->'runtime'; p jsonb; ps jsonb; ss jsonb;
  actor text:=gs->>'turnPlayerId'; mano text:=gs->>'activeManoId'; nick text;
  active int:=0; mano_active boolean:=false; players jsonb:='[]'; cards text[]; card text;
  suits int; cards_seen text[]:='{}'; pot bigint; pique bigint; rng bigint; events jsonb;
BEGIN
  IF (gs @> '{"phase":"APUESTA_4_CARTAS","currentMaxBet":0}' AND actor<>mano AND v->'seatOrder' ? mano
    AND jsonb_typeof(v->'players')='array' AND jsonb_typeof(v->'deck')='array' AND jsonb_typeof(gs->'lastSeed')='string'
    AND jsonb_typeof(rt->'currentTimeline')='array' AND jsonb_typeof(gs->'pot')='number'
    AND jsonb_typeof(gs->'piquePot')='number' AND jsonb_typeof(rt->'rngCounter')='number'
    AND (gs->>'pot')~'^[0-9]{1,16}$' AND (gs->>'piquePot')~'^[0-9]{1,16}$'
    AND (rt->>'rngCounter')~'^[0-9]{1,16}$' AND coalesce(rt->'pendingPiqueSettlement','null')='null'::jsonb
    AND coalesce(rt->>'pendingPasoJuegoPlayerId','')='' AND coalesce(rt->>'pendingPasoJuegoPhase','')=''
    AND coalesce(rt->'pendingPiqueWinnerIds','[]')='[]'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
  pot:=(gs->>'pot')::bigint; pique:=(gs->>'piquePot')::bigint; rng:=(rt->>'rngCounter')::bigint;
  IF pot+pique>9007199254740991 OR rng>9007199254740989 THEN RETURN NULL; END IF;
  FOR p IN SELECT value FROM jsonb_array_elements(v->'players') LOOP
    ps:=p->'publicState'; ss:=p->'serverState';
    IF (ps @> '{"roundBet":0,"passedWithJuego":false}' AND p->'sessionId'=ps->'id'
      AND jsonb_typeof(ps->'isFolded')='boolean' AND jsonb_typeof(ps->'isWaiting')='boolean'
      AND jsonb_typeof(ps->'chips')='number' AND (ps->>'chips')~'^[0-9]{1,16}$'
      AND ps->'chips'<='9007199254740991'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
    IF ps->'isFolded'='false'::jsonb THEN
      IF (ps @> '{"isWaiting":false,"isAllIn":false,"cardCount":4}' AND ss->'declinedGuerraJuegoBet'='false'::jsonb
        AND ss->'pendingDiscardCards'='[]'::jsonb AND jsonb_typeof(ss->'cards')='string') IS NOT TRUE THEN RETURN NULL; END IF;
      IF p->>'sessionId'=actor THEN
        IF (ss->>'supabaseUserId'=actor_id::text AND ps->'hasActed'='false'::jsonb AND jsonb_typeof(ps->'nickname')='string') IS NOT TRUE THEN RETURN NULL; END IF;
        nick:=ps->>'nickname';
      ELSIF ps->'hasActed' IS DISTINCT FROM 'true'::jsonb THEN RETURN NULL;
      END IF;
      active:=active+1; mano_active:=mano_active OR p->>'sessionId'=mano;
      cards:=string_to_array(ss->>'cards',',');
      IF cardinality(cards)<>4 THEN RETURN NULL; END IF;
      FOREACH card IN ARRAY cards LOOP
        IF card!~'^0?[1-7]-[OCEB]$' THEN RETURN NULL; END IF;
        card:=ltrim(card,'0');
        IF card=ANY(cards_seen) THEN RETURN NULL; END IF;
        cards_seen:=array_append(cards_seen,card);
      END LOOP;
      -- Mismas tres excepciones que evaluateHand: Segunda, Primera y Chivo.
      SELECT count(DISTINCT right(x,1)) INTO suits FROM unnest(cards) x;
      IF suits IN (1,4) OR EXISTS(SELECT FROM unnest(cards) x WHERE ltrim(split_part(x,'-',1),'0') IN ('1','6','7')
        GROUP BY right(x,1) HAVING count(*)=3) THEN RETURN NULL; END IF;
    ELSIF (ps->'cardCount'='0'::jsonb AND ss->'cards'='""'::jsonb AND ss->'pendingDiscardCards'='[]'::jsonb) IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    players:=players||jsonb_build_array(jsonb_set(p,'{publicState,hasActed}','false'));
  END LOOP;
  IF active<2 OR NOT mano_active OR nick IS NULL THEN RETURN NULL; END IF;
  FOR card IN SELECT value FROM jsonb_array_elements_text(v->'deck') LOOP
    IF card IS NULL OR card!~'^0?[1-7]-[OCEB]$' OR ltrim(card,'0')=ANY(cards_seen) THEN RETURN NULL; END IF;
    cards_seen:=array_append(cards_seen,ltrim(card,'0'));
  END LOOP;
  rng:=rng+1;
  events:=rt->'currentTimeline'||jsonb_build_array(jsonb_build_object('event','action','phase','APUESTA_4_CARTAS','player',actor,
    'action','paso','time',event_ms,'rng_state',left(encode(sha256(convert_to((gs->>'lastSeed')||':'||rng,'UTF8')),'hex'),16)));
  IF pique>0 THEN
    rng:=rng+1;
    events:=events||jsonb_build_array(jsonb_build_object('event','pique_added_to_main_pot','piquePot',pique,'time',event_ms,
      'rng_state',left(encode(sha256(convert_to((gs->>'lastSeed')||':'||rng,'UTF8')),'hex'),16)));
  END IF;
  RETURN v||jsonb_build_object('players',players,'gameState',gs||jsonb_build_object('pot',pot+pique,'piquePot',0,
    'phase','DESCARTE','turnPlayerId',mano,'lastAction',nick||' pasa (check)'),'runtime',rt||jsonb_build_object(
    'rngCounter',rng,'currentTimeline',events,'pasoPendienteIds','[]'::jsonb,'pendingPasoJuegoPlayerId','','pendingPasoJuegoPhase',''));
END $$;
REVOKE ALL ON FUNCTION public.project_final_check_discard(jsonb,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.materialize_successor_discards() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; projected jsonb; n int:=0;
BEGIN
  -- Un check confirmado es una fuente durable. El fallo del dueño no cancela
  -- su efecto. Esta proyección no publica la mano ni extiende ningún lease.
  FOR r IN SELECT c.*,h.private_state,h.roster_user_ids FROM public.game_recovery_successor_checks c
    JOIN public.game_recovery_successors s ON s.game_id=c.game_id AND s.fence=c.fence
      AND s.checkpoint_version=c.checkpoint_version AND s.state_hash=c.state_hash
    JOIN public.game_recovery_turn_checkpoints h ON h.game_id=c.game_id AND h.checkpoint_version=c.checkpoint_version
      AND h.state_hash=c.state_hash AND h.fence=s.source_fence
    WHERE NOT EXISTS(SELECT FROM public.game_recovery_discards d WHERE d.game_id=c.game_id AND d.base_version=c.checkpoint_version)
    ORDER BY c.accepted_at,c.game_id LIMIT 64 FOR UPDATE OF c SKIP LOCKED
  LOOP
    projected:=CASE WHEN r.witnessed_roster=r.roster_user_ids AND r.witnessed_state_digest=sha256(convert_to(r.private_state::text,'UTF8'))
      THEN public.project_final_check_discard(r.private_state,r.actor_id,floor(extract(epoch FROM r.accepted_at)*1000)::bigint) END;
    INSERT INTO public.game_recovery_discards(game_id,base_version,checkpoint_version,operation_id,base_state_hash,private_state)
      VALUES(r.game_id,r.checkpoint_version,r.checkpoint_version+1,r.operation_id,r.state_hash,projected)
      ON CONFLICT DO NOTHING;
    IF FOUND AND projected IS NOT NULL THEN n:=n+1; END IF;
  END LOOP;
  RETURN n;
END $$;

CREATE FUNCTION public.load_successor_discard(p_game_id uuid,p_source_fence bigint,p_checkpoint_version bigint,p_owner_id uuid,p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE d public.game_recovery_discards%ROWTYPE; lease jsonb;
BEGIN
  SELECT * INTO d FROM public.game_recovery_discards WHERE game_id=p_game_id AND base_version=p_checkpoint_version AND private_state IS NOT NULL;
  IF NOT FOUND THEN RETURN '{"loaded":false}'::jsonb; END IF;
  -- La función interna recupera el permiso (misma identidad o generación
  -- nueva tras caducar); nunca devolvemos el estado de origen ya consumido.
  lease:=public.claim_unconsumed_recovery_snapshot(p_game_id,p_source_fence,p_checkpoint_version,p_owner_id,p_room_id);
  IF lease->'claimed' IS DISTINCT FROM 'true'::jsonb OR lease->>'state_hash' IS DISTINCT FROM d.base_state_hash THEN RETURN '{"loaded":false}'::jsonb; END IF;
  RETURN jsonb_build_object('loaded',true,'game_id',p_game_id,'room_id',p_room_id,'owner_id',p_owner_id,'fence',lease->'fence',
    'checkpoint_version',d.checkpoint_version,'base_state_hash',d.base_state_hash,'operation_id',d.operation_id,'private_state',d.private_state);
END $$;
REVOKE ALL ON FUNCTION public.materialize_successor_discards(),public.load_successor_discard(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.materialize_successor_discards(),public.load_successor_discard(uuid,bigint,bigint,uuid,text) TO service_role;
