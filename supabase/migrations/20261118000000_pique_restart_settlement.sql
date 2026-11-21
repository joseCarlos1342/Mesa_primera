-- Liquidación atómica del reinicio de pique: devolución del aporte del único
-- "voy" + banda sin comisión pagada por quienes pasaron, en una sola
-- transacción sobre el ledger vigente (process_ledger_entry).
--
-- Identidad durable: (game_id, round_no). round_no es el número de ronda de
-- pique dentro de la partida que asigna el motor y persiste en su checkpoint.
-- El aporte del ganador se verifica contra el débito con referencia
-- 'pique:<game>:<round>:bet'; no se infiere de snapshots ni de fichas.
--
-- Banda parcial: si un pagador tiene en la mesa menos que la banda, se cobra
-- lo disponible (charged_cents) y la diferencia queda en pique_banda_debts
-- como pendiente identificado. Esta migración no cobra pendientes.
--
-- Resultado: {success:true,...} confirmado; {success:false,error_code} es un
-- rechazo confirmado sin escrituras. Cualquier otra respuesta (timeout, red)
-- es incierta y el motor debe reintentar con el mismo operation_id.
--
-- Rollback lógico: forward-only. Para desactivar, REVOKE EXECUTE a
-- service_role; las tablas de evidencia se conservan.

CREATE TABLE public.pique_restart_settlements (
  operation_id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES public.games(id) ON DELETE RESTRICT,
  round_no integer NOT NULL CHECK (round_no > 0),
  winner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  refund_cents integer NOT NULL CHECK (refund_cents > 0),
  banda_total_cents integer NOT NULL CHECK (banda_total_cents >= 0),
  pending_total_cents integer NOT NULL CHECK (pending_total_cents >= 0),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, round_no)
);

CREATE TABLE public.pique_banda_debts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Orden estricto de antigüedad para el cobro (created_at empata dentro de una transacción).
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  operation_id uuid NOT NULL REFERENCES public.pique_restart_settlements(operation_id) ON DELETE RESTRICT,
  game_id uuid NOT NULL,
  round_no integer NOT NULL,
  payer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  creditor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  owed_cents integer NOT NULL CHECK (owed_cents > 0),
  charged_cents integer NOT NULL CHECK (charged_cents >= 0),
  pending_cents integer NOT NULL CHECK (pending_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (owed_cents = charged_cents + pending_cents),
  CHECK (payer_id <> creditor_id),
  UNIQUE (operation_id, payer_id)
);
CREATE INDEX pique_banda_debts_payer_idx ON public.pique_banda_debts (payer_id, created_at);

ALTER TABLE public.pique_restart_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pique_banda_debts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pique_restart_settlements, public.pique_banda_debts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reject_pique_settlement_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'La evidencia de liquidación de pique es inmutable' USING ERRCODE = '55000';
END $$;
REVOKE ALL ON FUNCTION public.reject_pique_settlement_mutation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER pique_restart_settlements_immutable BEFORE UPDATE OR DELETE ON public.pique_restart_settlements
  FOR EACH ROW EXECUTE FUNCTION public.reject_pique_settlement_mutation();
CREATE TRIGGER pique_restart_settlements_no_truncate BEFORE TRUNCATE ON public.pique_restart_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_pique_settlement_mutation();
CREATE TRIGGER pique_banda_debts_immutable BEFORE UPDATE OR DELETE ON public.pique_banda_debts
  FOR EACH ROW EXECUTE FUNCTION public.reject_pique_settlement_mutation();
CREATE TRIGGER pique_banda_debts_no_truncate BEFORE TRUNCATE ON public.pique_banda_debts
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_pique_settlement_mutation();

