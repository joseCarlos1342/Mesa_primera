-- Solo en el clon local del ensayo. Los dos consumidores compiten por el mismo permiso.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'room_commands' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado room_commands';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('71000000-0000-4000-8100-000000000001'),('71000000-0000-4000-8100-000000000002');
INSERT INTO public.profiles(id,username,role) VALUES
 ('71000000-0000-4000-8100-000000000001','adminqa','admin'),
 ('71000000-0000-4000-8100-000000000002','playerqa','player')
 ON CONFLICT (id) DO UPDATE SET role=excluded.role;
DO $$ BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.admin_room_commands'::regclass)
    OR has_table_privilege('authenticated','public.admin_room_commands','SELECT')
    OR has_function_privilege('anon','public.admin_issue_room_command(jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.admin_claim_room_command(uuid,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.admin_finish_room_command(uuid,text)','EXECUTE')
    OR has_function_privilege('service_role','public.cancel_active_hand_core(uuid,uuid,uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Permisos indebidos sobre las órdenes'; END IF;
END $$;
SET ROLE authenticated;
DO $$ DECLARE
 a uuid:='71000000-0000-4000-8100-000000000001';
 p uuid:='71000000-0000-4000-8100-000000000002';
 who uuid;
BEGIN
 FOREACH who IN ARRAY ARRAY[a,p] LOOP
   PERFORM set_config('request.jwt.claim.sub',who::text,true);
   PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',who,'aal',CASE WHEN who=a THEN 'aal1' ELSE 'aal2' END)::text,true);
   BEGIN
     PERFORM public.admin_issue_room_command('{"action":"list"}');
     RAISE EXCEPTION 'Se emitió permiso sin rol y segundo factor';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 END LOOP;
END $$;
RESET ROLE;
DO $$ DECLARE
 cmd jsonb:='{"action":"kick","roomId":"mesa","gameId":"mano","playerId":"p1"}';
 a uuid:='71000000-0000-4000-8100-000000000001';
 ticket uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
 BEGIN
   PERFORM public.admin_issue_room_command(cmd-'playerId');
   RAISE EXCEPTION 'Expulsión sin jugador';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 ticket := public.admin_issue_room_command(cmd);
 IF public.admin_claim_room_command(ticket,cmd||'{"playerId":"p2"}') THEN
   RAISE EXCEPTION 'Se aceptó otro destino'; END IF;
 UPDATE public.admin_room_commands SET expires_at=now()-interval '1 minute' WHERE id=ticket;
 IF public.admin_claim_room_command(ticket,cmd) THEN RAISE EXCEPTION 'Se aceptó un permiso vencido'; END IF;
 ticket := public.admin_issue_room_command('{"action":"list"}');
 IF NOT public.admin_claim_room_command(ticket,'{"action":"list"}') OR public.admin_claim_room_command(ticket,'{"action":"list"}')
 THEN RAISE EXCEPTION 'La lectura no fue de un solo uso'; END IF;
 PERFORM public.admin_issue_room_command(cmd);
END $$;
DO $$ DECLARE
 conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),current_setting('port'),current_database());
 ticket uuid;
 cmd jsonb;
 stmt text;
 x boolean;
 y boolean;
