-- E-010: cancelar la mano activa al retirar a un jugador por moderación.
-- Devuelve a cada contribuyente sus aportes netos de la partida en el ledger.
-- La banda no se devuelve. Si ya se pagó algún premio o comisión, el reparto
-- del remanente por pozo no puede reconstruirse desde la base: no se mueve
-- dinero y se remite a revisión manual. Tras confirmar la cancelación, el
-- guard del ledger rechaza cualquier movimiento de mesa tardío de esa partida,
-- salvo el cobro posterior de deudas de banda, que no forma parte del pozo.

CREATE TABLE public.game_hand_cancellations (
  game_id uuid PRIMARY KEY REFERENCES public.games(id),
  operation_id uuid NOT NULL UNIQUE,
  offender_id uuid,
  reason text NOT NULL,
  refunds jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.game_hand_cancellations ENABLE ROW LEVEL SECURITY;
CREATE POLICY no_direct_access ON public.game_hand_cancellations AS RESTRICTIVE USING (false) WITH CHECK (false);
REVOKE ALL ON public.game_hand_cancellations FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.game_hand_cancellations_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'game_hand_cancellations es de solo inserción' USING ERRCODE = '55000';
END $$;
CREATE TRIGGER game_hand_cancellations_immutable BEFORE UPDATE OR DELETE ON public.game_hand_cancellations
  FOR EACH ROW EXECUTE FUNCTION public.game_hand_cancellations_immutable();
CREATE TRIGGER game_hand_cancellations_no_truncate BEFORE TRUNCATE ON public.game_hand_cancellations
  FOR EACH STATEMENT EXECUTE FUNCTION public.game_hand_cancellations_immutable();

-- Mismo guard que 20261119010000 (también lo usan los triggers de checkpoints y
-- de pique), más el cierre por cancelación.
CREATE OR REPLACE FUNCTION public.guard_legacy_game_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- Dos sentencias: la segunda necesita un snapshot fresco TRAS la espera.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'Escritura sin snapshot vigente' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.games WHERE id = NEW.game_id FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id = NEW.game_id)
     OR (EXISTS (SELECT FROM public.game_hand_cancellations WHERE game_id = NEW.game_id)
         AND NOT (TG_TABLE_NAME = 'ledger'
           AND coalesce(to_jsonb(NEW)->'metadata'->>'reason', '') IN ('banda_pending', 'banda_pending_payout'))) THEN
    RAISE EXCEPTION 'Partida no disponible para el escritor sin fence' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

-- Saldo vigente (y su secuencia) de quienes movieron dinero en la partida, para
-- que el motor sincronice sus fichas con el ledger en vez de sumar deltas.
CREATE FUNCTION public.game_hand_balances(p_game_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', b.user_id, 'balance_cents', b.balance_after_cents,
    'sequence', b.sequence) ORDER BY b.user_id), '[]'::jsonb)
  FROM (SELECT DISTINCT ON (l.user_id) l.user_id, l.balance_after_cents, l.sequence
        FROM public.ledger l
        WHERE l.user_id IN (SELECT DISTINCT g.user_id FROM public.ledger g WHERE g.game_id = p_game_id AND g.user_id IS NOT NULL)
        ORDER BY l.user_id, l.sequence DESC) b;
$$;
REVOKE ALL ON FUNCTION public.game_hand_balances(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.cancel_active_hand(p_game_id uuid, p_operation_id uuid, p_offender_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_prior public.game_hand_cancellations%ROWTYPE;
  v_table uuid;
  v_row record;
  v_result jsonb;
  v_refunds jsonb := '[]'::jsonb;
  v_nets jsonb;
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
    -- Reintento o segunda orden: mismo recibo, sin nuevos movimientos.
    RETURN jsonb_build_object('status', 'cancelled', 'operation_id', v_prior.operation_id,
      'refunds', v_prior.refunds, 'balances', public.game_hand_balances(p_game_id), 'idempotent', true);
  END IF;

  IF (SELECT status FROM public.games WHERE id = p_game_id) IS DISTINCT FROM 'in_progress' THEN
    RETURN jsonb_build_object('status', 'rejected', 'reason', 'game_not_in_progress');
  END IF;
  IF EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id = p_game_id) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'recovery_incident');
  END IF;

  -- Premios o comisión ya pagados: el remanente por pozo no es reconstruible.
  IF EXISTS (
    SELECT FROM public.ledger
    WHERE game_id = p_game_id AND status = 'completed'
      AND (type = 'rake'
        OR (type = 'win' AND coalesce(metadata->>'reason', '') NOT IN ('banda_payout', 'banda_pending_payout')))
  ) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'pot_already_paid');
  END IF;

  -- Aportes netos por jugador: apuestas sin banda menos devoluciones previas.
  -- Se validan todos antes de la primera escritura.
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'net', net) ORDER BY user_id), '[]'::jsonb)
  INTO v_nets FROM (
    SELECT user_id,
      coalesce(sum(amount_cents) FILTER (WHERE type = 'bet' AND direction = 'debit'
        AND coalesce(metadata->>'reason', '') NOT IN ('banda', 'banda_pending')), 0)
      - coalesce(sum(amount_cents) FILTER (WHERE type = 'refund' AND direction = 'credit'), 0) AS net
    FROM public.ledger
    WHERE game_id = p_game_id AND status = 'completed' AND user_id IS NOT NULL
    GROUP BY user_id) n;
  IF EXISTS (SELECT FROM jsonb_array_elements(v_nets) x
             WHERE (x->>'net')::bigint < 0 OR (x->>'net')::bigint > 2147483647) THEN
    RETURN jsonb_build_object('status', 'manual_review', 'reason', 'contribution_not_verifiable');
  END IF;

  FOR v_row IN SELECT (x->>'user_id')::uuid AS user_id, (x->>'net')::bigint AS net
               FROM jsonb_array_elements(v_nets) x WHERE (x->>'net')::bigint > 0
  LOOP
    v_result := public.process_ledger_entry(v_row.user_id, v_row.net::integer, 'refund', 'credit', p_game_id, v_table,
      'Devolución por cancelación de la mano', 'hand-cancel:' || p_game_id::text || ':' || v_row.user_id::text,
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