CREATE FUNCTION public.settle_pique_restart(
  p_operation_id uuid,
  p_game_id uuid,
  p_round_no integer,
  p_winner_id uuid,
  p_refund_cents integer,
  p_payers jsonb,
  p_metadata jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_payers jsonb := '[]'::jsonb;
  v_payload jsonb;
  v_existing public.pique_restart_settlements%ROWTYPE;
  v_table uuid;
  v_status text;
  v_prefix text;
  v_user uuid;
  v_owed integer;
  v_charged integer;
  v_banda bigint := 0;
  v_pending bigint := 0;
  v_result jsonb;
  v_balances jsonb := '{}'::jsonb;
  v_last bigint;
  v_wallet bigint;
  v_code text;
BEGIN
  -- 1. Validación estructural. Nada se escribe antes de este punto.
  IF p_operation_id IS NULL OR p_game_id IS NULL OR p_round_no IS NULL OR p_round_no < 1
     OR p_winner_id IS NULL OR p_refund_cents IS NULL OR p_refund_cents <= 0
     OR p_payers IS NULL OR jsonb_typeof(p_payers) IS DISTINCT FROM 'array'
     OR (p_metadata IS NOT NULL AND jsonb_typeof(p_metadata) IS DISTINCT FROM 'object') THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Datos de liquidación inválidos');
  END IF;
  BEGIN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_payers) LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
         OR v_item - 'user_id' - 'owed_cents' - 'charged_cents' <> '{}'::jsonb
         OR jsonb_typeof(v_item->'user_id') IS DISTINCT FROM 'string'
         OR jsonb_typeof(v_item->'owed_cents') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_item->'charged_cents') IS DISTINCT FROM 'number'
         OR (v_item->>'owed_cents') !~ '^[0-9]{1,9}$'
         OR (v_item->>'charged_cents') !~ '^[0-9]{1,9}$' THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Pagador de banda inválido');
      END IF;
      v_user := (v_item->>'user_id')::uuid;
      v_owed := (v_item->>'owed_cents')::integer;
      v_charged := (v_item->>'charged_cents')::integer;
      IF v_user = p_winner_id OR v_owed <= 0 OR v_charged > v_owed
         OR EXISTS (SELECT FROM jsonb_array_elements(v_payers) x WHERE (x->>'user_id')::uuid = v_user) THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Pagador de banda inválido o duplicado');
      END IF;
      v_banda := v_banda + v_charged;
      v_pending := v_pending + (v_owed - v_charged);
      v_payers := v_payers || jsonb_build_array(jsonb_build_object('user_id', v_user, 'owed_cents', v_owed, 'charged_cents', v_charged));
    END LOOP;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Pagador de banda inválido');
  END;
  IF v_banda > 2147483647 OR v_pending > 2147483647 THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'invalid_payload', 'error', 'Banda excede el máximo');
  END IF;
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'user_id'), '[]'::jsonb) INTO v_payers FROM jsonb_array_elements(v_payers) x;
  v_payload := jsonb_build_object('version', 1, 'game_id', p_game_id, 'round_no', p_round_no,
    'winner_id', p_winner_id, 'refund_cents', p_refund_cents, 'payers', v_payers);

  -- 2. Serializar liquidaciones de la misma partida e idempotencia.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('pique-restart'), pg_catalog.hashtext(p_game_id::text));
  SELECT * INTO v_existing FROM public.pique_restart_settlements WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF v_existing.payload IS DISTINCT FROM v_payload THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'operation_conflict', 'error', 'La operación ya existe con otros datos');
    END IF;
    RETURN jsonb_build_object('success', true, 'idempotent', true, 'operation_id', v_existing.operation_id,
      'refund_cents', v_existing.refund_cents, 'banda_total_cents', v_existing.banda_total_cents,
      'pending_total_cents', v_existing.pending_total_cents);
  END IF;
  IF EXISTS (SELECT FROM public.pique_restart_settlements WHERE game_id = p_game_id AND round_no = p_round_no) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'round_already_settled', 'error', 'La ronda de pique ya fue liquidada');
  END IF;

  SELECT table_id, status INTO v_table, v_status FROM public.games WHERE id = p_game_id FOR SHARE;
  IF NOT FOUND OR v_status NOT IN ('waiting', 'in_progress') THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'game_not_open', 'error', 'Partida inexistente o cerrada');
  END IF;

  -- 3. Bloquear usuarios en orden global, el mismo lock que process_ledger_entry.
  FOR v_user IN
    SELECT id FROM (SELECT p_winner_id AS id UNION SELECT (x->>'user_id')::uuid FROM jsonb_array_elements(v_payers) x) u
    ORDER BY ('x' || left(replace(id::text, '-', ''), 16))::bit(64)::bigint, id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(('x' || left(replace(v_user::text, '-', ''), 16))::bit(64)::bigint);
    SELECT balance_after_cents INTO v_last FROM public.ledger WHERE user_id = v_user ORDER BY sequence DESC LIMIT 1;
    SELECT balance_cents INTO v_wallet FROM public.wallets WHERE user_id = v_user;
    IF v_last IS NULL OR v_wallet IS NULL OR v_last <> v_wallet THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'balance_not_verifiable', 'error', 'Saldo no verificable', 'user_id', v_user);
    END IF;
  END LOOP;

  -- 4. El aporte del ganador debe existir exactamente con el importe declarado.
  v_prefix := 'pique:' || p_game_id::text || ':' || p_round_no::text || ':';
  IF (SELECT count(*) FROM public.ledger
        WHERE user_id = p_winner_id AND game_id = p_game_id AND reference_id = v_prefix || 'bet'
          AND type = 'bet' AND direction = 'debit' AND status = 'completed' AND amount_cents = p_refund_cents) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'contribution_not_verifiable', 'error', 'Aporte de pique no verificable');
  END IF;
  IF EXISTS (SELECT FROM public.ledger WHERE game_id = p_game_id AND left(reference_id, length(v_prefix)) = v_prefix
               AND reference_id <> v_prefix || 'bet') THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'round_already_settled', 'error', 'La ronda tiene movimientos de liquidación previos');
  END IF;

  -- 5. Escrituras. Un fallo revierte todo el bloque (subtransacción).
  BEGIN
    INSERT INTO public.pique_restart_settlements(operation_id, game_id, round_no, winner_id, refund_cents,
      banda_total_cents, pending_total_cents, payload)
    VALUES (p_operation_id, p_game_id, p_round_no, p_winner_id, p_refund_cents, v_banda::integer, v_pending::integer, v_payload);

    v_result := public.process_ledger_entry(p_winner_id, p_refund_cents, 'refund', 'credit', p_game_id, v_table,
      'Devolución del pique (reinicio)', v_prefix || 'refund', NULL, NULL,
      jsonb_build_object('operation_id', 'pique-restart:' || p_operation_id::text, 'round_no', p_round_no,
        'reason', 'pique_restart_refund', 'context', p_metadata));
    IF v_result ? 'error' OR COALESCE((v_result->>'idempotent')::boolean, false) THEN
      RAISE EXCEPTION 'ledger:%', COALESCE(v_result->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
    END IF;
    v_balances := jsonb_set(v_balances, ARRAY[p_winner_id::text], to_jsonb((v_result->>'balance_after')::bigint));

    FOR v_item IN SELECT value FROM jsonb_array_elements(v_payers) LOOP
      v_user := (v_item->>'user_id')::uuid;
      v_owed := (v_item->>'owed_cents')::integer;
      v_charged := (v_item->>'charged_cents')::integer;
      IF v_charged > 0 THEN
        v_result := public.process_ledger_entry(v_user, v_charged, 'bet', 'debit', p_game_id, v_table,
          'Banda (pique reiniciado)', v_prefix || 'banda:debit', p_winner_id, NULL,
          jsonb_build_object('operation_id', p_operation_id, 'round_no', p_round_no, 'reason', 'banda',
            'owed_cents', v_owed, 'charged_cents', v_charged));
        IF v_result ? 'error' OR COALESCE((v_result->>'idempotent')::boolean, false) THEN
          IF v_result->>'error' = 'Saldo insuficiente' THEN
            RAISE EXCEPTION 'insufficient:%', v_user USING ERRCODE = 'P0002';
          END IF;
          RAISE EXCEPTION 'ledger:%', COALESCE(v_result->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
        END IF;
        v_balances := jsonb_set(v_balances, ARRAY[v_user::text], to_jsonb((v_result->>'balance_after')::bigint));
      END IF;
      IF v_charged < v_owed THEN
        INSERT INTO public.pique_banda_debts(operation_id, game_id, round_no, payer_id, creditor_id, owed_cents, charged_cents, pending_cents)
        VALUES (p_operation_id, p_game_id, p_round_no, v_user, p_winner_id, v_owed, v_charged, v_owed - v_charged);
      END IF;
    END LOOP;

    IF v_banda > 0 THEN
      -- Crédito íntegro: la banda no lleva comisión.
      v_result := public.process_ledger_entry(p_winner_id, v_banda::integer, 'win', 'credit', p_game_id, v_table,
        'Banda ganada (pique reiniciado)', v_prefix || 'banda:credit', NULL, NULL,
        jsonb_build_object('operation_id', p_operation_id, 'round_no', p_round_no, 'reason', 'banda_payout', 'rake', 0));
      IF v_result ? 'error' OR COALESCE((v_result->>'idempotent')::boolean, false) THEN
        RAISE EXCEPTION 'ledger:%', COALESCE(v_result->>'error', 'referencia ya usada') USING ERRCODE = 'P0001';
      END IF;
      v_balances := jsonb_set(v_balances, ARRAY[p_winner_id::text], to_jsonb((v_result->>'balance_after')::bigint));
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'insufficient_balance', 'error', 'Saldo insuficiente en el ledger', 'detail', SQLERRM);
    WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE;
      RETURN jsonb_build_object('success', false, 'error_code', 'ledger_rejected', 'error', 'El ledger rechazó la liquidación', 'sqlstate', v_code);
  END;

  RETURN jsonb_build_object('success', true, 'idempotent', false, 'operation_id', p_operation_id,
    'refund_cents', p_refund_cents, 'banda_total_cents', v_banda, 'pending_total_cents', v_pending,
    'balances', v_balances);
END $$;

REVOKE ALL ON FUNCTION public.settle_pique_restart(uuid, uuid, integer, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_pique_restart(uuid, uuid, integer, uuid, integer, jsonb, jsonb) TO service_role;
