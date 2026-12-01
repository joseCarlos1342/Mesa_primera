-- Ejecutar después de 20261123010000 en el clon desechable nextturn_test.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'nextturn_test' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.apply_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[])') IS NULL THEN
    RAISE EXCEPTION 'Falta la confirmación durable del primer descarte'; END IF;
END $$;
DO $$ DECLARE
  d public.game_recovery_discards%ROWTYPE; s public.game_recovery_successors%ROWTYPE;
  actor uuid; other_id uuid; original jsonb; p jsonb; expected_hand text; hand text[]; cards text[]; op uuid:=gen_random_uuid();
  roster uuid[]; conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  q text; cmd text; bad text; load_q text; result jsonb; next_state jsonb;
  pid_a int; pid_b int; pos int; ledger_before jsonb; wallets_before jsonb;
BEGIN
  SELECT * INTO STRICT d FROM public.game_recovery_discards WHERE private_state IS NOT NULL;
  SELECT * INTO STRICT s FROM public.game_recovery_successors WHERE game_id=d.game_id ORDER BY fence DESC LIMIT 1;
  original:=d.private_state;
  SELECT array_agg(x::uuid) INTO roster FROM jsonb_array_elements_text(original->'rosterUserIds') x;
  SELECT x,(n-1)::int INTO STRICT p,pos FROM jsonb_array_elements(original->'players') WITH ORDINALITY t(x,n)
    WHERE x->>'sessionId'=original#>>'{gameState,turnPlayerId}';
  actor:=(p#>>'{serverState,supabaseUserId}')::uuid;
  SELECT x INTO other_id FROM unnest(roster) x WHERE x<>actor LIMIT 1;
  hand:=string_to_array(p#>>'{serverState,cards}',','); cards:=hand[1:2]; expected_hand:=array_to_string(hand[3:4],',');
  SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) INTO ledger_before FROM public.ledger l;
  SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) INTO wallets_before FROM public.wallets w;
  PERFORM extensions.dblink_connect('discard_a',conn); PERFORM extensions.dblink_connect('discard_b',conn);
  PERFORM extensions.dblink_exec('discard_a',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=now()+interval ''2 minutes'' WHERE game_id=%L',d.game_id));
  PERFORM extensions.dblink_exec('discard_a',format('UPDATE public.game_recovery_successors SET expires_at=now()+interval ''30 seconds'' WHERE game_id=%L AND fence=%s',d.game_id,s.fence));
  PERFORM extensions.dblink_exec('discard_a','SET ROLE service_role'); PERFORM extensions.dblink_exec('discard_b','SET ROLE service_role');
  q:=format('SELECT public.apply_recovered_discard(%L,%L,%s,%s,%L,%L,%L,%L::text[],%L::uuid[])',
    d.game_id,s.room_id,s.source_fence,d.base_version,s.owner_id,actor,op,cards,roster);
  load_q:=format('SELECT public.load_successor_discard(%L,%s,%s,%L,%L)',d.game_id,s.source_fence,d.base_version,s.owner_id,s.room_id);
  -- Una reserva no legitima una acción si la sala de origen ya no coincide.
  PERFORM extensions.dblink_exec('discard_a','BEGIN');
  PERFORM extensions.dblink_exec('discard_a','RESET ROLE');
  PERFORM extensions.dblink_exec('discard_a',format('UPDATE public.game_recovery_incidents SET recovered_room_id=%L WHERE game_id=%L','otra-origen',d.game_id));
  PERFORM extensions.dblink_exec('discard_a','SET ROLE service_role');
  IF (SELECT j FROM extensions.dblink('discard_a',q) t(j jsonb)) IS DISTINCT FROM '{"accepted":false}' THEN
    RAISE EXCEPTION 'Aceptó un permiso cuyo linaje dejó de ser vigente'; END IF;
  PERFORM extensions.dblink_exec('discard_a','ROLLBACK');
  -- Simular pérdida del escritor antes del commit: la versión 10 sigue íntegra.
  PERFORM extensions.dblink_exec('discard_a','BEGIN');
  IF (SELECT j FROM extensions.dblink('discard_a',q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op) THEN
    RAISE EXCEPTION 'No preparó el descarte'; END IF;
  PERFORM extensions.dblink_exec('discard_a','ROLLBACK');
  IF (SELECT j->'private_state' FROM extensions.dblink('discard_a',load_q) t(j jsonb)) IS DISTINCT FROM original
    OR EXISTS(SELECT FROM public.game_recovery_discard_actions WHERE game_id=d.game_id) THEN RAISE EXCEPTION 'Descarte no confirmado sobrevivió al rollback'; END IF;
  FOREACH bad IN ARRAY ARRAY[replace(q,quote_literal(actor),quote_literal(other_id)),replace(q,s.owner_id::text,gen_random_uuid()::text),
    replace(q,cards::text,ARRAY[cards[1],cards[1]]::text),replace(q,cards::text,'{99-X}'),replace(q,roster::text,ARRAY[actor]::text)] LOOP
    IF (SELECT j FROM extensions.dblink('discard_b',bad) t(j jsonb)) IS DISTINCT FROM '{"accepted":false}'::jsonb THEN RAISE EXCEPTION 'Aceptó descarte no válido'; END IF;
  END LOOP;
  SELECT id INTO pid_a FROM extensions.dblink('discard_a','SELECT pg_backend_pid()') t(id int);
  SELECT id INTO pid_b FROM extensions.dblink('discard_b','SELECT pg_backend_pid()') t(id int);
  PERFORM extensions.dblink_exec('discard_a','BEGIN');
  SELECT j INTO result FROM extensions.dblink('discard_a',q) t(j jsonb);
  IF result IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op) THEN RAISE EXCEPTION 'No confirmó descarte'; END IF;
  PERFORM extensions.dblink_send_query('discard_b',replace(q,op::text,gen_random_uuid()::text));
  PERFORM turn_test.wait_for_lock(pid_a,pid_b); PERFORM extensions.dblink_exec('discard_a','COMMIT');
  SELECT j INTO result FROM extensions.dblink_get_result('discard_b') t(j jsonb);
  IF result IS DISTINCT FROM '{"accepted":false}' THEN RAISE EXCEPTION 'Doble descarte'; END IF;
  IF (SELECT j FROM extensions.dblink('discard_a',q) t(j jsonb)) IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op)
     OR (SELECT j FROM extensions.dblink('discard_a',replace(q,roster::text,ARRAY[actor]::text)) t(j jsonb))
        IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op)
     OR (SELECT j FROM extensions.dblink('discard_a',replace(q,cards::text,ARRAY[cards[2],cards[1]]::text)) t(j jsonb)) IS DISTINCT FROM '{"accepted":false}'
     THEN RAISE EXCEPTION 'Reintento no idempotente'; END IF;
  SELECT j INTO result FROM extensions.dblink('discard_a',load_q) t(j jsonb); next_state:=result->'private_state';
  IF result->>'discard_operation_id' IS DISTINCT FROM op::text OR (result->>'checkpoint_version')::bigint<>d.checkpoint_version+1
    OR next_state->'deck' IS DISTINCT FROM ((original->'deck')||to_jsonb(cards))
    OR next_state#>>ARRAY['players',pos::text,'serverState','cards'] IS DISTINCT FROM expected_hand
    OR next_state#>ARRAY['players',pos::text,'serverState','pendingDiscardCards'] IS DISTINCT FROM to_jsonb(cards)
    OR next_state#>>'{gameState,turnPlayerId}' IS NOT DISTINCT FROM original#>>'{gameState,turnPlayerId}'
    OR next_state#>'{gameState,pot}' IS DISTINCT FROM original#>'{gameState,pot}'
    OR (SELECT count(*) FROM public.game_recovery_discard_actions WHERE game_id=d.game_id)<>1
    OR (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) IS DISTINCT FROM ledger_before
    OR (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) IS DISTINCT FROM wallets_before THEN RAISE EXCEPTION 'Estado posterior incorrecto'; END IF;
  FOREACH cmd IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(cmd,'public.game_recovery_discard_actions','SELECT,INSERT,UPDATE,DELETE')
      OR has_function_privilege(cmd,'public.apply_recovered_discard(uuid,text,bigint,bigint,uuid,uuid,uuid,text[],uuid[])','EXECUTE') IS DISTINCT FROM (cmd='service_role')
      OR has_function_privilege(cmd,'public.load_successor_discard_origin(uuid,bigint,bigint,uuid,text)','EXECUTE')
      THEN RAISE EXCEPTION 'Permisos excesivos'; END IF;
  END LOOP;
  PERFORM extensions.dblink_disconnect('discard_a'); PERFORM extensions.dblink_disconnect('discard_b');
END $$;
