-- Sobre el clon sin TCP nextturn_test con el fixture de turnos. El fixture
-- habitual llega al turno 10; también funciona con una captura real del 9.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'nextturn_test' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo clon aislado'; END IF;
  IF to_regprocedure('public.claim_recovery_successor(uuid,bigint,bigint,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'No existe elección exclusiva del sucesor'; END IF;
END $$;
CREATE TEMP VIEW handoff_money AS SELECT
  (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) ledger,
  (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) wallets;
CREATE TEMP TABLE handoff_before AS TABLE handoff_money;
DO $$ DECLARE
  g uuid:='00000000-0000-0000-0000-000000000019'; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  head public.game_recovery_turn_checkpoints%ROWTYPE;
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  qa text; qb text; old_receipt jsonb; j jsonb; pid_a int; pid_b int;
  denied constant jsonb:='{"claimed":false}'; sig text:='public.claim_recovery_successor(uuid,bigint,bigint,uuid,text)';
BEGIN
  SELECT * INTO STRICT head FROM public.game_recovery_turn_checkpoints WHERE game_id=g ORDER BY checkpoint_version DESC LIMIT 1;
  IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('authenticated',sig,'EXECUTE')
    OR NOT has_function_privilege('service_role',sig,'EXECUTE') OR has_table_privilege('service_role','public.game_recovery_successors','SELECT')
    OR has_table_privilege('authenticated','public.game_recovery_successors','SELECT') THEN RAISE EXCEPTION 'ACL de sucesión'; END IF;
  qa:=format('SELECT public.claim_recovery_successor(%L,2,%s,%L,''new-a'')',g,head.checkpoint_version,a);
  qb:=format('SELECT public.claim_recovery_successor(%L,2,%s,%L,''new-b'')',g,head.checkpoint_version,b);
  PERFORM extensions.dblink_connect('sa',conn); PERFORM extensions.dblink_connect('sb',conn);
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=clock_timestamp()+interval ''3 minutes'',
    recovered_room_lease_expires_at=clock_timestamp()+interval ''1 minute'',recovery_claim_expires_at=clock_timestamp()+interval ''1 minute'' WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Suplantó sala viva'; END IF;
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=now() WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Uno de los permisos sigue vigente'; END IF;
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_incidents SET recovered_room_lease_expires_at=now(),recovery_claim_expires_at=now() WHERE game_id=%L',g));
  PERFORM * FROM extensions.dblink('sa',format('SELECT public.reserve_expired_resumed_reviews(%L)',b)) t(n int);
  -- Modificaciones de fixture reversibles, no de las tablas del entorno real.
  PERFORM extensions.dblink_exec('sa','BEGIN');
  PERFORM extensions.dblink_exec('sa',format('DELETE FROM public.game_recovery_expiry_reviews WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Sin revisión registrada'; END IF;
  PERFORM extensions.dblink_exec('sa','ROLLBACK');
  PERFORM extensions.dblink_exec('sa','BEGIN');
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_turn_checkpoints SET private_state=jsonb_set(private_state,''{runtime,pendingPiqueSettlement}'',''{}'') WHERE game_id=%L AND checkpoint_version=%s',g,head.checkpoint_version));
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Liquidación incierta'; END IF;
  PERFORM extensions.dblink_exec('sa','ROLLBACK');
  PERFORM extensions.dblink_exec('sa','BEGIN');
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=clock_timestamp() WHERE game_id=%L',g));
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb))<>denied THEN RAISE EXCEPTION 'Reabrió plazo vencido'; END IF;
  PERFORM extensions.dblink_exec('sa','ROLLBACK');
  IF (SELECT x FROM extensions.dblink('sa',format('SELECT public.claim_recovery_successor(%L,2,%s,%L,''new-a'')',g,head.checkpoint_version-1,a)) t(x jsonb))<>denied OR
     (SELECT x FROM extensions.dblink('sa',format('SELECT public.claim_recovery_successor(%L,2,%s,%L,''new-a'')',g,head.checkpoint_version,head.owner_id)) t(x jsonb))<>denied OR
     (SELECT x FROM extensions.dblink('sa',format('SELECT public.claim_recovery_successor(%L,2,%s,%L,%L)',g,head.checkpoint_version,a,head.room_id)) t(x jsonb))<>denied
    THEN RAISE EXCEPTION 'Aceptó versión o identidad anteriores'; END IF;
  PERFORM extensions.dblink_exec('sa','SET ROLE service_role'); PERFORM extensions.dblink_exec('sb','SET ROLE service_role');
  SELECT id INTO pid_a FROM extensions.dblink('sa','SELECT pg_backend_pid()') t(id int);
  SELECT id INTO pid_b FROM extensions.dblink('sb','SELECT pg_backend_pid()') t(id int);
  PERFORM extensions.dblink_exec('sa','BEGIN');
  SELECT x INTO STRICT old_receipt FROM extensions.dblink('sa',qa) t(x jsonb);
  IF old_receipt IS DISTINCT FROM jsonb_build_object('claimed',true,'game_id',g,'owner_id',a,'room_id','new-a','fence',3,
     'checkpoint_version',head.checkpoint_version,'state_hash',head.state_hash,'private_state',head.private_state)
    THEN RAISE EXCEPTION 'El ganador no recuperó exactamente el último turno'; END IF;
  PERFORM extensions.dblink_send_query('sb',qb);
  PERFORM turn_test.wait_for_lock(pid_a,pid_b);
  PERFORM extensions.dblink_exec('sa','COMMIT');
  SELECT x INTO STRICT j FROM extensions.dblink_get_result('sb') t(x jsonb);
  IF j<>denied THEN RAISE EXCEPTION 'El competidor obtuvo un recibo'; END IF;
  PERFORM * FROM extensions.dblink_get_result('sb') t(x jsonb);
  IF (SELECT x FROM extensions.dblink('sa',qa) t(x jsonb)) IS DISTINCT FROM old_receipt OR
    (SELECT count(*) FROM public.game_recovery_successors WHERE game_id=g)<>1 THEN RAISE EXCEPTION 'Respuesta perdida duplicó la reserva'; END IF;
  -- A pide releer su recibo antes del vencimiento, pero queda bloqueado
  -- hasta después. now() al inicio de la transacción daría un falso positivo.
  PERFORM extensions.dblink_exec('sa','RESET ROLE');
  PERFORM extensions.dblink_exec('sa','BEGIN');
  PERFORM extensions.dblink_exec('sa',format('UPDATE public.game_recovery_successors SET expires_at=clock_timestamp()+interval ''1 second'' WHERE game_id=%L',g));
  PERFORM extensions.dblink_send_query('sb',qa);
  PERFORM turn_test.wait_for_lock(pid_a,pid_b);
  PERFORM * FROM extensions.dblink('sa',format('SELECT pg_sleep_until(expires_at) FROM public.game_recovery_successors WHERE game_id=%L',g)) t(s text);
  PERFORM extensions.dblink_exec('sa','COMMIT');
  SELECT x INTO STRICT j FROM extensions.dblink_get_result('sb') t(x jsonb);
  IF j<>denied THEN RAISE EXCEPTION 'Revivió la reserva vencida durante la espera'; END IF;
  j:=public.claim_recovery_successor(g,2,head.checkpoint_version,b,'new-b');
  IF j->>'fence' IS DISTINCT FROM '4' OR j->'private_state' IS DISTINCT FROM head.private_state THEN RAISE EXCEPTION 'No cambió la generación'; END IF;
  IF public.claim_recovery_successor(g,2,head.checkpoint_version,a,'new-a')<>denied THEN RAISE EXCEPTION 'Dos dueños'; END IF;
  BEGIN
    PERFORM public.process_ledger_entry(head.roster_user_ids[1],10000,'bet','debit',g,NULL,'sin autorización de pago','sucesor-bet');
    RAISE EXCEPTION 'La reserva permitió pagar'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  IF EXISTS(TABLE handoff_money EXCEPT TABLE handoff_before) OR EXISTS(SELECT FROM public.load_pending_game_recovery_checkpoints_v2() WHERE game_id=g)
    THEN RAISE EXCEPTION 'Cambió dinero o se publicó partida'; END IF;
  PERFORM extensions.dblink_disconnect('sa'); PERFORM extensions.dblink_disconnect('sb');
END $$;
