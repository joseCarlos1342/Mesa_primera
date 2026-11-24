-- Tras las fixtures de turno, sucesor y paso. Solo PostgreSQL desechable.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'nextturn_test' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.materialize_successor_discards()') IS NULL THEN RAISE EXCEPTION 'Falta materializar DESCARTE tras el paso confirmado'; END IF;
END $$;
DO $$ DECLARE
  g uuid:='00000000-0000-0000-0000-000000000019'; c public.game_recovery_successor_checks%ROWTYPE;
  s public.game_recovery_successors%ROWTYPE; base jsonb; v jsonb; p jsonb; actor text; mano text;
  idx int; n int; q text; j jsonb; saved jsonb; denied constant jsonb:='{"loaded":false}';
  owner2 uuid:=gen_random_uuid(); conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  ledger_before jsonb; wallets_before jsonb; op_before jsonb; sig text; witness_q text; canon text; fresh_op uuid:=gen_random_uuid();
BEGIN
  FOREACH sig IN ARRAY ARRAY['public.materialize_successor_discards()','public.load_successor_discard(uuid,bigint,bigint,uuid,text)'] LOOP
    IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('authenticated',sig,'EXECUTE')
      OR NOT has_function_privilege('service_role',sig,'EXECUTE') THEN RAISE EXCEPTION 'ACL incorrectos'; END IF;
  END LOOP;
  IF has_table_privilege('service_role','public.game_recovery_discards','SELECT,INSERT,UPDATE,DELETE') OR
    has_table_privilege('authenticated','public.game_recovery_discards','SELECT') THEN RAISE EXCEPTION 'Capturas expuestas'; END IF;
  SELECT * INTO STRICT c FROM public.game_recovery_successor_checks WHERE game_id=g;
  SELECT * INTO STRICT s FROM public.game_recovery_successors WHERE game_id=g AND fence=c.fence;
  SELECT private_state INTO STRICT base FROM public.game_recovery_turn_checkpoints WHERE game_id=g AND checkpoint_version=c.checkpoint_version;
  actor:=base#>>'{gameState,turnPlayerId}'; mano:=CASE actor WHEN 'old-a' THEN 'old-b' ELSE 'old-a' END;
  -- Preparar un segundo caso sobre el clon: completar los campos antes de confirmar su check.
  base:=jsonb_set(base,'{gameState}',base->'gameState'||jsonb_build_object('activeManoId',mano,'lastSeed','mesa','pot',2000000,'piquePot',1000000));
  base:=jsonb_set(base,'{runtime}',base->'runtime'||'{"rngCounter":4,"pasoPendienteIds":[],"pendingPasoJuegoPlayerId":"","pendingPasoJuegoPhase":""}');
  FOR idx IN 0..1 LOOP
    p:=base#>ARRAY['players',idx::text];
    p:=jsonb_set(p,'{publicState}',p->'publicState'||jsonb_build_object('isWaiting',false,'isFolded',false,'hasActed',p->>'sessionId'<>actor,
      'passedWithJuego',false,'roundBet',0,'isAllIn',false,'nickname',p->>'sessionId','chips',8500000,'cardCount',4));
    p:=jsonb_set(p,'{serverState}',p->'serverState'||jsonb_build_object('declinedGuerraJuegoBet',false,'pendingDiscardCards','[]'::jsonb,'cards',
      CASE idx WHEN 0 THEN '01-O,04-O,05-B,07-E' ELSE '01-C,04-C,05-E,07-B' END));
    base:=jsonb_set(base,ARRAY['players',idx::text],p);
  END LOOP;
  -- No fabricar DESCARTE si habría una decisión de juego, un jugador aún
  -- por actuar, devolución, liquidación pendiente o cartas contradictorias.
  FOREACH v IN ARRAY ARRAY[
    jsonb_set(base,'{players,0,serverState,cards}','"01-O,02-O,03-O,04-O"'),
    jsonb_set(base,'{players,0,serverState,cards}','"01-O,02-C,03-E,04-B"'),
    jsonb_set(base,'{players,0,serverState,cards}','"01-O,06-O,07-O,02-C"'),
    jsonb_set(base,'{players,1,publicState,roundBet}','50000'),
    jsonb_set(base,'{runtime,pendingPiqueSettlement}','{}'),
    jsonb_set(base,'{deck}','["1-O"]'),
    jsonb_set(base,'{players,0,publicState,chips}','-1')
  ] LOOP
    IF public.project_final_check_discard(v,c.actor_id,12345) IS NOT NULL THEN
      RAISE EXCEPTION 'Se proyectó un caso no certificado'; END IF;
  END LOOP;
  PERFORM extensions.dblink_connect('m1',conn); PERFORM extensions.dblink_connect('m2',conn);
  PERFORM extensions.dblink_exec('m1','BEGIN');
  IF (SELECT x FROM extensions.dblink('m1','SELECT public.materialize_successor_discards()') t(x int))<>0 THEN RAISE EXCEPTION 'Se inventó presencia pasada'; END IF;
  PERFORM extensions.dblink_exec('m1','ROLLBACK');
  -- Se sustituye únicamente la fixture antigua de SQL (su hash era sintético).
  PERFORM extensions.dblink_exec('m1',format('DELETE FROM public.game_recovery_successor_checks WHERE operation_id=%L',c.operation_id));
  canon:=base::text;
  c.state_hash:=encode(sha256(convert_to(canon,'UTF8')),'hex'); c.operation_id:=fresh_op;
  PERFORM extensions.dblink_exec('m1',format('UPDATE public.game_recovery_turn_checkpoints SET private_state=%L,state_hash=%L WHERE game_id=%L AND checkpoint_version=%s',base,c.state_hash,g,c.checkpoint_version));
  PERFORM extensions.dblink_exec('m1',format('UPDATE public.game_recovery_successors SET state_hash=%L WHERE game_id=%L AND fence=%s',c.state_hash,g,s.fence));
  witness_q:=format('SELECT public.accept_witnessed_successor_check(%L,%L,%L,%s,%s,%L,%L,%L,turn_test.users(),%L)',
    g,s.room_id,s.owner_id,s.fence,c.checkpoint_version,c.state_hash,c.actor_id,c.operation_id,canon);
  IF (SELECT x FROM extensions.dblink('m1',replace(witness_q,'turn_test.users()','(turn_test.users())[1:1]')) t(x jsonb))->>'accepted' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Aceptó roster parcial'; END IF;
  IF (SELECT x FROM extensions.dblink('m1',witness_q) t(x jsonb))->>'accepted' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Falta recibo con testigo'; END IF;
  SELECT * INTO STRICT c FROM public.game_recovery_successor_checks WHERE operation_id=fresh_op;
  PERFORM extensions.dblink_exec('m1','BEGIN');
  PERFORM extensions.dblink_exec('m1',format('UPDATE public.game_recovery_turn_checkpoints SET private_state=jsonb_set(private_state,''{gameState,pot}'',''9'') WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('m1','SELECT public.materialize_successor_discards()') t(x int))<>0 THEN RAISE EXCEPTION 'Proyectó contenido alterado'; END IF;
  PERFORM extensions.dblink_exec('m1','ROLLBACK');
  SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) INTO ledger_before FROM public.ledger l;
  SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) INTO wallets_before FROM public.wallets w;
  SELECT to_jsonb(c) INTO op_before;
  -- A cae tras confirmar el paso. Caducada su reserva, B puede guardar la fase;
  -- la materialización no usa la identidad del proceso muerto ni ejecuta la orden de nuevo.
  PERFORM extensions.dblink_exec('m1',format('UPDATE public.game_recovery_successors SET expires_at=clock_timestamp() WHERE game_id=%L',g));
  PERFORM extensions.dblink_exec('m1','SET ROLE service_role'); PERFORM extensions.dblink_exec('m2','SET ROLE service_role');
  PERFORM extensions.dblink_exec('m1','BEGIN');
  SELECT x INTO n FROM extensions.dblink('m1','SELECT public.materialize_successor_discards()') t(x int);
  IF n<>1 THEN RAISE EXCEPTION 'No completó el paso'; END IF;
  SELECT x INTO n FROM extensions.dblink('m2','SELECT public.materialize_successor_discards()') t(x int);
  IF n<>0 THEN RAISE EXCEPTION 'Segundo proceso repitió el paso'; END IF;
  PERFORM extensions.dblink_exec('m1','COMMIT');
  q:=format('SELECT public.load_successor_discard(%L,%s,%s,%L,''lector-nuevo'')',g,s.source_fence,c.checkpoint_version,owner2);
  SELECT x INTO j FROM extensions.dblink('m2',q) t(x jsonb); v:=j->'private_state';
  IF (j->>'loaded') IS DISTINCT FROM 'true' OR j->>'operation_id' IS DISTINCT FROM c.operation_id::text
     OR (j->>'checkpoint_version')::bigint IS DISTINCT FROM c.checkpoint_version+1
     OR (v#>'{gameState}') IS DISTINCT FROM ((base->'gameState')||jsonb_build_object('phase','DESCARTE','turnPlayerId',mano,
       'pot',3000000,'piquePot',0,'lastAction',actor||' pasa (check)'))
     OR v->'deck' IS DISTINCT FROM base->'deck' OR jsonb_array_length(v#>'{runtime,currentTimeline}')<>jsonb_array_length(base#>'{runtime,currentTimeline}')+2
    THEN RAISE EXCEPTION 'Estado de descarte incorrecto'; END IF;
  FOR idx IN 0..1 LOOP
    IF v#>ARRAY['players',idx::text] IS DISTINCT FROM jsonb_set(base#>ARRAY['players',idx::text],'{publicState,hasActed}','false') THEN
      RAISE EXCEPTION 'Mutó el asiento'; END IF;
  END LOOP;
  saved:=v;
  -- B cae tras el commit. C recupera el contenido ya guardado, sin repetir eventos.
  IF (SELECT x FROM extensions.dblink('m2',replace(q,owner2::text,gen_random_uuid()::text)) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Dos lectores propietarios'; END IF;
  PERFORM extensions.dblink_exec('m1','RESET ROLE');
  PERFORM extensions.dblink_exec('m1',format('UPDATE public.game_recovery_successors SET expires_at=clock_timestamp() WHERE game_id=%L',g));
  SELECT x INTO j FROM extensions.dblink('m2',replace(replace(q,owner2::text,gen_random_uuid()::text),'lector-nuevo','lector-final')) t(x jsonb);
  IF j->'private_state' IS DISTINCT FROM saved OR public.materialize_successor_discards()<>0
    OR (SELECT count(*) FROM public.game_recovery_discards WHERE game_id=g)<>1
    OR op_before IS DISTINCT FROM (SELECT to_jsonb(x) FROM public.game_recovery_successor_checks x WHERE game_id=g)
    OR ledger_before IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l)
    OR wallets_before IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w)
    THEN RAISE EXCEPTION 'El rearranque alteró el resultado'; END IF;
  PERFORM extensions.dblink_disconnect('m1'); PERFORM extensions.dblink_disconnect('m2');
END $$;
