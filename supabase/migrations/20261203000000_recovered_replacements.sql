-- Descartes del resto de jugadores (tras el de la Mano, 20261124000000) y
-- reparto de reemplazos en la captura privada recuperada. Mismo contrato que
-- el primer descarte: versión origen, recibo idempotente por operación,
-- primera escritura con todo el roster conectado y sin ledger. No publica la
-- sala ni ejecuta REVELAR_CARTA. Paso k => versión origen+1+k (k=1 es el
-- primer descarte). private_state NULL = revisión manual; no hay paso siguiente.
CREATE TABLE public.game_recovery_hand_steps (
  game_id uuid NOT NULL, base_version bigint NOT NULL, step int NOT NULL CHECK(step BETWEEN 2 AND 16),
  kind text NOT NULL CHECK(kind IN ('discard','replacements')), fence bigint NOT NULL,
  operation_id uuid NOT NULL UNIQUE, actor_id uuid, cards text[], private_state jsonb, accepted_at timestamptz NOT NULL,
  PRIMARY KEY(game_id,base_version,step),
  FOREIGN KEY(game_id,base_version) REFERENCES public.game_recovery_discard_actions(game_id,base_version),
  FOREIGN KEY(game_id,fence) REFERENCES public.game_recovery_successors(game_id,fence),
  CHECK((kind='discard')=(actor_id IS NOT NULL AND cards IS NOT NULL)),
  CHECK(kind='replacements' OR private_state IS NOT NULL)
);
ALTER TABLE public.game_recovery_hand_steps ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_hand_steps AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_hand_steps FROM PUBLIC,anon,authenticated,service_role;

-- Oráculo: PlayerActionCommand (DESCARTE/discard) + advanceTurnPhaseDescarte.
-- Sin el turno siguiente entra en COMPLETAR_DESCARTE con el turno intacto.
CREATE FUNCTION public.project_recovered_discard(v jsonb, p_actor_id uuid, p_cards text[], event_ms bigint)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE gs jsonb:=v->'gameState'; rt jsonb:=v->'runtime'; seat text:=v#>>'{gameState,turnPlayerId}';
  actor jsonb; idx int; hand text[]; kept text[]; next_seat text; n int:=coalesce(cardinality(p_cards),-1); rng bigint;
