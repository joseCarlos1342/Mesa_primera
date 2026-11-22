-- La presencia de la sala y el derecho a pagar son hechos diferentes.
-- Estas RPC no cambian el estado del incidente, no conceden un nuevo fence y
-- no entregan cartas ni autorizan movimientos financieros.
CREATE FUNCTION public.renew_resumed_game_lease(
  p_game_id uuid, p_recovered_room_id text, p_owner_id uuid, p_claim_fence bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE i public.game_recovery_incidents%ROWTYPE; at_time timestamptz;
BEGIN
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN '{"renewed":false}'::jsonb; END IF;
  SELECT * INTO i FROM public.game_recovery_incidents
    WHERE game_id=p_game_id AND status='resumed' AND resolution_reason='roster_rejoined'
      AND resolved_at IS NOT NULL AND recovered_room_id=p_recovered_room_id
      AND recovered_room_owner_id=p_owner_id AND recovery_claim_owner_id=p_owner_id
      AND recovered_room_fence=p_claim_fence AND recovery_claim_fence=p_claim_fence AND p_claim_fence>0
    FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT FROM public.game_recovery_roster_checkpoints r JOIN public.game_recovery_checkpoints b
      ON b.game_id=r.game_id AND b.checkpoint_version=r.base_version AND b.state_hash=r.base_state_hash
        AND b.room_id=r.original_room_id AND b.roster_user_ids=r.roster_user_ids
    WHERE r.game_id=p_game_id AND r.original_room_id=i.room_id AND r.room_id=p_recovered_room_id
      AND r.owner_id=p_owner_id AND r.fence=p_claim_fence
  ) THEN RETURN '{"renewed":false}'::jsonb; END IF;
  at_time:=clock_timestamp();
  -- Un acuse booleano siempre concede el intervalo completo, nunca unos
  -- milisegundos hasta el deadline original. No ampliar ese deadline.
  IF (i.recovery_deadline_at >= at_time+interval '30 seconds'
      AND i.recovered_room_lease_expires_at>at_time AND i.recovery_claim_expires_at>at_time)
      IS NOT TRUE THEN RETURN '{"renewed":false}'::jsonb; END IF;
  UPDATE public.game_recovery_incidents SET
    recovery_claim_expires_at=least(i.recovery_deadline_at,at_time+interval '30 seconds'),
    recovered_room_lease_expires_at=least(i.recovery_deadline_at,at_time+interval '30 seconds')
    WHERE game_id=p_game_id;
  RETURN '{"renewed":true}'::jsonb;
END $$;

CREATE TABLE public.game_recovery_expiry_reviews (
  game_id uuid NOT NULL REFERENCES public.games(id), fence bigint NOT NULL CHECK(fence>0),
  reviewer_id uuid NOT NULL, checkpoint_version bigint, detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(game_id,fence)
);
ALTER TABLE public.game_recovery_expiry_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_recovery_expiry_reviews AS RESTRICTIVE USING(false) WITH CHECK(false);
REVOKE ALL ON public.game_recovery_expiry_reviews FROM PUBLIC,anon,authenticated,service_role;

-- Escaneo independiente del de arranque. Una sola reserva durable de diagnóstico
-- por generación incluso tras perder la respuesta. La alerta se confirma en
-- la misma transacción. Ninguna ruta de reanudación consume esta tabla.
CREATE FUNCTION public.reserve_expired_resumed_reviews(p_reviewer_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE written int;
BEGIN
  IF p_reviewer_id IS NULL THEN RAISE EXCEPTION 'Falta el responsable de revisión'; END IF;
  WITH expired AS (
    SELECT i.game_id,i.recovered_room_fence AS fence,i.recovered_room_id AS room_id,
      (SELECT max(t.checkpoint_version) FROM public.game_recovery_turn_checkpoints t WHERE t.game_id=i.game_id
        AND t.room_id=i.recovered_room_id AND t.owner_id=i.recovered_room_owner_id AND t.fence=i.recovered_room_fence) AS version
    FROM public.games g JOIN public.game_recovery_incidents i ON i.game_id=g.id
    WHERE g.status='in_progress' AND i.status='resumed' AND i.resolution_reason='roster_rejoined'
      AND i.resolved_at IS NOT NULL AND i.recovered_room_id IS NOT NULL
      AND i.recovered_room_owner_id=i.recovery_claim_owner_id AND i.recovered_room_fence=i.recovery_claim_fence
      AND i.recovered_room_fence>0 AND i.recovered_room_lease_expires_at<=statement_timestamp()
      AND i.recovery_claim_expires_at<=statement_timestamp()
      AND NOT EXISTS(SELECT FROM public.game_recovery_expiry_reviews r WHERE r.game_id=i.game_id AND r.fence=i.recovered_room_fence)
    ORDER BY i.recovered_room_lease_expires_at,i.game_id LIMIT 64 FOR UPDATE OF i SKIP LOCKED
  ), reserved AS (
    INSERT INTO public.game_recovery_expiry_reviews(game_id,fence,reviewer_id,checkpoint_version)
    SELECT game_id,fence,p_reviewer_id,version FROM expired ON CONFLICT DO NOTHING RETURNING game_id,fence
  )
  INSERT INTO public.server_alerts(severity,category,title,message,game_id,room_id,dedupe_key)
    SELECT 'critical','expired_recovery_lease','Permiso vencido en sala reanudada',
      'Revisar la mano. Esta detección no autoriza reanudación ni pagos.',r.game_id,e.room_id,
      'expired-recovery-lease:'||r.game_id||':'||r.fence FROM reserved r JOIN expired e USING(game_id,fence);
  GET DIAGNOSTICS written=ROW_COUNT;
  RETURN written;
END $$;
REVOKE ALL ON FUNCTION public.renew_resumed_game_lease(uuid,text,uuid,bigint), public.reserve_expired_resumed_reviews(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.renew_resumed_game_lease(uuid,text,uuid,bigint), public.reserve_expired_resumed_reviews(uuid)
  TO service_role;
