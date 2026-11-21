-- Evidencia durable para restaurar una mano tras un crash: el snapshot del
-- motor solo se acepta si coincide con el ledger de la partida.
--
-- Comprobaciones (todas sobre datos durables, sin escribir nada):
-- - wallet = último balance_after del ledger, para cada jugador del roster;
-- - fichas del snapshot = wallet (la mesa no tiene dinero fuera del ledger);
-- - aporte en juego de cada jugador = débitos - créditos con game_id, sin contar
--   la banda ('pique:%:banda:%') ni su cobro pendiente ('pique-debt:%'), que se
--   mueven entre jugadores y no están en los pozos;
-- - suma de aportes = pozo + pique del snapshot;
-- - nadie fuera del roster tiene dinero en juego en esa partida.
-- Cualquier diferencia → verified=false con el detalle; el motor pasa a revisión.
-- Rollback lógico: REVOKE EXECUTE a service_role (el motor vuelve a revisión manual).

CREATE FUNCTION public.verify_game_recovery_financials(p_game_id uuid, p_expected jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_players jsonb := '[]'::jsonb;
  v_user uuid;
  v_chips bigint;
  v_expected_contribution bigint;
  v_contribution numeric;
  v_wallet bigint;
  v_last bigint;
  v_last_seq bigint;
  v_pot bigint;
  v_sum bigint := 0;
  v_mismatches jsonb := '[]'::jsonb;
  v_status text;
  v_seqs jsonb := '{}'::jsonb;
BEGIN
  IF p_game_id IS NULL OR p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object'
     OR jsonb_typeof(p_expected->'pot_cents') <> 'number' OR jsonb_typeof(p_expected->'players') <> 'array'
     OR jsonb_array_length(p_expected->'players') = 0 THEN
    RETURN jsonb_build_object('verified', false, 'error_code', 'invalid_payload');
  END IF;
  BEGIN
    v_pot := (p_expected->>'pot_cents')::bigint;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_expected->'players') LOOP
      IF jsonb_typeof(v_item) <> 'object' OR v_item - 'user_id' - 'chips' - 'contributed_cents' <> '{}'::jsonb
         OR jsonb_typeof(v_item->'chips') <> 'number' OR jsonb_typeof(v_item->'contributed_cents') <> 'number' THEN
        RETURN jsonb_build_object('verified', false, 'error_code', 'invalid_payload');
      END IF;
      v_user := (v_item->>'user_id')::uuid;
      IF EXISTS (SELECT FROM jsonb_array_elements(v_players) x WHERE (x->>'user_id')::uuid = v_user) THEN
        RETURN jsonb_build_object('verified', false, 'error_code', 'invalid_payload');
      END IF;
      v_players := v_players || jsonb_build_array(v_item);
    END LOOP;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('verified', false, 'error_code', 'invalid_payload');
  END;
  IF v_pot < 0 THEN RETURN jsonb_build_object('verified', false, 'error_code', 'invalid_payload'); END IF;

  SELECT status INTO v_status FROM public.games WHERE id = p_game_id;
  IF NOT FOUND OR v_status NOT IN ('waiting', 'in_progress') THEN
    RETURN jsonb_build_object('verified', false, 'error_code', 'game_not_open');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_players) ORDER BY value->>'user_id' LOOP
    v_user := (v_item->>'user_id')::uuid;
    v_chips := (v_item->>'chips')::bigint;
    v_expected_contribution := (v_item->>'contributed_cents')::bigint;
    SELECT balance_cents INTO v_wallet FROM public.wallets WHERE user_id = v_user;
    SELECT balance_after_cents, sequence INTO v_last, v_last_seq FROM public.ledger WHERE user_id = v_user ORDER BY sequence DESC LIMIT 1;
    v_seqs := jsonb_set(v_seqs, ARRAY[v_user::text], to_jsonb(COALESCE(v_last_seq, 0)));
    IF v_wallet IS NULL OR v_last IS NULL OR v_wallet <> v_last THEN
      v_mismatches := v_mismatches || jsonb_build_array(jsonb_build_object('user_id', v_user, 'reason', 'wallet_ledger_mismatch'));
    ELSIF v_chips <> v_wallet THEN
      v_mismatches := v_mismatches || jsonb_build_array(jsonb_build_object('user_id', v_user, 'reason', 'chips_mismatch',
        'snapshot', v_chips, 'wallet', v_wallet));
    END IF;
    SELECT COALESCE(sum(CASE direction WHEN 'debit' THEN amount_cents::numeric ELSE -amount_cents::numeric END), 0)
      INTO v_contribution FROM public.ledger
      WHERE user_id = v_user AND game_id = p_game_id AND status = 'completed'
        AND COALESCE(reference_id, '') NOT LIKE 'pique:%:banda:%'
        AND COALESCE(reference_id, '') NOT LIKE 'pique-debt:%';
    IF v_contribution <> v_expected_contribution THEN
      v_mismatches := v_mismatches || jsonb_build_array(jsonb_build_object('user_id', v_user, 'reason', 'contribution_mismatch',
        'snapshot', v_expected_contribution, 'ledger', v_contribution));
    END IF;
    v_sum := v_sum + v_expected_contribution;
  END LOOP;

  IF v_sum <> v_pot THEN
    v_mismatches := v_mismatches || jsonb_build_array(jsonb_build_object('reason', 'pot_mismatch', 'pot', v_pot, 'contributions', v_sum));
  END IF;
  FOR v_user, v_contribution IN
    SELECT user_id, sum(CASE direction WHEN 'debit' THEN amount_cents::numeric ELSE -amount_cents::numeric END)
    FROM public.ledger
    WHERE game_id = p_game_id AND status = 'completed'
      AND COALESCE(reference_id, '') NOT LIKE 'pique:%:banda:%'
      AND COALESCE(reference_id, '') NOT LIKE 'pique-debt:%'
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(v_players) x WHERE (x->>'user_id')::uuid = user_id)
    GROUP BY user_id
  LOOP
    IF v_contribution <> 0 THEN
      v_mismatches := v_mismatches || jsonb_build_array(jsonb_build_object('user_id', v_user, 'reason', 'unlisted_contribution', 'ledger', v_contribution));
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'verified', jsonb_array_length(v_mismatches) = 0,
    'mismatches', v_mismatches,
    -- Identifica la versión exacta del ledger verificada (último movimiento por jugador).
    'digest', md5(jsonb_build_object('game_id', p_game_id, 'expected', p_expected, 'ledger_sequences', v_seqs)::text)
  );
END $$;

REVOKE ALL ON FUNCTION public.verify_game_recovery_financials(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_game_recovery_financials(uuid, jsonb) TO service_role;