BEGIN
 SELECT id,command INTO STRICT ticket,cmd FROM public.admin_room_commands WHERE expires_at>clock_timestamp() AND command->>'action'='kick';
 stmt:=format('SELECT public.admin_claim_room_command(%L,%L)',ticket,cmd);
 PERFORM extensions.dblink_connect('a',conn);
 PERFORM extensions.dblink_connect('b',conn);
 PERFORM extensions.dblink_exec('a','SET ROLE service_role');
 PERFORM extensions.dblink_exec('b','SET ROLE service_role');
 PERFORM extensions.dblink_send_query('a',stmt);
 PERFORM extensions.dblink_send_query('b',stmt);
 SELECT ok INTO STRICT x FROM extensions.dblink_get_result('a') t(ok boolean);
 SELECT ok INTO STRICT y FROM extensions.dblink_get_result('b') t(ok boolean);
 PERFORM extensions.dblink_disconnect('a');
 PERFORM extensions.dblink_disconnect('b');
 IF x IS NULL OR y IS NULL OR x=y THEN RAISE EXCEPTION 'Se autorizó dos veces o ninguna'; END IF;
 IF NOT EXISTS(SELECT FROM public.admin_audit_log WHERE action='room_command_started'
   AND admin_id='71000000-0000-4000-8100-000000000001' AND details->>'commandId'=ticket::text)
 THEN RAISE EXCEPTION 'Falta atribución antes del efecto'; END IF;
 IF NOT public.admin_finish_room_command(ticket,'voice_pending') THEN RAISE EXCEPTION 'Falta resultado'; END IF;
 IF NOT public.admin_finish_room_command(ticket,'voice_pending') THEN RAISE EXCEPTION 'No se reconoció el resultado previo'; END IF;
 IF public.admin_finish_room_command(ticket,'applied') THEN RAISE EXCEPTION 'Resultado duplicado'; END IF;
 IF (SELECT count(*) FROM public.admin_audit_log WHERE action='player_kicked'
     AND details @> cmd AND details->>'outcome'='voice_pending')<>1
 THEN RAISE EXCEPTION 'El resultado no corresponde al permiso'; END IF;
END $$;

INSERT INTO public.server_alerts(id,severity,category,title)
  VALUES ('71000000-0000-4000-8100-000000000010','info','system','Alerta de prueba');
SET ROLE authenticated;
DO $$ DECLARE
  a uuid:='71000000-0000-4000-8100-000000000001';
  alert uuid:='71000000-0000-4000-8100-000000000010';
  first_at timestamptz;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal1')::text,true);
  BEGIN
    PERFORM public.admin_resolve_server_alert(alert);
    RAISE EXCEPTION 'Resolución sin MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  IF has_table_privilege('authenticated','public.server_alerts','UPDATE') THEN RAISE EXCEPTION 'Actualización directa'; END IF;
  BEGIN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,target_type,target_id,details)
      VALUES(a,'admin','player_kicked','room','mesa','{}');
    RAISE EXCEPTION 'Se admitió confirmación fuera del motor';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,target_type,target_id,details)
      VALUES(a,'admin','sanction_created','user',a::text,'{}');
    RAISE EXCEPTION 'Se admitió una sanción sin registrar';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  first_at := public.admin_resolve_server_alert(alert);
  IF first_at IS NULL OR public.admin_resolve_server_alert(alert) IS DISTINCT FROM first_at THEN
    RAISE EXCEPTION 'No se reconcilió la alerta'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.admin_audit_log WHERE action='alert_resolved' AND target_id='71000000-0000-4000-8100-000000000010')<>1
    THEN RAISE EXCEPTION 'Auditoría de alerta ausente o duplicada'; END IF;
END $$;

-- Interrumpir la auditoría debe revertir también la sanción.
-- La cancelación ya está confirmada, aunque la orden completa siga sin confirmar.
DO $$ DECLARE
  a uuid:='71000000-0000-4000-8100-000000000001';
  cmd jsonb;
  ticket uuid;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  FOR cmd IN SELECT value FROM jsonb_array_elements('[
    {"action":"close","roomId":"mesa","gameId":"mano"},
    {"action":"kick","roomId":"mesa","gameId":"mano","playerId":"p1"},
    {"action":"pause","roomId":"mesa","gameId":"mano"}
  ]') LOOP
    ticket := public.admin_issue_room_command(cmd);
    IF NOT public.admin_claim_room_command(ticket,cmd) THEN RAISE EXCEPTION 'Falta autorización'; END IF;
    IF cmd->>'action'='pause' THEN
      IF public.admin_finish_room_command(ticket,'hand_cancelled')
        OR NOT public.admin_finish_room_command(ticket,'rejected')
      THEN RAISE EXCEPTION 'Se aceptó una cancelación ajena a la orden'; END IF;
      CONTINUE;
    END IF;
    IF NOT public.admin_finish_room_command(ticket,'unconfirmed')
      OR NOT public.admin_finish_room_command(ticket,'unconfirmed')
      OR public.admin_claim_room_command(ticket,cmd)
    THEN RAISE EXCEPTION 'La falta de acuse permitió repetir la orden'; END IF;
    IF NOT public.admin_finish_room_command(ticket,'hand_cancelled') THEN RAISE EXCEPTION 'Falta cancelación confirmada'; END IF;
    IF NOT public.admin_finish_room_command(ticket,'hand_cancelled')
      OR public.admin_finish_room_command(ticket,'rejected')
    THEN RAISE EXCEPTION 'Se perdió el resultado original'; END IF;
    IF (SELECT count(*) FROM public.admin_audit_log WHERE action='room_command_unconfirmed'
        AND details @> cmd AND details->>'commandId'=ticket::text AND details->>'outcome'='hand_cancelled')<>1
    THEN RAISE EXCEPTION 'Falta el registro de la cancelación parcial'; END IF;
  END LOOP;
