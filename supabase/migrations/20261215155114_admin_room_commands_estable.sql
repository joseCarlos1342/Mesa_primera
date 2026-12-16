-- Órdenes del panel. No contiene estado de juego, cartas ni credenciales de sesión.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El esquema no corresponde a esta edición del panel';
  END IF;
END $$;

CREATE TABLE public.admin_room_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL,
  command jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 seconds',
  claimed_at timestamptz,
  reported_uncertain boolean NOT NULL DEFAULT false
);
CREATE INDEX admin_room_commands_expiry ON public.admin_room_commands(expires_at);
ALTER TABLE public.admin_room_commands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_room_commands FROM PUBLIC, anon, authenticated, service_role;

-- Las pruebas de ejecución se escriben únicamente desde las RPC.
CREATE POLICY audit_confirmed_operations ON public.admin_audit_log AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (action NOT IN ('room_command_started','room_command_unconfirmed','room_command_rejected',
    'player_kicked','game_status_changed','alert_resolved','transaction_approved','transaction_rejected'));

CREATE FUNCTION public.admin_issue_room_command(p_command jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_action text := p_command->>'action';
  v_room text := p_command->>'roomId';
  v_game text := p_command->>'gameId';
  v_player text := p_command->>'playerId';
  v_key text := '^[a-zA-Z0-9_-]{1,128}$';
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_command IS DISTINCT FROM '{"action":"list"}'::jsonb AND (
      v_action IN ('pause','resume','kick','close') AND v_room ~ v_key AND v_game ~ v_key
      AND (v_action <> 'kick' OR v_player ~ v_key)
      AND p_command = jsonb_build_object('action',v_action,'roomId',v_room,'gameId',v_game)
        || CASE WHEN v_action='kick' THEN jsonb_build_object('playerId',v_player) ELSE '{}'::jsonb END
    ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Orden no válida' USING ERRCODE='22023';
  END IF;
  -- La auditoría sobrevive a la limpieza de los permisos.
  -- Un resultado perdido queda pendiente de conciliación, nunca como éxito.
  WITH expired AS (
    DELETE FROM public.admin_room_commands WHERE expires_at < clock_timestamp()-interval '1 day'
    RETURNING id,admin_id,command,claimed_at,reported_uncertain
  )
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    SELECT admin_id,'admin','room_command_unconfirmed','tables','room',command->>'roomId',
      command||jsonb_build_object('commandId',id,'outcome','unconfirmed')
      FROM expired WHERE claimed_at IS NOT NULL AND NOT reported_uncertain;
  INSERT INTO public.admin_room_commands(admin_id,command) VALUES(auth.uid(),p_command) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.admin_issue_room_command(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_issue_room_command(jsonb) TO authenticated;

CREATE FUNCTION public.admin_claim_room_command(p_ticket uuid,p_command jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid;
BEGIN
  UPDATE public.admin_room_commands c SET claimed_at=clock_timestamp()
    WHERE c.id=p_ticket AND c.command=p_command AND c.claimed_at IS NULL AND c.expires_at>clock_timestamp()
      AND EXISTS (SELECT FROM public.profiles WHERE id=c.admin_id AND role='admin')
    RETURNING c.admin_id INTO actor;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_command->>'action'='list' THEN
    DELETE FROM public.admin_room_commands WHERE id=p_ticket;
  ELSE
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
      VALUES(actor,'admin','room_command_started','tables','room',p_command->>'roomId',
        p_command||jsonb_build_object('commandId',p_ticket));
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.admin_claim_room_command(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_claim_room_command(uuid,jsonb) TO service_role;

CREATE FUNCTION public.admin_finish_room_command(p_ticket uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; cmd jsonb; event_name text;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('applied','voice_pending','rejected','unconfirmed') THEN RETURN false; END IF;
  DELETE FROM public.admin_room_commands WHERE id=p_ticket AND claimed_at IS NOT NULL
    AND (p_outcome <> 'voice_pending' OR command->>'action'='kick')
    RETURNING admin_id,command INTO actor,cmd;
  IF NOT FOUND THEN RETURN false; END IF;
  event_name := CASE WHEN p_outcome IN ('rejected','unconfirmed') THEN 'room_command_'||p_outcome
                     WHEN cmd->>'action'='kick' THEN 'player_kicked' ELSE 'game_status_changed' END;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(actor,'admin',event_name,'tables','room',cmd->>'roomId',
      cmd||jsonb_build_object('commandId',p_ticket,'outcome',p_outcome));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.admin_finish_room_command(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_finish_room_command(uuid,text) TO service_role;

-- El núcleo serializa por partida y conserva el primer recibo. Exigir además
-- coincidencia con la orden, antes de que el motor pueda actuar sobre ese recibo.
ALTER FUNCTION public.cancel_active_hand(uuid,uuid,uuid,text) RENAME TO cancel_active_hand_core;
REVOKE ALL ON FUNCTION public.cancel_active_hand_core(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.cancel_active_hand(p_game_id uuid,p_operation_id uuid,p_offender_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE receipt jsonb;
BEGIN
  receipt := public.cancel_active_hand_core(p_game_id,p_operation_id,p_offender_id,p_reason);
  IF receipt->>'status'='cancelled' AND NOT EXISTS (
    SELECT FROM public.game_hand_cancellations WHERE game_id=p_game_id AND operation_id=p_operation_id
      AND offender_id IS NOT DISTINCT FROM p_offender_id AND reason=p_reason
  ) THEN
    RETURN jsonb_build_object('status','rejected','reason','operation_conflict');
  END IF;
  RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.cancel_active_hand(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_active_hand(uuid,uuid,uuid,text) TO service_role;
-- Resolver y auditar en la misma transacción. Una segunda solicitud obtiene
-- la fecha original sin sobrescribir al operador ni repetir la auditoría.
REVOKE UPDATE ON public.server_alerts FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.admin_resolve_server_alert(p_alert_id uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE resolved_time timestamptz;
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  UPDATE public.server_alerts SET resolved=true,resolved_at=clock_timestamp(),resolved_by=auth.uid()
    WHERE id=p_alert_id AND NOT resolved RETURNING resolved_at INTO resolved_time;
  IF FOUND THEN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
      VALUES(auth.uid(),'admin','alert_resolved','alerts','server_alert',p_alert_id::text,'{}');
  ELSE
    SELECT resolved_at INTO resolved_time FROM public.server_alerts WHERE id=p_alert_id AND resolved;
  END IF;
  RETURN resolved_time;
END $$;
REVOKE ALL ON FUNCTION public.admin_resolve_server_alert(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_resolve_server_alert(uuid) TO authenticated;
-- En estable la decisión, el asiento y la auditoría se confirman juntos.
ALTER FUNCTION public.process_admin_transaction(uuid,text) RENAME TO process_admin_transaction_core;
REVOKE ALL ON FUNCTION public.process_admin_transaction_core(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.process_admin_transaction(p_request_id uuid,p_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE receipt jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  receipt := public.process_admin_transaction_core(p_request_id,p_status);
  IF receipt->>'success'='true' THEN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
      VALUES(auth.uid(),'admin',CASE WHEN p_status='completed' THEN 'transaction_approved' ELSE 'transaction_rejected' END,
        'wallet','transaction_request',p_request_id::text,jsonb_build_object('status',p_status,'result',receipt));
  END IF;
  RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.process_admin_transaction(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.process_admin_transaction(uuid,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.admin_cleanup_waiting_games() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer; candidates uuid[];
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  -- La liquidación de pique toma FOR SHARE sobre games. Releer las evidencias
  -- en otra sentencia una vez que tenemos los bloqueos de las esperas elegibles.
  SELECT array_agg(candidate.id) INTO candidates FROM (
    SELECT id FROM public.games
    WHERE status='waiting' AND started_at IS NULL AND created_at<now()-interval '2 hours'
    ORDER BY id FOR UPDATE SKIP LOCKED
  ) candidate;
  UPDATE public.games g SET status='finished', finished_at=now()
  WHERE g.id=ANY(candidates) AND g.status='waiting' AND g.started_at IS NULL AND g.created_at<now()-interval '2 hours'
    AND NOT EXISTS(SELECT FROM public.game_participants p WHERE p.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.ledger l WHERE l.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.game_recovery_incidents i WHERE i.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.game_recovery_checkpoints c WHERE c.game_id=g.id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n>0 THEN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(auth.uid(),'admin','stale_games_cleanup','tables','system','games',jsonb_build_object('cleaned',n));
  END IF;
  RETURN n;
END $$;

-- Registrar la sanción en la misma transacción evita que un fallo de auditoría
-- deje vigente una sanción que el operador crea necesario volver a enviar.
CREATE FUNCTION public.audit_admin_sanction() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; event_name text; detail jsonb;
BEGIN
  IF TG_OP='INSERT' THEN
    actor:=NEW.applied_by;
    event_name:='sanction_created';
    detail:=jsonb_build_object('reason',NEW.reason,'expires_at',NEW.expires_at,'source_room_id',NEW.source_room_id);
  ELSE
    IF NEW.revoked_at IS NULL OR OLD.revoked_at IS NOT NULL THEN RETURN NEW; END IF;
    actor:=NEW.revoked_by;
    event_name:='sanction_revoked';
    detail:='{}'::jsonb;
  END IF;
  IF auth.uid() IS NOT NULL AND actor IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'El autor de la sanción no coincide con la sesión' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(actor,'admin',event_name,'security','user',NEW.user_id::text,
      detail||jsonb_build_object('sanction_id',NEW.id,'sanction_type',NEW.sanction_type));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.audit_admin_sanction() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER audit_admin_sanction AFTER INSERT OR UPDATE OF revoked_at ON public.user_sanctions
  FOR EACH ROW EXECUTE FUNCTION public.audit_admin_sanction();
COMMIT;
