-- Liquidación de banda exclusivamente en ledger: no coordina chips ni recovery.
-- La firma y sus privilegios existentes se conservan con CREATE OR REPLACE.
-- Riesgo pendiente: expire_game_recovery_incident toma locks de usuarios en el
-- orden de p_refunds, no en este orden global. Transacciones concurrentes con
-- varios usuarios pueden entrar en deadlock; PostgreSQL aborta una de ellas.
-- Unificar el protocolo y coordinar recovery requiere otro cambio independiente.
CREATE OR REPLACE FUNCTION public.transfer_pique_banda(
  p_transfer_id uuid, p_winner_id uuid, p_losers jsonb,
  p_game_id uuid DEFAULT NULL, p_metadata jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_item jsonb;
  v_user uuid;
  v_amount integer;
  v_total bigint := 0;
  v_losers jsonb := '[]'::jsonb;
  v_payload jsonb;
  v_prefix text;
  v_existing record;
  v_result jsonb;
  v_winner_result jsonb;
  v_last_balance bigint;
  v_wallet_balance bigint;
  v_sum numeric;
  v_invalid boolean;
  v_has_ledger boolean;
  v_has_wallet boolean;
BEGIN
  IF p_transfer_id IS NULL OR p_winner_id IS NULL OR p_losers IS NULL
     OR jsonb_typeof(p_losers) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('error', 'Datos de banda inválidos');
  END IF;
  IF jsonb_array_length(p_losers) = 0 THEN
    RETURN jsonb_build_object('error', 'Datos de banda inválidos');
  END IF;

  BEGIN
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_losers) LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR jsonb_typeof(v_item->'user_id') IS DISTINCT FROM 'string'
         OR jsonb_typeof(v_item->'amount_cents') IS DISTINCT FROM 'number'
         OR v_item - 'user_id' - 'amount_cents' <> '{}'::jsonb
         OR (v_item->>'amount_cents') !~ '^[0-9]+$' THEN
        RETURN jsonb_build_object('error', 'Perdedor de banda inválido');
      END IF;
      v_user := (v_item->>'user_id')::uuid;
      v_amount := (v_item->>'amount_cents')::integer;
      IF v_user IS NULL OR v_user = p_winner_id OR v_amount <= 0
         OR EXISTS (SELECT FROM jsonb_array_elements(v_losers) x WHERE (x->>'user_id')::uuid = v_user) THEN
        RETURN jsonb_build_object('error', 'Perdedor de banda inválido o duplicado');
      END IF;
      v_total := v_total + v_amount;
      IF v_total > 2147483647 THEN RETURN jsonb_build_object('error', 'Banda excede el máximo'); END IF;
      v_losers := v_losers || jsonb_build_array(jsonb_build_object('user_id', v_user, 'amount_cents', v_amount));
    END LOOP;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('error', 'Perdedor de banda inválido');
  END;
  SELECT jsonb_agg(x ORDER BY x->>'user_id') INTO v_losers FROM jsonb_array_elements(v_losers) x;
  v_payload := jsonb_build_object('winner_id', p_winner_id, 'losers', v_losers, 'game_id', p_game_id, 'metadata', p_metadata);
  v_prefix := 'banda-transfer-' || p_transfer_id::text;

  -- Namespace separado de los locks bigint usados por process_ledger_entry.
  PERFORM pg_advisory_xact_lock(hashtext('banda-transfer'), hashtext(p_transfer_id::text));
  SELECT metadata, balance_after_cents INTO v_existing FROM public.ledger
    WHERE reference_id = v_prefix || '-winner' LIMIT 1;
  IF FOUND THEN
    IF v_existing.metadata->'banda_payload' IS DISTINCT FROM v_payload THEN
      RETURN jsonb_build_object('error', 'La referencia ya pertenece a otra operación');
    END IF;
    RETURN jsonb_build_object('success', true, 'idempotent', true, 'total_banda', v_total,
      'payout', v_total, 'rake', 0, 'winner_balance_after', v_existing.balance_after_cents);
  END IF;
  -- Rechazar operaciones históricas parciales, nunca repararlas implícitamente.
  IF EXISTS (SELECT FROM public.ledger WHERE left(reference_id, length(v_prefix) + 1) = v_prefix || '-') THEN
    RETURN jsonb_build_object('error', 'La referencia ya pertenece a otra operación');
  END IF;

  -- Todos los participantes en el mismo orden global y con el mismo protocolo
  -- que process_ledger_entry, incluso cuando intercambian ganador/perdedor.
  FOR v_user IN
    SELECT id FROM (SELECT p_winner_id AS id UNION SELECT (x->>'user_id')::uuid FROM jsonb_array_elements(v_losers) x) users ORDER BY id
  LOOP
    PERFORM pg_advisory_xact_lock(('x' || left(replace(v_user::text, '-', ''), 16))::bit(64)::bigint);
  END LOOP;

  -- La banda histórica dejaba balance_after NULL; process_ledger_entry lo
  -- trataría como cero. No inferir ni reparar: comprobar bajo el lock común.
  FOR v_user IN
    SELECT id FROM (SELECT p_winner_id AS id UNION SELECT (x->>'user_id')::uuid FROM jsonb_array_elements(v_losers) x) users ORDER BY id
  LOOP
    SELECT balance_after_cents INTO v_last_balance FROM public.ledger
      WHERE user_id = v_user ORDER BY sequence DESC LIMIT 1;
    v_has_ledger := FOUND;
    SELECT balance_cents INTO v_wallet_balance FROM public.wallets WHERE user_id = v_user;
    v_has_wallet := FOUND;
    SELECT COALESCE(sum(CASE direction WHEN 'credit' THEN amount_cents::numeric
                          WHEN 'debit' THEN -amount_cents::numeric END), 0),
           COALESCE(bool_or(direction IS NULL OR direction NOT IN ('credit', 'debit')
                    OR amount_cents IS NULL OR amount_cents <= 0), false)
      INTO v_sum, v_invalid FROM public.ledger WHERE user_id = v_user;
    IF v_invalid OR v_sum < 0 OR (v_has_ledger AND (v_last_balance IS NULL OR NOT v_has_wallet
          OR v_wallet_balance IS NULL OR v_last_balance <> v_wallet_balance OR v_last_balance <> v_sum))
       OR (NOT v_has_ledger AND v_has_wallet AND v_wallet_balance IS DISTINCT FROM 0) THEN
      RETURN jsonb_build_object('error', 'Saldo de ledger no verificable', 'user_id', v_user);
    END IF;
  END LOOP;

  -- Subtransacción: un error devuelto por cualquier entrada revierte todas las anteriores.
  BEGIN
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_losers) LOOP
      v_user := (v_item->>'user_id')::uuid;
      v_result := public.process_ledger_entry(
        p_user_id := v_user, p_amount_cents := (v_item->>'amount_cents')::integer,
        p_type := 'bet', p_direction := 'debit', p_game_id := p_game_id,
        p_description := 'Banda (pique reiniciado)', p_reference_id := v_prefix || '-loser-' || v_user::text,
        p_metadata := jsonb_build_object('transfer_id', p_transfer_id, 'reason', 'banda', 'phase', 'PIQUE'));
      IF v_result ? 'error' THEN RAISE EXCEPTION '%', v_result->>'error' USING ERRCODE = 'P0001'; END IF;
      IF COALESCE((v_result->>'idempotent')::boolean, false) THEN RAISE EXCEPTION 'Referencia parcial de banda' USING ERRCODE = 'P0001'; END IF;
    END LOOP;
    v_winner_result := public.process_ledger_entry(
      p_user_id := p_winner_id, p_amount_cents := v_total::integer,
      p_type := 'win', p_direction := 'credit', p_game_id := p_game_id,
      p_description := 'Banda ganada (pique reiniciado)', p_reference_id := v_prefix || '-winner',
      p_metadata := jsonb_build_object('transfer_id', p_transfer_id, 'reason', 'banda_payout', 'phase', 'PIQUE',
        'total_banda', v_total, 'rake', 0, 'banda_payload', v_payload));
    IF v_winner_result ? 'error' OR COALESCE((v_winner_result->>'idempotent')::boolean, false) THEN
      RAISE EXCEPTION 'No se pudo acreditar banda: %', v_winner_result USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    RETURN jsonb_build_object('error', SQLERRM);
  END;
  RETURN jsonb_build_object('success', true, 'idempotent', false, 'total_banda', v_total,
    'payout', v_total, 'rake', 0, 'winner_balance_after', (v_winner_result->>'balance_after')::bigint);
END;
$$;
