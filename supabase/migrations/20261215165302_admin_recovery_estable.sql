-- El servidor valida un TOTP nuevo antes de sustituir el lote del administrador autenticado.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El esquema no corresponde a esta edición del panel';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.admin_rotate_recovery_codes(uuid,text[]) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.admin_rotate_recovery_codes_verified(p_admin_id uuid, p_batch uuid, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.profiles WHERE id=p_admin_id AND role='admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrador no válido' USING ERRCODE='42501';
  END IF;
  IF p_batch IS NULL OR cardinality(p_hashes) IS DISTINCT FROM 8
    OR (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$')<>8 THEN
    RAISE EXCEPTION 'Lote no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('recovery:'||p_admin_id::text));
  DELETE FROM public.admin_mfa_recovery_codes WHERE admin_id=p_admin_id;
  INSERT INTO public.admin_mfa_recovery_codes(admin_id,batch_id,code_hash)
    SELECT p_admin_id,p_batch,h FROM unnest(p_hashes) h;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(p_admin_id,'admin','admin_mfa_recovery_codes_rotated','security','admin_security',
      p_admin_id::text,jsonb_build_object('batch_id',p_batch,'count',8));
END $$;
REVOKE ALL ON FUNCTION public.admin_rotate_recovery_codes_verified(uuid,uuid,text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_rotate_recovery_codes_verified(uuid,uuid,text[]) TO service_role;

-- Controlar la emisión incluso si el administrador llama a la RPC directamente.
-- La fila permanece al consumir el permiso y se reutiliza en la ventana siguiente.
CREATE TABLE public.admin_room_command_limits (
  admin_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  issued integer NOT NULL CHECK (issued BETWEEN 1 AND 60)
);
ALTER TABLE public.admin_room_command_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_room_command_limits FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.limit_admin_room_commands() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE issued_at timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.admin_room_command_limits AS quota(admin_id,window_start,issued)
    VALUES(NEW.admin_id,issued_at,1)
    ON CONFLICT (admin_id) DO UPDATE SET
      issued = CASE WHEN quota.window_start <= issued_at-interval '1 minute' THEN 1 ELSE quota.issued+1 END,
      window_start = CASE WHEN quota.window_start <= issued_at-interval '1 minute' THEN issued_at ELSE quota.window_start END
    WHERE quota.issued<60 OR quota.window_start <= issued_at-interval '1 minute';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Límite de órdenes alcanzado' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.limit_admin_room_commands() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER limit_admin_room_commands BEFORE INSERT ON public.admin_room_commands
  FOR EACH ROW EXECUTE FUNCTION public.limit_admin_room_commands();

ALTER POLICY audit_confirmed_operations ON public.admin_audit_log
  WITH CHECK (action NOT IN ('room_command_started','room_command_unconfirmed','room_command_rejected',
    'player_kicked','game_status_changed','alert_resolved','transaction_approved','transaction_rejected',
    'sanction_created','sanction_revoked','stale_games_cleanup','admin_mfa_recovery_codes_rotated',
    'admin_mfa_recovery_code_redeemed'));

-- El primer administrador que revoca conserva la autoría y la fecha.
CREATE POLICY preserve_revoked_sanctions ON public.user_sanctions AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (revoked_at IS NULL) WITH CHECK (revoked_at IS NOT NULL AND revoked_by=auth.uid());

CREATE OR REPLACE FUNCTION public.admin_finish_room_command(p_ticket uuid,p_outcome text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; cmd jsonb; event_name text;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('applied','voice_pending','hand_cancelled','rejected','unconfirmed') THEN RETURN false; END IF;
  -- Una espera agotada conserva el permiso consumido para recibir el resultado tardío.
  IF p_outcome='unconfirmed' THEN
    UPDATE public.admin_room_commands SET reported_uncertain=true
      WHERE id=p_ticket AND claimed_at IS NOT NULL AND NOT reported_uncertain
      RETURNING admin_id,command INTO actor,cmd;
  ELSE
    DELETE FROM public.admin_room_commands WHERE id=p_ticket AND claimed_at IS NOT NULL
    AND (p_outcome <> 'voice_pending' OR command->>'action'='kick')
    AND (p_outcome <> 'hand_cancelled' OR command->>'action' IN ('close','kick'))
    RETURNING admin_id,command INTO actor,cmd;
  END IF;
  IF NOT FOUND THEN
    -- Un acuse perdido admite el mismo resultado sin duplicar la auditoría.
    RETURN EXISTS (SELECT FROM public.admin_audit_log
      WHERE details->>'commandId'=p_ticket::text AND details->>'outcome'=p_outcome
        AND action IN ('player_kicked','game_status_changed','room_command_rejected','room_command_unconfirmed'));
  END IF;
  event_name := CASE WHEN p_outcome='hand_cancelled' THEN 'room_command_unconfirmed'
                     WHEN p_outcome IN ('rejected','unconfirmed') THEN 'room_command_'||p_outcome
                     WHEN cmd->>'action'='kick' THEN 'player_kicked' ELSE 'game_status_changed' END;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(actor,'admin',event_name,'tables','room',cmd->>'roomId',
      cmd||jsonb_build_object('commandId',p_ticket,'outcome',p_outcome));
  RETURN true;
END $$;
COMMIT;
