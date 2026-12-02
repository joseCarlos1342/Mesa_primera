-- E-010: permitir cancelar la mano cuando el pique ya se pagó y el pozo
-- principal sigue sin pagar, el caso más frecuente. El pique pagado es
-- definitivo: sus apuestas, devoluciones, premios y comisión se excluyen y se
-- devuelven solo los aportes al pozo principal. Solo si la conservación del
-- pique cuadra exactamente (aportes - devoluciones = bruto pagado). Un pozo
-- principal pagado a medias sigue remitiendo a revisión manual: la base no
-- conserva la composición de los pozos laterales.

CREATE OR REPLACE FUNCTION public.cancel_active_hand(p_game_id uuid, p_operation_id uuid, p_offender_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_prior public.game_hand_cancellations%ROWTYPE;
  v_table uuid;
  v_row record;
  v_result jsonb;
  v_refunds jsonb := '[]'::jsonb;
  v_nets jsonb;
  v_moves jsonb;
  v_pique_paid boolean;
  v_pique_in bigint;
  v_pique_out bigint;
  g text := p_game_id::text;
BEGIN
  IF p_game_id IS NULL OR p_operation_id IS NULL OR coalesce(btrim(p_reason), '') = '' OR length(p_reason) > 200 THEN
    RETURN jsonb_build_object('status', 'rejected', 'reason', 'invalid_payload');
  END IF;
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RETURN jsonb_build_object('status', 'rejected', 'reason', 'isolation');
  END IF;

  -- Serializa con los INSERT del ledger de la partida (el guard toma FOR SHARE).
  SELECT table_id INTO v_table FROM public.games WHERE id = p_game_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'rejected', 'reason', 'game_not_found');
  END IF;

  SELECT * INTO v_prior FROM public.game_hand_cancellations WHERE game_id = p_game_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'cancelled', 'operation_id', v_prior.operation_id,
      'refunds', v_prior.refunds, 'balances', public.game_hand_balances(p_game_id), 'idempotent', true);
  END IF;

  IF (SELECT status FROM public.games WHERE id = p_game_id) IS DISTINCT FROM 'in_progress' THEN
    RETURN jsonb_build_object('status', 'rejected', 'reason', 'game_not_in_progress');
  END IF;
  IF EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id = p_game_id) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'recovery_incident');
  END IF;

  -- Clasificación de cada movimiento de la partida. Las claves de pique son las
  -- que emite el motor (pique-references.ts y MesaRoom: pique-, early-end-pique-,
  -- pique-apuesta4-, pique-split- y pique-showdown-); award_pot guarda la operación en
  -- metadata.settlement_operation_id.
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'type', m.type, 'direction', m.direction,
    'amount', m.amount, 'kind', m.kind)), '[]'::jsonb)
  INTO v_moves FROM (
  SELECT l.user_id, l.type, l.direction, l.amount_cents AS amount,
    CASE
      WHEN coalesce(l.metadata->>'reason', '') IN ('banda', 'banda_pending', 'banda_payout', 'banda_pending_payout') THEN 'banda'
      WHEN l.type = 'bet' AND l.reference_id LIKE 'pique:' || g || ':%:bet' THEN 'pique'
      WHEN l.type = 'refund' AND l.reference_id LIKE 'pique:' || g || ':%:refund' THEN 'pique'
      WHEN l.type IN ('win', 'rake') AND (
             l.metadata->>'settlement_operation_id' LIKE 'pique-' || g || '-%'
          OR l.metadata->>'settlement_operation_id' LIKE 'early-end-pique-' || g || '-%'
          OR l.metadata->>'settlement_operation_id' LIKE 'pique-apuesta4-' || g || '-%'
          OR l.metadata->>'settlement_operation_id' LIKE 'pique-split-' || g || '-%'
          OR l.metadata->>'settlement_operation_id' LIKE 'pique-showdown-' || g || '-%') THEN 'pique'
      ELSE 'main'
    END AS kind
  FROM public.ledger l
  WHERE l.game_id = p_game_id AND l.status = 'completed' AND l.user_id IS NOT NULL) m;

  -- Premio o comisión del pozo principal: el remanente por pozo no es reconstruible.
  IF EXISTS (SELECT FROM jsonb_to_recordset(v_moves) AS hm(user_id uuid, type text, direction text, amount bigint, kind text) WHERE kind = 'main' AND type IN ('win', 'rake')) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'pot_already_paid');
  END IF;

  v_pique_paid := EXISTS (SELECT FROM jsonb_to_recordset(v_moves) AS hm(user_id uuid, type text, direction text, amount bigint, kind text) WHERE kind = 'pique' AND type = 'win');
  IF v_pique_paid THEN
    SELECT coalesce(sum(amount) FILTER (WHERE type = 'bet'), 0) - coalesce(sum(amount) FILTER (WHERE type = 'refund'), 0),
           coalesce(sum(amount) FILTER (WHERE type = 'win'), 0)
    INTO v_pique_in, v_pique_out FROM jsonb_to_recordset(v_moves) AS hm(user_id uuid, type text, direction text, amount bigint, kind text) WHERE kind = 'pique';
    IF v_pique_in IS DISTINCT FROM v_pique_out THEN
      RETURN jsonb_build_object('status', 'manual_review', 'reason', 'pique_not_reconcilable');
    END IF;
  END IF;

  -- Aportes netos por jugador. Con el pique pagado solo cuenta el pozo principal;
  -- si no, el pique pendiente también se devuelve a quien lo aportó.
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'net', net) ORDER BY user_id), '[]'::jsonb)
  INTO v_nets FROM (
    SELECT user_id,
      coalesce(sum(amount) FILTER (WHERE type = 'bet' AND direction = 'debit'), 0)
      - coalesce(sum(amount) FILTER (WHERE type = 'refund' AND direction = 'credit'), 0) AS net
    FROM jsonb_to_recordset(v_moves) AS hm(user_id uuid, type text, direction text, amount bigint, kind text)
    WHERE kind = 'main' OR (kind = 'pique' AND NOT v_pique_paid AND type IN ('bet', 'refund'))
    GROUP BY user_id) n;
  IF EXISTS (SELECT FROM jsonb_array_elements(v_nets) x
             WHERE (x->>'net')::bigint < 0 OR (x->>'net')::bigint > 2147483647) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'contribution_not_verifiable');
  END IF;

  FOR v_row IN SELECT (x->>'user_id')::uuid AS user_id, (x->>'net')::bigint AS net
               FROM jsonb_array_elements(v_nets) x WHERE (x->>'net')::bigint > 0
  LOOP
    v_result := public.process_ledger_entry(v_row.user_id, v_row.net::integer, 'refund', 'credit', p_game_id, v_table,
      'Devolución por cancelación de la mano', 'hand-cancel:' || g || ':' || v_row.user_id::text,
      NULL, NULL, jsonb_build_object('operation_id', 'hand-cancel:' || p_operation_id::text || ':' || v_row.user_id::text,
        'cancellation_id', p_operation_id, 'reason', 'hand_cancelled'));
    IF v_result ? 'error' OR coalesce((v_result->>'idempotent')::boolean, false) THEN
      RAISE EXCEPTION 'ledger:%', coalesce(v_result->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
    END IF;
    v_refunds := v_refunds || jsonb_build_object('user_id', v_row.user_id, 'amount_cents', v_row.net);
  END LOOP;

  -- Al final: a partir de aquí el guard rechaza movimientos tardíos de la partida.
  INSERT INTO public.game_hand_cancellations(game_id, operation_id, offender_id, reason, refunds)
    VALUES (p_game_id, p_operation_id, p_offender_id, p_reason, v_refunds);
  UPDATE public.games SET status = 'finished', finished_at = coalesce(finished_at, now()) WHERE id = p_game_id;

  RETURN jsonb_build_object('status', 'cancelled', 'operation_id', p_operation_id, 'refunds', v_refunds,
    'balances', public.game_hand_balances(p_game_id));
END $$;

REVOKE ALL ON FUNCTION public.cancel_active_hand(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_active_hand(uuid, uuid, uuid, text) TO service_role;
