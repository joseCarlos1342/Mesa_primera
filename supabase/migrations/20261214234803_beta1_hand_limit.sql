-- Solo beta1-demo. Una mano conserva el mismo game_id al cambiar de fase,
-- reiniciar el pique o recuperar la sala. Un premio o devolución no abre cupo.
BEGIN;

CREATE FUNCTION public.beta_hand_committed(p_player uuid, p_game uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT sum(amount_cents) FROM public.ledger
      WHERE user_id=p_player AND game_id=p_game AND type='bet' AND direction='debit'),0)
    + coalesce((SELECT sum(d.pending_cents) FROM public.pique_banda_debts d
      WHERE d.payer_id=p_player AND d.game_id=p_game
        AND NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id=d.id)),0);
$$;
REVOKE ALL ON FUNCTION public.beta_hand_committed(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.beta_guard_hand_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid;
  amount bigint;
BEGIN
  IF TG_TABLE_NAME='ledger' THEN
    player:=NEW.user_id;
    amount:=NEW.amount_cents;
  ELSE
    -- La parte cobrada de la banda ya se asentó antes de crear la deuda.
    player:=NEW.payer_id;
    amount:=NEW.pending_cents;
  END IF;
  IF player IS NULL OR NEW.game_id IS NULL OR amount<=0 THEN
    RAISE EXCEPTION 'Aporte de Beta 1 no verificable' USING ERRCODE='23514';
  END IF;

  -- Misma clave que process_ledger_entry y settle_pique_restart. La suma se
  -- consulta en una sentencia distinta después de obtener el bloqueo.
  PERFORM pg_advisory_xact_lock(('x'||left(replace(player::text,'-',''),16))::bit(64)::bigint);
  IF TG_TABLE_NAME='ledger' THEN
    -- El cobro sustituye una reserva, solo por su importe y referencia exactos.
    -- El trigger diferido exige el recibo de cobro en la misma transacción.
    IF NEW.reference_id LIKE 'pique-debt:%' AND EXISTS (
      SELECT FROM public.pique_banda_debts d
      WHERE d.payer_id=player AND d.game_id=NEW.game_id AND d.pending_cents=amount
        AND NEW.reference_id='pique-debt:'||d.id||':debit'
        AND NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c WHERE c.debt_id=d.id))
    THEN amount:=0; END IF;
  END IF;
  IF public.beta_hand_committed(player,NEW.game_id)+amount>10000000 THEN
    RAISE EXCEPTION 'Límite de 100.000 fichas por mano alcanzado' USING ERRCODE='P3401';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_hand_limit() FROM PUBLIC, anon, authenticated, service_role;
-- Los reintentos idénticos devuelven el recibo original antes de intentar insertar.
CREATE TRIGGER guard_user_hand_limit BEFORE INSERT ON public.ledger
  FOR EACH ROW WHEN (NEW.type='bet' AND NEW.direction='debit') EXECUTE FUNCTION public.beta_guard_hand_limit();
CREATE TRIGGER guard_pending_hand_limit BEFORE INSERT ON public.pique_banda_debts
  FOR EACH ROW EXECUTE FUNCTION public.beta_guard_hand_limit();

CREATE FUNCTION public.beta_guard_debt_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.pique_banda_debt_collections c
    WHERE c.debit_ledger_id=NEW.id AND c.payer_id=NEW.user_id AND c.amount_cents=NEW.amount_cents
      AND NEW.reference_id='pique-debt:'||c.debt_id||':debit')
  THEN RAISE EXCEPTION 'Cobro sin recibo de banda' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_debt_receipt() FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER guard_beta_debt_receipt AFTER INSERT ON public.ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.type='bet' AND NEW.direction='debit' AND NEW.reference_id LIKE 'pique-debt:%')
  EXECUTE FUNCTION public.beta_guard_debt_receipt();