END $$;

-- Consumir el permiso no libera el presupuesto de emisión.
DO $$ DECLARE
  a uuid:='71000000-0000-4000-8100-000000000001';
  cmd jsonb:='{"action":"list"}';
  ticket uuid;
BEGIN
  IF has_table_privilege('authenticated','public.admin_room_command_limits','UPDATE')
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.admin_room_command_limits'::regclass)
  THEN RAISE EXCEPTION 'Presupuesto editable'; END IF;
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  UPDATE public.admin_room_command_limits SET window_start=clock_timestamp(),issued=59 WHERE admin_id=a;
  ticket := public.admin_issue_room_command(cmd);
  IF NOT public.admin_claim_room_command(ticket,cmd) THEN RAISE EXCEPTION 'Orden 60 rechazada'; END IF;
  BEGIN
    PERFORM public.admin_issue_room_command(cmd);
    RAISE EXCEPTION 'Orden 61 admitida' USING ERRCODE='P7112';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Límite de órdenes alcanzado' THEN RAISE; END IF;
  END;
  UPDATE public.admin_room_command_limits SET window_start=clock_timestamp()-interval '61 seconds' WHERE admin_id=a;
  ticket := public.admin_issue_room_command(cmd);
  IF NOT public.admin_claim_room_command(ticket,cmd) THEN RAISE EXCEPTION 'Ventana sin renovar'; END IF;
END $$;

CREATE FUNCTION pg_temp.refuse_sanction_log() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action='sanction_created' THEN RAISE EXCEPTION 'auditoría interrumpida' USING ERRCODE='P7111'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER test_sanction_failure BEFORE INSERT ON public.admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_sanction_log();
DO $$ BEGIN
 BEGIN
  INSERT INTO public.user_sanctions(user_id,applied_by,sanction_type,reason)
    VALUES('71000000-0000-4000-8100-000000000002','71000000-0000-4000-8100-000000000001','game_suspension','prueba de reversión');
  RAISE EXCEPTION 'Se confirmó una sanción sin auditoría';
 EXCEPTION WHEN SQLSTATE 'P7111' THEN NULL; END;
 IF EXISTS(SELECT FROM public.user_sanctions WHERE reason='prueba de reversión') THEN
   RAISE EXCEPTION 'Quedó una sanción sin auditoría';
 END IF;
END $$;
DROP TRIGGER test_sanction_failure ON public.admin_audit_log;
SET ROLE authenticated;
DO $$ DECLARE
 a uuid:='71000000-0000-4000-8100-000000000001';
 p uuid:='71000000-0000-4000-8100-000000000002';
 sanction uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
 INSERT INTO public.user_sanctions(user_id,applied_by,sanction_type,reason)
   VALUES(p,a,'game_suspension','prueba local') RETURNING id INTO sanction;
 UPDATE public.user_sanctions SET revoked_at=now(),revoked_by=a WHERE id=sanction;
 UPDATE public.user_sanctions SET revoked_at=now()+interval '1 second',revoked_by=a WHERE id=sanction;
 IF FOUND THEN RAISE EXCEPTION 'Se sobrescribió una revocación'; END IF;
 IF (SELECT count(DISTINCT action) FROM public.admin_audit_log WHERE details->>'sanction_id'=sanction::text
     AND admin_id=a AND action IN ('sanction_created','sanction_revoked'))<>2 THEN
   RAISE EXCEPTION 'Falta auditoría de creación o revocación';
 END IF;
END $$;
RESET ROLE;
