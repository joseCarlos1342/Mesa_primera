-- E-008. El reloj del navegador nunca confirma la devolución de una apuesta.
-- La consulta solo informa del cierre y, si existe, del abono del propio jugador.
CREATE INDEX idx_recovery_cancelled_room ON public.game_recovery_incidents(room_id)
  WHERE status = 'cancelled_crash';
CREATE INDEX idx_recovery_previous_room ON public.game_recovery_roster_checkpoints(room_id, game_id);

CREATE FUNCTION public.read_my_recovery_receipt(p_room_id text)
RETURNS TABLE(status text, refund_cents integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT i.status, (
    SELECT CASE WHEN count(*) = 1 THEN min(r.amount_cents) END
    FROM public.game_recovery_refunds r
    JOIN public.ledger l ON l.id = r.ledger_id AND l.user_id = r.user_id AND l.game_id = i.game_id
      AND l.type = 'refund' AND l.direction = 'credit' AND l.status = 'completed'
      AND l.amount_cents = r.amount_cents AND l.reference_id = 'recovery-refund-' || r.operation_id::text
    WHERE r.incident_id = i.id AND r.user_id = p.id AND r.status = 'completed' AND r.completed_at IS NOT NULL
  )
  FROM (
    SELECT game_id FROM public.game_recovery_incidents
      WHERE room_id = btrim(p_room_id) AND status = 'cancelled_crash'
    UNION
    SELECT game_id FROM public.game_recovery_incidents WHERE recovered_room_id = btrim(p_room_id)
    UNION
    SELECT game_id FROM public.game_recovery_roster_checkpoints WHERE room_id = btrim(p_room_id)
  ) rooms
  JOIN public.game_recovery_incidents i ON i.game_id = rooms.game_id
  JOIN public.games g ON g.id = i.game_id AND g.status = 'finished'
  JOIN public.game_recovery_checkpoints c ON c.game_id = i.game_id
  JOIN public.profiles p ON p.id = auth.uid() AND p.role = 'player' AND p.id = ANY(c.roster_user_ids)
  WHERE i.status = 'cancelled_crash' AND i.resolution_reason = 'recovery_deadline_expired'
    AND i.resolved_at >= i.recovery_deadline_at
    AND length(btrim(p_room_id)) BETWEEN 1 AND 128
  ORDER BY i.detected_at DESC LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.read_my_recovery_receipt(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_my_recovery_receipt(text) TO authenticated;

-- Un corte del navegador no abre una incidencia de recuperación. La señal de
-- presencia no concede plaza ni amplía la gracia de 60 s que comprueba el motor.
CREATE FUNCTION public.has_my_recent_table_seat(p_room_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM public.table_seats s
    JOIN public.profiles p ON p.id = s.user_id AND p.role = 'player'
    WHERE s.user_id = auth.uid() AND s.room_id = p_room_id AND public.is_user_seated(s.user_id)
  );
$$;

REVOKE ALL ON FUNCTION public.has_my_recent_table_seat(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_my_recent_table_seat(text) TO authenticated;