-- Mantener las comprobaciones de la RPC de campaña y su contrato de rechazo
-- confirmado. Una excepción diferente sigue propagándose para revisión.
CREATE OR REPLACE FUNCTION public.process_ledger_entry(
  p_user_id uuid, p_amount_cents integer, p_type text, p_direction text,
  p_game_id uuid DEFAULT NULL, p_table_id uuid DEFAULT NULL, p_description text DEFAULT NULL,
  p_reference_id text DEFAULT NULL, p_counterpart_id uuid DEFAULT NULL,
  p_approved_by uuid DEFAULT NULL, p_metadata jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_game_id IS NULL OR nullif(btrim(p_reference_id),'') IS NULL
     OR p_reference_id LIKE 'beta1:%'
     OR ((p_type IN ('bet','rake') AND p_direction='debit')
      OR (p_type IN ('win','refund') AND p_direction='credit')) IS NOT TRUE
     OR NOT EXISTS (SELECT FROM public.ledger WHERE user_id=p_user_id AND type='demo_welcome')
  THEN RAISE EXCEPTION 'Movimiento ajeno al juego de Beta 1' USING ERRCODE='42501'; END IF;
  RETURN public.beta_post_internal(p_user_id,p_amount_cents,p_type,p_direction,p_game_id,p_table_id,
    p_description,p_reference_id,p_counterpart_id,p_approved_by,p_metadata);
EXCEPTION WHEN SQLSTATE 'P3401' THEN
  RETURN jsonb_build_object('error_code','beta_hand_limit','error',SQLERRM);
END $$;
REVOKE ALL ON FUNCTION public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)
  TO service_role;

-- La contribución neta al pozo se sigue verificando con la RPC anterior.
-- Las capturas de la beta permiten comprobar además lo comprometido en bruto.
ALTER FUNCTION public.verify_game_recovery_financials(uuid,jsonb) RENAME TO beta_verify_net_contributions;
REVOKE ALL ON FUNCTION public.beta_verify_net_contributions(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.verify_game_recovery_financials(p_game_id uuid, p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  item jsonb;
  net jsonb;
  result jsonb;
BEGIN
  IF jsonb_typeof(p_expected->'players') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_expected->'pot_cents') IS DISTINCT FROM 'number' THEN
    RETURN jsonb_build_object('verified',false,'error_code','invalid_payload');
  END IF;
  -- Los campos ausentes no deben convertirse en NULL y saltarse una comparación.
  IF EXISTS (SELECT FROM jsonb_array_elements(p_expected->'players') x
    WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
      OR jsonb_typeof(x->'user_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(x->'chips') IS DISTINCT FROM 'number'
      OR jsonb_typeof(x->'contributed_cents') IS DISTINCT FROM 'number') THEN
    RETURN jsonb_build_object('verified',false,'error_code','invalid_payload');
  END IF;
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(p_expected->'players') x WHERE x ? 'hand_bet_cents') THEN
    RETURN public.beta_verify_net_contributions(p_game_id,p_expected);
  END IF;
  SELECT jsonb_agg(value-'hand_bet_cents' ORDER BY ordinality) INTO net
    FROM jsonb_array_elements(p_expected->'players') WITH ORDINALITY;
  result:=public.beta_verify_net_contributions(p_game_id,jsonb_set(p_expected,'{players}',net));
  IF result->>'verified' IS DISTINCT FROM 'true' THEN RETURN result; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_expected->'players') LOOP
    IF jsonb_typeof(item->'hand_bet_cents') IS DISTINCT FROM 'number'
      OR (item->>'hand_bet_cents') !~ '^[0-9]{1,8}$'
      OR (item->>'hand_bet_cents')::numeric>10000000
      OR (item->>'hand_bet_cents')::numeric IS DISTINCT FROM
         public.beta_hand_committed((item->>'user_id')::uuid,p_game_id)
    THEN RETURN jsonb_build_object('verified',false,'error_code','hand_limit_mismatch'); END IF;
  END LOOP;
  RETURN result || jsonb_build_object('digest',md5((result->>'digest')||p_expected::text));
END $$;
REVOKE ALL ON FUNCTION public.verify_game_recovery_financials(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_game_recovery_financials(uuid,jsonb) TO service_role;

-- Solo nuevas configuraciones de pique. No modificar mesas históricas ni su entrada.
CREATE FUNCTION public.beta_guard_min_pique()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'El pique no puede superar 100.000 fichas en Beta 1' USING ERRCODE='23514';
END $$;
REVOKE ALL ON FUNCTION public.beta_guard_min_pique() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_beta_min_pique BEFORE INSERT OR UPDATE OF min_pique_cents ON public.tables
  FOR EACH ROW WHEN (NEW.min_pique_cents>10000000) EXECUTE FUNCTION public.beta_guard_min_pique();

COMMIT;
