-- PG efímero sin TCP. Reutiliza la fixture de turnos y sus funciones dblink.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'nextturn_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado del test de turnos'; END IF;
  IF to_regprocedure('public.renew_resumed_game_lease(uuid,text,uuid,bigint)') IS NULL THEN
    RAISE EXCEPTION 'La sala reanudada carece de heartbeat propio'; END IF;
END $$;
CREATE TEMP VIEW expiry_finances AS
  SELECT (SELECT jsonb_agg(to_jsonb(l) ORDER BY sequence) FROM public.ledger l) AS ledger,
         (SELECT jsonb_agg(to_jsonb(w) ORDER BY user_id) FROM public.wallets w) AS wallets,
         (SELECT jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)) FROM public.pique_banda_debts d) AS debts;
CREATE TEMP TABLE expiry_before AS TABLE expiry_finances;
DO $$ DECLARE
  g uuid := '00000000-0000-0000-0000-000000000019';
  o uuid := '00000000-0000-0000-0000-000000000003';
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  q text; conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
  n int; old_state jsonb; sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY['public.renew_resumed_game_lease(uuid,text,uuid,bigint)','public.reserve_expired_resumed_reviews(uuid)'] LOOP
    IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('authenticated',sig,'EXECUTE')
      OR NOT has_function_privilege('service_role',sig,'EXECUTE') THEN RAISE EXCEPTION 'ACL %',sig; END IF;
  END LOOP;
  IF has_table_privilege('authenticated','public.game_recovery_expiry_reviews','SELECT')
     OR has_table_privilege('service_role','public.game_recovery_expiry_reviews','INSERT') THEN RAISE EXCEPTION 'ACL recibos'; END IF;
  PERFORM extensions.dblink_connect('first',conn); PERFORM extensions.dblink_connect('second',conn);
  PERFORM extensions.dblink_exec('first',format('UPDATE public.game_recovery_incidents SET recovered_room_lease_expires_at=now()+interval ''5 seconds'',recovery_claim_expires_at=now()+interval ''5 seconds'',recovery_deadline_at=now()+interval ''3 minutes'' WHERE game_id=%L',g));
  IF public.renew_resumed_game_lease(g,'recovered',a,2) <> '{"renewed":false}' OR
     public.renew_resumed_game_lease(g,'wrong',o,2) <> '{"renewed":false}' OR
     public.renew_resumed_game_lease(g,'recovered',o,1) <> '{"renewed":false}' THEN RAISE EXCEPTION 'Renovó identidad ajena'; END IF;
  q:=format('SELECT public.renew_resumed_game_lease(%L,''recovered'',%L,2)',g,o);
  IF (SELECT j FROM extensions.dblink('first',q) t(j jsonb)) <> '{"renewed":true}' THEN RAISE EXCEPTION 'No renovó dueño'; END IF;
  IF NOT EXISTS(SELECT FROM public.game_recovery_incidents WHERE game_id=g
       AND recovered_room_lease_expires_at > clock_timestamp()+interval '10 seconds'
       AND recovery_claim_expires_at=recovered_room_lease_expires_at AND recovery_claim_expires_at<=recovery_deadline_at)
     THEN RAISE EXCEPTION 'Heartbeat no extendió ambos permisos dentro del plazo'; END IF;
  IF public.reserve_expired_resumed_reviews(a) <> 0 THEN RAISE EXCEPTION 'Descubrió sala con permiso vigente'; END IF;
  PERFORM extensions.dblink_exec('first',format('UPDATE public.game_recovery_incidents SET recovery_deadline_at=now()+interval ''4 seconds'' WHERE game_id=%L',g));
  IF (SELECT j FROM extensions.dblink('first',q) t(j jsonb)) <> '{"renewed":false}' THEN RAISE EXCEPTION 'Confirmó un permiso más corto que el ciclo del heartbeat'; END IF;
  PERFORM extensions.dblink_exec('first',format('UPDATE public.game_recovery_incidents SET recovered_room_lease_expires_at=now(),recovery_claim_expires_at=now() WHERE game_id=%L',g));
  IF (SELECT j FROM extensions.dblink('first',q) t(j jsonb)) <> '{"renewed":false}' THEN RAISE EXCEPTION 'Revivió lease vencido'; END IF;
  SELECT to_jsonb(i) INTO STRICT old_state FROM public.game_recovery_incidents i WHERE game_id=g;
  PERFORM extensions.dblink_exec('first','SET ROLE service_role');
  PERFORM extensions.dblink_exec('second','SET ROLE service_role');
  PERFORM extensions.dblink_exec('second','SET statement_timeout=''4s''');
  PERFORM extensions.dblink_exec('first','BEGIN');
  SELECT result INTO n FROM extensions.dblink('first',format('SELECT public.reserve_expired_resumed_reviews(%L)',a)) t(result int);
  IF n <> 1 THEN RAISE EXCEPTION 'Falta la reserva'; END IF;
  PERFORM extensions.dblink_send_query('second',format('SELECT public.reserve_expired_resumed_reviews(%L)',b));
  SELECT result INTO n FROM extensions.dblink_get_result('second') t(result int);
  PERFORM extensions.dblink_exec('first','COMMIT');
  IF n <> 0 OR public.reserve_expired_resumed_reviews(a) <> 0 THEN RAISE EXCEPTION 'Reserva duplicada'; END IF;
  IF NOT EXISTS(SELECT FROM public.game_recovery_expiry_reviews WHERE game_id=g AND fence=2 AND reviewer_id=a
       AND checkpoint_version=(SELECT max(checkpoint_version) FROM public.game_recovery_turn_checkpoints WHERE game_id=g))
     OR (SELECT count(*) FROM public.server_alerts WHERE category='expired_recovery_lease' AND game_id=g) <> 1
     OR old_state IS DISTINCT FROM (SELECT to_jsonb(i) FROM public.game_recovery_incidents i WHERE game_id=g)
     OR EXISTS (SELECT FROM public.load_pending_game_recovery_checkpoints_v2() WHERE game_id=g)
     OR EXISTS(TABLE expiry_finances EXCEPT TABLE expiry_before) THEN RAISE EXCEPTION 'Evidencia o dinero alterados'; END IF;
  PERFORM extensions.dblink_disconnect('first'); PERFORM extensions.dblink_disconnect('second');
END $$;
