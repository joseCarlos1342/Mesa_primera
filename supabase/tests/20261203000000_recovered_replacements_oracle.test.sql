-- Mismo caso que MesaRoom.test.ts («oráculo de reemplazos recuperados»).
-- Funciones puras: no tocan tablas. Solo PostgreSQL desechable.
\set ON_ERROR_STOP on
\set fx `cat fixtures/recovered_replacements_oracle.json`
SELECT set_config('oracle.fx', :'fx', false);
DO $$ BEGIN
  IF current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.project_recovered_discard(jsonb,uuid,text[],bigint)') IS NULL
    OR to_regprocedure('public.project_recovered_replacements(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Faltan las proyecciones de descarte y reemplazos recuperados'; END IF;
END $$;
DO $$ DECLARE
  fx jsonb:=current_setting('oracle.fx')::jsonb; v jsonb; w jsonb; a jsonb; p jsonb; i int:=0; s text; sig text; role text;
  uid jsonb:=(SELECT jsonb_object_agg(x->>'sessionId',x->>'userId') FROM jsonb_array_elements(fx->'players') x);
  actions jsonb:='[]'; hand jsonb; pend jsonb; counts jsonb;
BEGIN
  v:=jsonb_build_object('version',1,'seatOrder',fx->'seatOrder','deck',fx->'deck',
    'rosterUserIds',(SELECT jsonb_agg(x->'userId') FROM jsonb_array_elements(fx->'players') x),
    'players',(SELECT jsonb_agg(jsonb_build_object('sessionId',x->'sessionId',
      'publicState',jsonb_build_object('id',x->'sessionId','nickname',x->'nickname','isFolded',x->'isFolded','isWaiting',false,
        'hasActed',false,'cardCount',cardinality(array_remove(string_to_array(x->>'cards',','),''))),
      'serverState',jsonb_build_object('cards',x->'cards','pendingDiscardCards','[]'::jsonb,'supabaseUserId',x->'userId'))) FROM jsonb_array_elements(fx->'players') x),
    'gameState',jsonb_build_object('phase','DESCARTE','activeManoId',fx->'activeManoId','turnPlayerId',fx->'activeManoId',
      'lastSeed',fx->'lastSeed','lastAction','','pot',0),
    'runtime',jsonb_build_object('rngCounter',fx->'rngCounter','currentTimeline','[]'::jsonb));

  -- Fuera de turno, carta ajena, repetida, más de cuatro o fase distinta: sin proyección.
  FOREACH sig IN ARRAY ARRAY['s4|["05-B"]','s3|["02-O"]','s3|["01-B","01-B"]','s3|["05-O","06-C","07-E","01-B","02-O"]'] LOOP
    IF public.project_recovered_discard(v,(uid->>split_part(sig,'|',1))::uuid,
      ARRAY(SELECT jsonb_array_elements_text(split_part(sig,'|',2)::jsonb)),1) IS NOT NULL THEN RAISE EXCEPTION 'Proyectó descarte inválido %',sig; END IF;
  END LOOP;
  IF public.project_recovered_discard(jsonb_set(v,'{gameState,phase}','"GUERRA"'),(uid->>'s3')::uuid,'{}',1) IS NOT NULL
    OR public.project_recovered_replacements(v) IS NOT NULL THEN RAISE EXCEPTION 'Proyectó en otra fase'; END IF;

  FOR a IN SELECT x FROM jsonb_array_elements(fx->'discards') x LOOP
    i:=i+1;
    w:=public.project_recovered_discard(v,(uid->>(a->>'sessionId'))::uuid,ARRAY(SELECT jsonb_array_elements_text(a->'cards')),1000+i);
    IF w IS NULL THEN RAISE EXCEPTION 'No proyectó el descarte %',a; END IF;
    -- Quien ya actuó no puede repetir su descarte.
    IF public.project_recovered_discard(w,(uid->>(a->>'sessionId'))::uuid,'{}',1) IS NOT NULL THEN RAISE EXCEPTION 'Repitió el descarte de %',a; END IF;
    v:=w; actions:=actions||to_jsonb(v#>>'{gameState,lastAction}');
  END LOOP;
  SELECT jsonb_object_agg(x->>'sessionId',x#>'{serverState,cards}'),jsonb_object_agg(x->>'sessionId',x#>'{serverState,pendingDiscardCards}')
    INTO hand,pend FROM jsonb_array_elements(v->'players') x;
  IF actions IS DISTINCT FROM fx#>'{afterDiscards,lastActions}' OR v#>'{gameState,phase}' IS DISTINCT FROM fx#>'{afterDiscards,phase}'
    OR v#>'{gameState,turnPlayerId}' IS DISTINCT FROM fx#>'{afterDiscards,turnPlayerId}'
    OR v#>'{gameState,lastAction}' IS DISTINCT FROM fx#>'{afterDiscards,lastAction}'
    OR v#>'{runtime,rngCounter}' IS DISTINCT FROM fx#>'{afterDiscards,rngCounter}'
    OR v->'deck' IS DISTINCT FROM fx#>'{afterDiscards,deck}' OR hand IS DISTINCT FROM fx#>'{afterDiscards,hands}'
    OR pend IS DISTINCT FROM fx#>'{afterDiscards,pending}' THEN RAISE EXCEPTION 'Descartes distintos del motor: %',v; END IF;
  i:=0;
  FOR a IN SELECT x FROM jsonb_array_elements(fx->'discards') x LOOP
    p:=v#>ARRAY['runtime','currentTimeline',i::text]; i:=i+1;
    IF (p->>'player',p->'droppedCards',p->>'rng_state',p->>'action',p->>'phase',p->>'event')
      IS DISTINCT FROM (a->>'sessionId',a->'cards',left(encode(sha256(convert_to((fx->>'lastSeed')||':'||((fx->>'rngCounter')::int+i),'UTF8')),'hex'),16),
        'discard','DESCARTE','action') THEN RAISE EXCEPTION 'Evento distinto del motor: %',p; END IF;
  END LOOP;

  -- Si faltan cartas no se extrae ninguna, ni parcialmente.
  IF public.project_recovered_replacements(jsonb_set(v,'{deck}',(SELECT jsonb_agg(x) FROM jsonb_array_elements(v->'deck') WITH ORDINALITY t(x,n) WHERE n<=5))) IS NOT NULL
    OR public.project_recovered_replacements(jsonb_set(v,'{players,0,serverState,supabaseUserId}',v#>'{players,2,serverState,supabaseUserId}')) IS NOT NULL
    THEN RAISE EXCEPTION 'Repartió con mazo corto o destinatario ambiguo'; END IF;
  w:=public.project_recovered_replacements(v);
  SELECT jsonb_object_agg(x->>'sessionId',x#>'{serverState,cards}'),jsonb_object_agg(x->>'sessionId',x#>'{publicState,cardCount}'),
    bool_and(x#>'{serverState,pendingDiscardCards}'='[]'::jsonb OR x#>'{publicState,isFolded}'='true') INTO hand,counts,s FROM jsonb_array_elements(w->'players') x;
  IF w->'deck' IS DISTINCT FROM fx#>'{afterReplacements,deck}' OR hand IS DISTINCT FROM fx#>'{afterReplacements,hands}'
    OR counts IS DISTINCT FROM fx#>'{afterReplacements,cardCounts}' OR s IS DISTINCT FROM 'true'
    OR w#>'{gameState,phase}' IS DISTINCT FROM fx#>'{afterReplacements,phase}' OR w->'gameState' IS DISTINCT FROM v->'gameState'
    OR w->'runtime' IS DISTINCT FROM v->'runtime' THEN RAISE EXCEPTION 'Reemplazos distintos del motor: %',w; END IF;
  IF public.project_recovered_replacements(w) IS NOT NULL THEN RAISE EXCEPTION 'Repartió dos veces'; END IF;

  FOREACH role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH sig IN ARRAY ARRAY['public.project_recovered_discard(jsonb,uuid,text[],bigint)','public.project_recovered_replacements(jsonb)'] LOOP
      IF has_function_privilege(role,sig,'EXECUTE') THEN RAISE EXCEPTION 'Proyección ejecutable por %',role; END IF;
    END LOOP;
  END LOOP;
END $$;
