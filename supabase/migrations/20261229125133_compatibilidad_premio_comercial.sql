-- Solo edición comercial. Beta 1 mantiene esta firma sin permiso de ejecución.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'La firma histórica de premios no se habilita en Beta 1';
  END IF;
END $$;

-- Conservar los tres campos de respuesta para clientes anteriores. Un pago
-- histórico se guardaba en un asiento neto con la partida como referencia.
CREATE OR REPLACE FUNCTION public.award_pot(
  p_winner_id uuid, p_payout_cents bigint, p_rake_cents bigint, p_game_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  gross numeric:=p_payout_cents::numeric+p_rake_cents;
  historical record;
  receipt jsonb;
  conflict constant jsonb:='{"error":"El comprobante histórico requiere revisión."}';
BEGIN
  IF p_winner_id IS NULL OR p_game_id IS NULL OR (p_payout_cents>0 AND p_rake_cents>=0) IS NOT TRUE THEN
    RETURN jsonb_build_object('error','Datos de premio inválidos');
  END IF;
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'El premio requiere una lectura actualizada' USING ERRCODE='55000';
  END IF;
  PERFORM pg_advisory_xact_lock(('x'||left(replace(p_winner_id::text,'-',''),16))::bit(64)::bigint);
  PERFORM pg_advisory_xact_lock(hashtext('award_pot'),hashtext(p_game_id::text));
  PERFORM 1 FROM public.games WHERE id=p_game_id FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=p_game_id)
     OR EXISTS (SELECT FROM public.game_hand_cancellations WHERE game_id=p_game_id) THEN
    RETURN jsonb_build_object('error','Partida no disponible para el escritor sin fence');
  END IF;

  SELECT count(*) OVER () AS matches,l.id,l.user_id,l.game_id,l.type,l.direction,l.status,
         l.amount_cents,l.balance_after_cents,l.metadata INTO historical
    FROM public.ledger l WHERE l.reference_id=p_game_id::text;
  IF FOUND THEN
    IF (historical.matches=1 AND historical.user_id=p_winner_id
      AND (historical.game_id=p_game_id OR historical.game_id IS NULL)
      AND historical.type='win' AND historical.direction='credit' AND historical.status='completed'
      AND historical.amount_cents=p_payout_cents AND historical.balance_after_cents>=p_payout_cents
      AND historical.metadata=jsonb_build_object('game_id',p_game_id,'rake_cents',p_rake_cents,'gross_pot',gross)
      AND NOT EXISTS (SELECT FROM public.ledger WHERE game_id=p_game_id
        AND type IN ('win','rake') AND id<>historical.id)) IS NOT TRUE THEN
      RETURN conflict;
    END IF;
    RETURN jsonb_build_object('success',true,'ledger_id',historical.id,
      'new_balance_cents',historical.balance_after_cents);
  END IF;

  -- No truncar importes antiguos al convertirlos al contrato del motor.
  IF gross>2147483647 OR NOT EXISTS (SELECT FROM public.wallets WHERE user_id=p_winner_id) THEN
    RETURN conflict;
  END IF;
  receipt:=public.award_pot(p_winner_id,p_payout_cents::integer,p_rake_cents::integer,p_game_id,
    NULL,jsonb_build_object('operation_id',p_game_id));
  IF receipt->>'success' IS DISTINCT FROM 'true' THEN RETURN receipt; END IF;
  RETURN jsonb_build_object('success',true,'ledger_id',receipt#>'{win_result,ledger_id}',
    'new_balance_cents',receipt->'balance_after');
EXCEPTION WHEN SQLSTATE '55000' THEN
  RETURN jsonb_build_object('error','Partida no disponible para el escritor sin fence');
END $$;
REVOKE ALL ON FUNCTION public.award_pot(uuid,bigint,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.award_pot(uuid,bigint,bigint,uuid) TO service_role;
COMMIT;