BEGIN
  IF (gs->>'phase'='DESCARTE' AND jsonb_typeof(v->'players')='array' AND jsonb_typeof(v->'deck')='array'
    AND jsonb_typeof(v->'seatOrder')='array' AND v->'seatOrder' ? seat AND jsonb_typeof(gs->'lastSeed')='string'
    AND jsonb_typeof(rt->'currentTimeline')='array' AND (rt->>'rngCounter')~'^[0-9]{1,16}$'
    AND p_actor_id IS NOT NULL AND event_ms IS NOT NULL AND n BETWEEN 0 AND 4 AND (n=0 OR array_ndims(p_cards)=1)
    AND n=(SELECT count(DISTINCT x) FROM unnest(p_cards) x WHERE x IS NOT NULL)) IS NOT TRUE THEN RETURN NULL; END IF;
  -- El motor no excluye a un activo en espera; ante ese estado no adivinar el turno.
  IF EXISTS(SELECT FROM jsonb_array_elements(v->'players') p WHERE p#>'{publicState,isFolded}'<>'true'::jsonb
      AND p#>'{publicState,isWaiting}' IS DISTINCT FROM 'false'::jsonb)
    OR (SELECT count(*) FROM jsonb_array_elements(v->'players') p WHERE p->>'sessionId'=seat)<>1 THEN RETURN NULL; END IF;
  SELECT p,(pos-1)::int INTO actor,idx FROM jsonb_array_elements(v->'players') WITH ORDINALITY t(p,pos)
    WHERE p->>'sessionId'=seat AND p#>>'{serverState,supabaseUserId}'=p_actor_id::text;
  IF NOT FOUND OR (actor->'publicState' @> '{"hasActed":false,"isWaiting":false,"isFolded":false,"cardCount":4}'
    AND actor#>'{serverState,pendingDiscardCards}'='[]'::jsonb AND jsonb_typeof(actor#>'{publicState,nickname}')='string'
    AND jsonb_typeof(actor#>'{serverState,cards}')='string') IS NOT TRUE THEN RETURN NULL; END IF;
  hand:=string_to_array(actor#>>'{serverState,cards}',',');
  IF (cardinality(hand)=4 AND p_cards<@hand) IS NOT TRUE THEN RETURN NULL; END IF;
  SELECT coalesce(array_agg(x ORDER BY pos),ARRAY[]::text[]) INTO kept FROM unnest(hand) WITH ORDINALITY t(x,pos) WHERE NOT x=ANY(p_cards);
  WITH seats AS (SELECT id,pos FROM jsonb_array_elements_text(v->'seatOrder') WITH ORDINALITY t(id,pos))
    SELECT id INTO next_seat FROM seats JOIN jsonb_array_elements(v->'players') p ON p->>'sessionId'=id
      WHERE id<>seat AND p->'publicState' @> '{"hasActed":false,"isWaiting":false,"isFolded":false}'
      ORDER BY (pos<=(SELECT min(pos) FROM seats WHERE id=seat)),pos LIMIT 1;
  rng:=(rt->>'rngCounter')::bigint+1;
  IF rng>9007199254740991 THEN RETURN NULL; END IF;
  actor:=actor||jsonb_build_object(
    'publicState',(actor->'publicState')||jsonb_build_object('hasActed',true,'cardCount',cardinality(kept)),
    'serverState',(actor->'serverState')||jsonb_build_object('pendingDiscardCards',to_jsonb(p_cards),'cards',array_to_string(kept,',')));
  RETURN jsonb_set(v,ARRAY['players',idx::text],actor)||jsonb_build_object(
    'deck',(v->'deck')||to_jsonb(p_cards),
    'gameState',gs||jsonb_build_object('phase',CASE WHEN next_seat IS NULL THEN 'COMPLETAR_DESCARTE' ELSE 'DESCARTE' END,
      'turnPlayerId',coalesce(next_seat,seat),'lastAction',(actor#>>'{publicState,nickname}')||
      CASE WHEN n=0 THEN ' mantiene su mano' ELSE ' bota '||n||' carta'||CASE WHEN n=1 THEN '' ELSE 's' END END),
    'runtime',rt||jsonb_build_object('rngCounter',rng,'currentTimeline',(rt->'currentTimeline')||jsonb_build_array(jsonb_build_object(
      'event','action','phase','DESCARTE','player',seat,'action','discard','droppedCards',to_jsonb(p_cards),
      'time',event_ms,'rng_state',left(encode(sha256(convert_to((gs->>'lastSeed')||':'||rng,'UTF8')),'hex'),16)))));
END $$;

-- Oráculo: ReemplazoDescartePhase. Desde la Mano en orden de asiento, todas
-- las cartas de un jugador antes del siguiente, cada una del inicio del mazo.
-- Sin eventos ni RNG. Si faltan cartas o el destinatario es ambiguo, NULL: no
-- se extrae ninguna (el motor, en cambio, seguiría sin carta).
CREATE FUNCTION public.project_recovered_replacements(v jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE players jsonb:=v->'players'; deck text[]; p jsonb; idx int; seat text; pend text[]; cards text; c text; dealt int:=0; mano_pos int;
BEGIN
  IF (v#>>'{gameState,phase}'='COMPLETAR_DESCARTE' AND jsonb_typeof(players)='array' AND jsonb_typeof(v->'deck')='array'
    AND jsonb_typeof(v->'seatOrder')='array') IS NOT TRUE THEN RETURN NULL; END IF;
  deck:=ARRAY(SELECT x FROM jsonb_array_elements_text(v->'deck') WITH ORDINALITY t(x,n) ORDER BY n);
  SELECT min(pos)::int INTO mano_pos FROM jsonb_array_elements_text(v->'seatOrder') WITH ORDINALITY t(id,pos) WHERE id=v#>>'{gameState,activeManoId}';
  IF mano_pos IS NULL THEN RETURN NULL; END IF;
  FOR seat IN SELECT s.id FROM jsonb_array_elements_text(v->'seatOrder') WITH ORDINALITY s(id,pos) ORDER BY (pos<mano_pos),pos LOOP
    SELECT x,(n-1)::int INTO p,idx FROM jsonb_array_elements(players) WITH ORDINALITY t(x,n) WHERE x->>'sessionId'=seat LIMIT 1;
    CONTINUE WHEN p IS NULL OR p#>'{publicState,isFolded}'='true'::jsonb
      OR coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(p#>'{serverState,pendingDiscardCards}')='array'
        THEN p#>'{serverState,pendingDiscardCards}' END),0)=0;
    IF (SELECT count(*) FROM jsonb_array_elements(players) x WHERE x#>>'{serverState,supabaseUserId}'=p#>>'{serverState,supabaseUserId}')<>1
      THEN RETURN NULL; END IF;
    pend:=ARRAY(SELECT jsonb_array_elements_text(p#>'{serverState,pendingDiscardCards}'));
    cards:=p#>>'{serverState,cards}';
    IF cards IS NULL OR cardinality(array_remove(string_to_array(cards,','),''))+cardinality(pend)<>4
      OR cardinality(deck)<cardinality(pend) THEN RETURN NULL; END IF;
    FOREACH c IN ARRAY pend LOOP
      cards:=CASE WHEN cards='' THEN deck[1] ELSE cards||','||deck[1] END;
      deck:=deck[2:];
    END LOOP;
    players:=jsonb_set(players,ARRAY[idx::text],p||jsonb_build_object(
      'publicState',(p->'publicState')||jsonb_build_object('cardCount',cardinality(string_to_array(cards,','))),
      'serverState',(p->'serverState')||jsonb_build_object('cards',cards,'pendingDiscardCards','[]'::jsonb)));
    dealt:=dealt+cardinality(pend);
  END LOOP;
  IF dealt=0 THEN RETURN NULL; END IF;
  RETURN v||jsonb_build_object('players',players,'deck',to_jsonb(deck));
END $$;

-- Mismas comprobaciones de linaje, permiso y plazo que apply_recovered_discard.
-- Devuelve el último estado de la mano recuperada (NULL si quedó en revisión).
CREATE FUNCTION public.lock_recovered_hand(p_game_id uuid,p_room_id text,p_source_fence bigint,p_base_version bigint,p_owner_id uuid,
  OUT o_ok boolean,OUT o_fence bigint,OUT o_step int,OUT o_state jsonb,OUT o_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i public.game_recovery_incidents%ROWTYPE; s public.game_recovery_successors%ROWTYPE;
  d public.game_recovery_discards%ROWTYPE; a public.game_recovery_discard_actions%ROWTYPE; prev public.game_recovery_hand_steps%ROWTYPE;
BEGIN
  o_ok:=false;
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') OR
    (p_game_id IS NOT NULL AND p_owner_id IS NOT NULL AND p_base_version BETWEEN 1 AND 9007199254740974) IS NOT TRUE THEN RETURN; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  -- El bloqueo del incidente serializa a todos los escritores de la partida.
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR (i.status='resumed' AND i.resolved_at IS NOT NULL AND i.resolution_reason='roster_rejoined'
    AND i.recovered_room_fence=p_source_fence AND i.recovery_claim_fence=p_source_fence
    AND i.recovered_room_owner_id=i.recovery_claim_owner_id) IS NOT TRUE THEN RETURN; END IF;
  SELECT * INTO s FROM public.game_recovery_successors WHERE game_id=p_game_id ORDER BY fence DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR (s.room_id,s.owner_id,s.source_fence,s.checkpoint_version)
    IS DISTINCT FROM (p_room_id,p_owner_id,p_source_fence,p_base_version) THEN RETURN; END IF;
  IF public.claim_unconsumed_recovery_snapshot(p_game_id,p_source_fence,p_base_version,p_owner_id,p_room_id)->'claimed'
     IS DISTINCT FROM 'true'::jsonb THEN RETURN; END IF;
  SELECT * INTO d FROM public.game_recovery_discards WHERE game_id=p_game_id AND base_version=p_base_version FOR SHARE;
  IF NOT FOUND OR d.private_state IS NULL OR d.base_state_hash<>s.state_hash THEN RETURN; END IF;
  SELECT * INTO a FROM public.game_recovery_discard_actions WHERE game_id=p_game_id AND base_version=p_base_version FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO prev FROM public.game_recovery_hand_steps WHERE game_id=p_game_id AND base_version=p_base_version ORDER BY step DESC LIMIT 1;
  o_at:=clock_timestamp();
  IF (i.recovered_room_lease_expires_at<=o_at AND i.recovery_claim_expires_at<=o_at
    AND i.recovery_deadline_at>o_at AND s.expires_at>o_at) IS NOT TRUE THEN RETURN; END IF;
  o_ok:=true; o_fence:=s.fence; o_step:=coalesce(prev.step,1);
  o_state:=CASE WHEN prev.step IS NULL THEN a.private_state ELSE prev.private_state END;
END $$;

CREATE FUNCTION public.recovered_roster_matches(v jsonb, p_connected uuid[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT (SELECT array_agg(x::uuid ORDER BY x::uuid) FROM jsonb_array_elements_text(v->'rosterUserIds') x)
    IS NOT DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(p_connected) x) AND jsonb_typeof(v->'rosterUserIds')='array'
$$;

CREATE FUNCTION public.apply_next_recovered_discard(p_game_id uuid,p_room_id text,p_source_fence bigint,p_base_version bigint,
  p_owner_id uuid,p_actor_id uuid,p_operation_id uuid,p_cards text[],p_connected uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE denied constant jsonb:='{"accepted":false}'; h record; prior public.game_recovery_hand_steps%ROWTYPE; v jsonb;
BEGIN
  IF (p_actor_id IS NOT NULL AND p_operation_id IS NOT NULL AND p_actor_id=ANY(p_connected)) IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO h FROM public.lock_recovered_hand(p_game_id,p_room_id,p_source_fence,p_base_version,p_owner_id);
  IF h.o_ok IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO prior FROM public.game_recovery_hand_steps WHERE operation_id=p_operation_id;
  IF FOUND THEN
    -- Reintento exacto del mismo actor: se reconoce sin mutar ni exigir a los demás.
    IF (prior.game_id,prior.base_version,prior.kind,prior.actor_id,prior.cards)
      IS DISTINCT FROM (p_game_id,p_base_version,'discard',p_actor_id,p_cards) THEN RETURN denied; END IF;
    RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id);
  END IF;
  IF h.o_state IS NULL OR EXISTS(SELECT FROM public.game_recovery_discard_actions WHERE operation_id=p_operation_id)
    OR public.recovered_roster_matches(h.o_state,p_connected) IS NOT TRUE THEN RETURN denied; END IF;
  v:=public.project_recovered_discard(h.o_state,p_actor_id,p_cards,floor(extract(epoch FROM h.o_at)*1000)::bigint);
  IF v IS NULL THEN RETURN denied; END IF;
  INSERT INTO public.game_recovery_hand_steps(game_id,base_version,step,kind,fence,operation_id,actor_id,cards,private_state,accepted_at)
    VALUES(p_game_id,p_base_version,h.o_step+1,'discard',h.o_fence,p_operation_id,p_actor_id,p_cards,v,h.o_at) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN denied; END IF;
  RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id);
END $$;

CREATE FUNCTION public.deal_recovered_replacements(p_game_id uuid,p_room_id text,p_source_fence bigint,p_base_version bigint,
  p_owner_id uuid,p_operation_id uuid,p_connected uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE denied constant jsonb:='{"accepted":false}'; h record; prior public.game_recovery_hand_steps%ROWTYPE; v jsonb; needed int;
BEGIN
  IF p_operation_id IS NULL THEN RETURN denied; END IF;
  SELECT * INTO h FROM public.lock_recovered_hand(p_game_id,p_room_id,p_source_fence,p_base_version,p_owner_id);
  IF h.o_ok IS NOT TRUE THEN RETURN denied; END IF;
  SELECT * INTO prior FROM public.game_recovery_hand_steps WHERE operation_id=p_operation_id;
  IF FOUND THEN
    IF (prior.game_id,prior.base_version,prior.kind) IS DISTINCT FROM (p_game_id,p_base_version,'replacements')
      OR prior.private_state IS NULL THEN RETURN denied; END IF;
    RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id);
  END IF;
  IF h.o_state IS NULL OR EXISTS(SELECT FROM public.game_recovery_discard_actions WHERE operation_id=p_operation_id)
    OR public.recovered_roster_matches(h.o_state,p_connected) IS NOT TRUE
    OR h.o_state#>>'{gameState,phase}' IS DISTINCT FROM 'COMPLETAR_DESCARTE' OR jsonb_typeof(h.o_state->'deck')<>'array' THEN RETURN denied; END IF;
  SELECT coalesce(sum(jsonb_array_length(x#>'{serverState,pendingDiscardCards}')),0) INTO needed
    FROM jsonb_array_elements(h.o_state->'players') x
    WHERE x#>'{publicState,isFolded}'<>'true'::jsonb AND jsonb_typeof(x#>'{serverState,pendingDiscardCards}')='array';
  IF needed=0 THEN RETURN denied; END IF;
  IF jsonb_array_length(h.o_state->'deck')<needed THEN
    -- Faltan cartas: no se extrae ninguna. Queda en revisión manual, sin captura jugable.
    INSERT INTO public.game_recovery_hand_steps(game_id,base_version,step,kind,fence,operation_id,private_state,accepted_at)
      VALUES(p_game_id,p_base_version,h.o_step+1,'replacements',h.o_fence,p_operation_id,NULL,h.o_at) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO public.server_alerts(severity,category,title,message,game_id,room_id,dedupe_key)
        VALUES('critical','recovered_replacements_review','Reemplazos recuperados sin cartas suficientes',
          'Revisar la mano. No se extrajo ningún reemplazo ni se movió dinero.',p_game_id,p_room_id,
          'recovered-replacements-review:'||p_game_id||':'||p_base_version) ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
    RETURN denied;
  END IF;
  v:=public.project_recovered_replacements(h.o_state);
  IF v IS NULL THEN RETURN denied; END IF;
  INSERT INTO public.game_recovery_hand_steps(game_id,base_version,step,kind,fence,operation_id,private_state,accepted_at)
    VALUES(p_game_id,p_base_version,h.o_step+1,'replacements',h.o_fence,p_operation_id,v,h.o_at) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN denied; END IF;
  RETURN jsonb_build_object('accepted',true,'operation_id',p_operation_id);
END $$;

ALTER FUNCTION public.load_successor_discard(uuid,bigint,bigint,uuid,text) RENAME TO load_successor_discard_first;
CREATE FUNCTION public.load_successor_discard(p_game_id uuid,p_source_fence bigint,p_checkpoint_version bigint,p_owner_id uuid,p_room_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE head jsonb; st public.game_recovery_hand_steps%ROWTYPE;
BEGIN
  head:=public.load_successor_discard_first(p_game_id,p_source_fence,p_checkpoint_version,p_owner_id,p_room_id);
  IF NOT (head ? 'discard_operation_id') THEN RETURN head; END IF;
  SELECT * INTO st FROM public.game_recovery_hand_steps WHERE game_id=p_game_id AND base_version=p_checkpoint_version ORDER BY step DESC LIMIT 1;
  IF NOT FOUND THEN RETURN head; END IF;
  IF st.private_state IS NULL THEN RETURN '{"loaded":false}'::jsonb; END IF;
  RETURN head||jsonb_build_object('step_operation_id',st.operation_id,'checkpoint_version',p_checkpoint_version+1+st.step,
    'private_state',st.private_state);
END $$;

REVOKE ALL ON FUNCTION public.project_recovered_discard(jsonb,uuid,text[],bigint),public.project_recovered_replacements(jsonb),
  public.lock_recovered_hand(uuid,text,bigint,bigint,uuid),public.recovered_roster_matches(jsonb,uuid[]),
  public.load_successor_discard_first(uuid,bigint,bigint,uuid,text),
  public.apply_next_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[]),
  public.deal_recovered_replacements(uuid,text,bigint,bigint,uuid,uuid,uuid[]),
  public.load_successor_discard(uuid,bigint,bigint,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.apply_next_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[]),
  public.deal_recovered_replacements(uuid,text,bigint,bigint,uuid,uuid,uuid[]),
  public.load_successor_discard(uuid,bigint,bigint,uuid,text) TO service_role;
