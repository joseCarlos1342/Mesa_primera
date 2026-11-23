-- Después de los tests de turno, lease y elección sobre la misma base privada.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'nextturn_test' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.accept_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'No existe confirmación de paso con permiso'; END IF;
END $$;
CREATE TEMP VIEW unchanged_after_check AS SELECT
  (SELECT jsonb_agg(to_jsonb(t) ORDER BY checkpoint_version) FROM public.game_recovery_turn_checkpoints t) turns,
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) ledger,
  (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) wallets;
DO $$ DECLARE
  g uuid:='00000000-0000-0000-0000-000000000019'; s public.game_recovery_successors%ROWTYPE;
  actor uuid; op uuid:=gen_random_uuid(); denied constant jsonb:='{"accepted":false}'; q text; j jsonb; receipt jsonb;
  unchanged jsonb; v jsonb; index_actor int; bad text; a int; b int;
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  sig text:='public.accept_successor_check(uuid,text,uuid,bigint,bigint,text,uuid,uuid)';
BEGIN
  IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('authenticated',sig,'EXECUTE')
    OR has_table_privilege('service_role','public.game_recovery_successor_checks','INSERT,UPDATE,DELETE,SELECT')
    OR has_function_privilege('service_role','public.claim_unconsumed_recovery_snapshot(uuid,bigint,bigint,uuid,text)','EXECUTE')
    THEN RAISE EXCEPTION 'Privilegios excesivos'; END IF;
  SELECT * INTO STRICT s FROM public.game_recovery_successors WHERE game_id=g ORDER BY fence DESC LIMIT 1;
  SELECT private_state INTO STRICT v FROM public.game_recovery_turn_checkpoints WHERE game_id=g AND checkpoint_version=s.checkpoint_version;
  SELECT (pos-1)::int,(p#>>'{serverState,supabaseUserId}')::uuid INTO STRICT index_actor,actor
    FROM jsonb_array_elements(v->'players') WITH ORDINALITY AS t(p,pos) WHERE p->>'sessionId'=v#>>'{gameState,turnPlayerId}';
  -- Completar los campos omitidos de la fixture SQL minimalista antes de la carrera.
  PERFORM extensions.dblink_connect('check_a',conn); PERFORM extensions.dblink_connect('check_b',conn);
  v:=jsonb_set(v,'{gameState,currentMaxBet}','0');
  v:=jsonb_set(v,ARRAY['players',index_actor::text,'publicState'],
    v#>ARRAY['players',index_actor::text,'publicState'] || '{"hasActed":false,"isWaiting":false,"isFolded":false,"passedWithJuego":false,"isAllIn":false,"roundBet":0}'::jsonb);
  v:=jsonb_set(v,ARRAY['players',index_actor::text,'serverState','declinedGuerraJuegoBet'],'false');
  PERFORM extensions.dblink_exec('check_a',format('UPDATE public.game_recovery_turn_checkpoints SET private_state=%L WHERE game_id=%L AND checkpoint_version=%s',v,g,s.checkpoint_version));
  -- Tiempo nuevo en el clon: el ensayo anterior acortó el deadline a 4 s.
  PERFORM extensions.dblink_exec('check_a',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=clock_timestamp()+interval ''2 minutes'' WHERE game_id=%L',g));
  PERFORM extensions.dblink_exec('check_a',format('UPDATE public.game_recovery_successors SET expires_at=clock_timestamp()+interval ''30 seconds'' WHERE game_id=%L AND fence=%s',g,s.fence));
  q:=format('SELECT public.accept_successor_check(%L,%L,%L,%s,%s,%L,%L,%L)',g,s.room_id,s.owner_id,s.fence,s.checkpoint_version,s.state_hash,actor,op);
  FOREACH bad IN ARRAY ARRAY[replace(q,s.owner_id::text,gen_random_uuid()::text),replace(q,actor::text,gen_random_uuid()::text),
    replace(q,quote_literal(s.room_id),'''anterior'''),replace(q,s.state_hash,repeat('0',64))] LOOP
    IF (SELECT x FROM extensions.dblink('check_b',bad) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Aceptó comando ajeno'; END IF;
  END LOOP;
  PERFORM extensions.dblink_exec('check_a','BEGIN');
  PERFORM extensions.dblink_exec('check_a',format('UPDATE public.game_recovery_turn_checkpoints SET private_state=jsonb_set(private_state,''{gameState,currentMaxBet}'',''50000'') WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('check_a',q) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Permitió pasar con una apuesta abierta'; END IF;
  PERFORM extensions.dblink_exec('check_a','ROLLBACK');
  PERFORM extensions.dblink_exec('check_a','BEGIN');
  PERFORM extensions.dblink_exec('check_a',format('UPDATE public.game_recovery_successors SET expires_at=now() WHERE game_id=%L AND fence=%s',g,s.fence));
  IF (SELECT x FROM extensions.dblink('check_a',q) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Revivió un permiso vencido'; END IF;
  PERFORM extensions.dblink_exec('check_a','ROLLBACK');
  SELECT to_jsonb(x) INTO unchanged FROM unchanged_after_check x;
  PERFORM extensions.dblink_exec('check_a','SET ROLE service_role'); PERFORM extensions.dblink_exec('check_b','SET ROLE service_role');
  SELECT pid INTO a FROM extensions.dblink('check_a','SELECT pg_backend_pid()') x(pid int);
  SELECT pid INTO b FROM extensions.dblink('check_b','SELECT pg_backend_pid()') x(pid int);
  PERFORM extensions.dblink_exec('check_a','BEGIN');
  SELECT x INTO receipt FROM extensions.dblink('check_a',q) t(x jsonb);
  IF receipt IS DISTINCT FROM jsonb_build_object('accepted',true,'operation_id',op,'checkpoint_version',s.checkpoint_version) THEN RAISE EXCEPTION 'Falta recibo'; END IF;
  PERFORM extensions.dblink_send_query('check_b',replace(q,op::text,gen_random_uuid()::text));
  PERFORM turn_test.wait_for_lock(a,b); PERFORM extensions.dblink_exec('check_a','COMMIT');
  SELECT x INTO j FROM extensions.dblink_get_result('check_b') t(x jsonb);
  IF j<>denied OR (SELECT x FROM extensions.dblink('check_a',q) t(x jsonb))<>receipt
    OR (SELECT count(*) FROM public.game_recovery_successor_checks WHERE game_id=g)<>1 THEN RAISE EXCEPTION 'Doble paso'; END IF;
  IF public.claim_recovery_successor(g,s.source_fence,s.checkpoint_version,s.owner_id,s.room_id)<>'{"claimed":false}'
    OR (SELECT to_jsonb(x) FROM unchanged_after_check x) IS DISTINCT FROM unchanged THEN RAISE EXCEPTION 'Se reutilizó turno o cambió dinero/estado'; END IF;
  PERFORM extensions.dblink_disconnect('check_a'); PERFORM extensions.dblink_disconnect('check_b');
END $$;
