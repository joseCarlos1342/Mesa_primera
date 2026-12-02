-- Ejecutar después de 20261124000000_apply_recovered_discard en el clon desechable nextturn_test.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'nextturn_test' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.apply_next_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[])') IS NULL
    OR to_regprocedure('public.deal_recovered_replacements(uuid,text,bigint,bigint,uuid,uuid,uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Faltan los descartes restantes y el reparto de reemplazos recuperados'; END IF;
END $$;
DO $$ DECLARE
  d public.game_recovery_discards%ROWTYPE; s public.game_recovery_successors%ROWTYPE;
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  denied constant jsonb:='{"accepted":false}'; first jsonb; st jsonb; nx jsonb; dealt jsonb; p jsonb;
  actor uuid; mano uuid; roster uuid[]; hand text[]; cards text[]; mano_kept text; mano_pending text[];
  op uuid:=gen_random_uuid(); deal_op uuid:=gen_random_uuid(); first_op uuid; deck text[];
  q text; deal_q text; load_q text; bad text; result jsonb; pid_a int; pid_b int; role text; sig text;
  ledger_before jsonb; wallets_before jsonb; alerts_before bigint;
BEGIN
  SELECT * INTO STRICT d FROM public.game_recovery_discards WHERE private_state IS NOT NULL;
  SELECT * INTO STRICT s FROM public.game_recovery_successors WHERE game_id=d.game_id ORDER BY fence DESC LIMIT 1;
  SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) INTO ledger_before FROM public.ledger l;
  SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) INTO wallets_before FROM public.wallets w;
  SELECT count(*) INTO alerts_before FROM public.server_alerts;
  PERFORM extensions.dblink_connect('rest_a',conn); PERFORM extensions.dblink_connect('rest_b',conn);
  PERFORM extensions.dblink_exec('rest_a',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=now()+interval ''2 minutes'' WHERE game_id=%L',d.game_id));
  PERFORM extensions.dblink_exec('rest_a',format('UPDATE public.game_recovery_successors SET expires_at=now()+interval ''30 seconds'' WHERE game_id=%L AND fence=%s',d.game_id,s.fence));
  PERFORM extensions.dblink_exec('rest_a','SET ROLE service_role'); PERFORM extensions.dblink_exec('rest_b','SET ROLE service_role');
  load_q:=format('SELECT public.load_successor_discard(%L,%s,%s,%L,%L)',d.game_id,s.source_fence,d.base_version,s.owner_id,s.room_id);
  first:=(SELECT j FROM extensions.dblink('rest_a',load_q) t(j jsonb)); st:=first->'private_state';
  first_op:=(first->>'discard_operation_id')::uuid;
  IF first_op IS NULL OR (first->>'checkpoint_version')::bigint<>d.base_version+2 OR first ? 'step_operation_id' THEN
    RAISE EXCEPTION 'Sin pasos posteriores la lectura debe ser la del primer descarte: %',first; END IF;
  SELECT array_agg(x::uuid) INTO roster FROM jsonb_array_elements_text(st->'rosterUserIds') x;
  SELECT (x#>>'{serverState,supabaseUserId}')::uuid,string_to_array(x#>>'{serverState,cards}',',') INTO STRICT actor,hand
    FROM jsonb_array_elements(st->'players') x WHERE x->>'sessionId'=st#>>'{gameState,turnPlayerId}';
  SELECT (x#>>'{serverState,supabaseUserId}')::uuid,x#>>'{serverState,cards}',ARRAY(SELECT jsonb_array_elements_text(x#>'{serverState,pendingDiscardCards}'))
    INTO STRICT mano,mano_kept,mano_pending FROM jsonb_array_elements(st->'players') x WHERE x->>'sessionId'=st#>>'{gameState,activeManoId}';
  cards:=hand[3:3];
  q:=format('SELECT public.apply_next_recovered_discard(%L,%L,%s,%s,%L,%L,%L,%L::text[],%L::uuid[])',
    d.game_id,s.room_id,s.source_fence,d.base_version,s.owner_id,actor,op,cards,roster);
  -- La Mano ya descartó; el UUID del primer descarte no es reutilizable; nadie
  -- escribe sin todos los transportes, con otro propietario o con cartas ajenas.
  FOREACH bad IN ARRAY ARRAY[replace(q,quote_literal(actor),quote_literal(mano)),replace(q,op::text,first_op::text),
    replace(q,roster::text,ARRAY[actor]::text),replace(q,s.owner_id::text,gen_random_uuid()::text),
    replace(q,cards::text,ARRAY[mano_pending[1]]::text),replace(q,format('%s,%s',s.source_fence,d.base_version),format('%s,%s',s.source_fence,d.base_version+1))] LOOP
    IF (SELECT j FROM extensions.dblink('rest_b',bad) t(j jsonb)) IS DISTINCT FROM denied THEN RAISE EXCEPTION 'Aceptó descarte no válido: %',bad; END IF;
  END LOOP;
  -- Pérdida del escritor antes del commit: se sigue leyendo el primer descarte.
  PERFORM extensions.dblink_exec('rest_a','BEGIN');
  IF (SELECT j FROM extensions.dblink('rest_a',q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op) THEN
    RAISE EXCEPTION 'No preparó el descarte siguiente'; END IF;
  PERFORM extensions.dblink_exec('rest_a','ROLLBACK');
  IF (SELECT j FROM extensions.dblink('rest_a',load_q) t(j jsonb)) IS DISTINCT FROM first OR EXISTS(SELECT FROM public.game_recovery_hand_steps)
    THEN RAISE EXCEPTION 'Descarte no confirmado sobrevivió al rollback'; END IF;
  -- Dos órdenes distintas para el mismo turno: solo una se aplica.
  SELECT id INTO pid_a FROM extensions.dblink('rest_a','SELECT pg_backend_pid()') t(id int);
  SELECT id INTO pid_b FROM extensions.dblink('rest_b','SELECT pg_backend_pid()') t(id int);
  PERFORM extensions.dblink_exec('rest_a','BEGIN');
  IF (SELECT j FROM extensions.dblink('rest_a',q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op) THEN
    RAISE EXCEPTION 'No confirmó el descarte siguiente'; END IF;
  PERFORM extensions.dblink_send_query('rest_b',replace(q,op::text,gen_random_uuid()::text));
  PERFORM turn_test.wait_for_lock(pid_a,pid_b); PERFORM extensions.dblink_exec('rest_a','COMMIT');
  IF (SELECT j FROM extensions.dblink_get_result('rest_b') t(j jsonb)) IS DISTINCT FROM denied THEN RAISE EXCEPTION 'Doble descarte siguiente'; END IF;
  PERFORM * FROM extensions.dblink_get_result('rest_b') t(j jsonb); -- vacía la conexión para reutilizarla
  -- Reintento exacto: se reconoce aunque falten los demás; con otras cartas, no.
  IF (SELECT j FROM extensions.dblink('rest_a',replace(q,roster::text,ARRAY[actor]::text)) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op)
    OR (SELECT j FROM extensions.dblink('rest_a',replace(q,cards::text,hand[4:4]::text)) t(j jsonb)) IS DISTINCT FROM denied
    OR (SELECT count(*) FROM public.game_recovery_hand_steps)<>1 THEN RAISE EXCEPTION 'Reintento de descarte no idempotente'; END IF;
  nx:=(SELECT j FROM extensions.dblink('rest_a',load_q) t(j jsonb));
  deck:=ARRAY(SELECT jsonb_array_elements_text(nx#>'{private_state,deck}'));
  SELECT x INTO STRICT p FROM jsonb_array_elements(nx#>'{private_state,players}') x WHERE x#>>'{serverState,supabaseUserId}'=actor::text;
  IF nx->>'step_operation_id' IS DISTINCT FROM op::text OR nx->>'discard_operation_id' IS DISTINCT FROM first_op::text
    OR (nx->>'checkpoint_version')::bigint<>d.base_version+3 OR nx#>>'{private_state,gameState,phase}'<>'COMPLETAR_DESCARTE'
    OR nx#>'{private_state,deck}' IS DISTINCT FROM (st->'deck')||to_jsonb(cards)
    OR p#>>'{serverState,cards}' IS DISTINCT FROM array_to_string(hand[1:2]||hand[4:4],',')
    OR p#>'{serverState,pendingDiscardCards}' IS DISTINCT FROM to_jsonb(cards) OR p#>'{publicState,cardCount}'<>'3'
    THEN RAISE EXCEPTION 'Estado tras el último descarte incorrecto: %',nx; END IF;

  deal_q:=format('SELECT public.deal_recovered_replacements(%L,%L,%s,%s,%L,%L,%L::uuid[])',
    d.game_id,s.room_id,s.source_fence,d.base_version,s.owner_id,deal_op,roster);
  FOREACH bad IN ARRAY ARRAY[replace(deal_q,roster::text,ARRAY[actor]::text),replace(deal_q,deal_op::text,op::text),
    replace(deal_q,s.owner_id::text,gen_random_uuid()::text)] LOOP
    IF (SELECT j FROM extensions.dblink('rest_b',bad) t(j jsonb)) IS DISTINCT FROM denied THEN RAISE EXCEPTION 'Aceptó reparto no válido: %',bad; END IF;
  END LOOP;
  IF (SELECT j FROM extensions.dblink('rest_b',replace(replace(q,op::text,gen_random_uuid()::text),cards::text,'{}')) t(j jsonb)) IS DISTINCT FROM denied
    THEN RAISE EXCEPTION 'Aceptó un descarte tras el último turno'; END IF;
  -- Si faltan cartas no se extrae ninguna: revisión manual durable y alerta.
  PERFORM extensions.dblink_exec('rest_a','BEGIN');
  PERFORM extensions.dblink_exec('rest_a','RESET ROLE');
  PERFORM extensions.dblink_exec('rest_a',format('UPDATE public.game_recovery_hand_steps SET private_state=jsonb_set(private_state,''{deck}'',%L) WHERE game_id=%L',
    to_jsonb(deck[1:2]),d.game_id));
  PERFORM extensions.dblink_exec('rest_a','SET ROLE service_role');
  IF (SELECT j FROM extensions.dblink('rest_a',deal_q) t(j jsonb)) IS DISTINCT FROM denied
    OR (SELECT j FROM extensions.dblink('rest_a',replace(deal_q,roster::text,ARRAY[actor]::text)) t(j jsonb)) IS DISTINCT FROM denied
    OR (SELECT j FROM extensions.dblink('rest_a',load_q) t(j jsonb)) IS DISTINCT FROM '{"loaded":false}' THEN RAISE EXCEPTION 'Repartió con mazo corto'; END IF;
  PERFORM extensions.dblink_exec('rest_a','RESET ROLE');
  IF (SELECT n FROM extensions.dblink('rest_a',format('SELECT count(*) FROM public.game_recovery_hand_steps WHERE game_id=%L AND kind=''replacements'' AND private_state IS NULL',d.game_id)) t(n bigint))<>1
    OR (SELECT n FROM extensions.dblink('rest_a',format('SELECT count(*) FROM public.server_alerts WHERE game_id=%L AND category=''recovered_replacements_review''',d.game_id)) t(n bigint))<>1
    THEN RAISE EXCEPTION 'Sin revisión durable del mazo corto'; END IF;
  PERFORM extensions.dblink_exec('rest_a','ROLLBACK');
  PERFORM extensions.dblink_exec('rest_a','SET ROLE service_role');
  -- Rollback del reparto y carrera entre dos procesos.
  PERFORM extensions.dblink_exec('rest_a','BEGIN');
  IF (SELECT j FROM extensions.dblink('rest_a',deal_q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',deal_op) THEN
    RAISE EXCEPTION 'No preparó el reparto'; END IF;
  PERFORM extensions.dblink_exec('rest_a','ROLLBACK');
  IF (SELECT j FROM extensions.dblink('rest_a',load_q) t(j jsonb)) IS DISTINCT FROM nx THEN RAISE EXCEPTION 'Reparto no confirmado sobrevivió al rollback'; END IF;
  PERFORM extensions.dblink_exec('rest_a','BEGIN');
  IF (SELECT j FROM extensions.dblink('rest_a',deal_q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',deal_op) THEN
    RAISE EXCEPTION 'No confirmó el reparto'; END IF;
  PERFORM extensions.dblink_send_query('rest_b',replace(deal_q,deal_op::text,gen_random_uuid()::text));
  PERFORM turn_test.wait_for_lock(pid_a,pid_b); PERFORM extensions.dblink_exec('rest_a','COMMIT');
  IF (SELECT j FROM extensions.dblink_get_result('rest_b') t(j jsonb)) IS DISTINCT FROM denied THEN RAISE EXCEPTION 'Doble reparto'; END IF;
  PERFORM * FROM extensions.dblink_get_result('rest_b') t(j jsonb); -- vacía la conexión para reutilizarla
  IF (SELECT j FROM extensions.dblink('rest_b',replace(deal_q,roster::text,ARRAY[mano]::text)) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',deal_op)
    OR (SELECT j FROM extensions.dblink('rest_b',replace(q,roster::text,ARRAY[actor]::text)) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op)
    OR (SELECT count(*) FROM public.game_recovery_hand_steps)<>2 THEN RAISE EXCEPTION 'Reintento del reparto no idempotente'; END IF;
  dealt:=(SELECT j FROM extensions.dblink('rest_b',load_q) t(j jsonb));
  IF dealt->>'step_operation_id' IS DISTINCT FROM deal_op::text OR (dealt->>'checkpoint_version')::bigint<>d.base_version+4
    OR dealt#>'{private_state,deck}' IS DISTINCT FROM to_jsonb(deck[4:]) OR dealt#>'{private_state,gameState}' IS DISTINCT FROM nx#>'{private_state,gameState}'
    OR (SELECT x#>>'{serverState,cards}' FROM jsonb_array_elements(dealt#>'{private_state,players}') x WHERE x#>>'{serverState,supabaseUserId}'=mano::text)
       IS DISTINCT FROM array_to_string(array_remove(ARRAY[nullif(mano_kept,'')],NULL)||deck[1:2],',')
    OR (SELECT x#>>'{serverState,cards}' FROM jsonb_array_elements(dealt#>'{private_state,players}') x WHERE x#>>'{serverState,supabaseUserId}'=actor::text)
       IS DISTINCT FROM array_to_string(hand[1:2]||hand[4:4]||deck[3:3],',')
    OR EXISTS(SELECT FROM jsonb_array_elements(dealt#>'{private_state,players}') x WHERE x#>'{serverState,pendingDiscardCards}'<>'[]'
      OR (x#>>'{publicState,isFolded}'='false' AND x#>'{publicState,cardCount}'<>'4'))
    THEN RAISE EXCEPTION 'Reparto distinto del orden del motor: %',dealt; END IF;
  IF (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) IS DISTINCT FROM ledger_before
    OR (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) IS DISTINCT FROM wallets_before
    OR (SELECT count(*) FROM public.server_alerts)<>alerts_before THEN RAISE EXCEPTION 'Movió dinero o alertó sin motivo'; END IF;
  FOREACH role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(role,'public.game_recovery_hand_steps','SELECT,INSERT,UPDATE,DELETE')
      OR has_function_privilege(role,'public.load_successor_discard_first(uuid,bigint,bigint,uuid,text)','EXECUTE')
      OR has_function_privilege(role,'public.lock_recovered_hand(uuid,text,bigint,bigint,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Permisos excesivos para %',role; END IF;
    FOREACH sig IN ARRAY ARRAY['public.apply_next_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[])',
      'public.deal_recovered_replacements(uuid,text,bigint,bigint,uuid,uuid,uuid[])','public.load_successor_discard(uuid,bigint,bigint,uuid,text)'] LOOP
      IF has_function_privilege(role,sig,'EXECUTE') IS DISTINCT FROM (role='service_role') THEN RAISE EXCEPTION 'ACL de % para %',sig,role; END IF;
    END LOOP;
  END LOOP;
  PERFORM extensions.dblink_disconnect('rest_a'); PERFORM extensions.dblink_disconnect('rest_b');
END $$;
