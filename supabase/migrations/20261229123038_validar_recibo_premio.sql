-- La misma referencia de una mano identifica un solo premio. Una confirmación
-- perdida se puede repetir. Un recibo parcial exige revisión, nunca otro asiento.
BEGIN;
CREATE OR REPLACE FUNCTION public.award_pot(
  p_winner_id uuid, p_payout integer, p_rake integer, p_game_id uuid,
  p_table_id uuid DEFAULT NULL, p_pot_details jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  operation text:=coalesce(p_pot_details->>'operation_id',p_game_id::text||'-'||p_winner_id::text);
  prize_ref text:='pot-win-'||operation;
  fee_ref text:='rake-'||operation;
  gross integer;
  prior_refs text[];
  expected_refs text[];
  valid boolean;
  after_prize bigint;
  before_fee bigint;
  prize jsonb;
  fee jsonb;
  conflict constant jsonb:='{"error":"Recibo de premio inconsistente. Se requiere revisión.","error_code":"pot_receipt_conflict"}';
BEGIN
  IF p_game_id IS NULL THEN
    RAISE EXCEPTION 'Falta la partida del premio' USING ERRCODE='55000';
  END IF;
  IF p_winner_id IS NULL OR (p_payout>0 AND p_rake>=0) IS NOT TRUE THEN
    RETURN jsonb_build_object('error','La liquidación debe tener importes válidos');
  END IF;
  IF nullif(btrim(operation),'') IS NULL OR (p_pot_details IS NOT NULL AND
      (jsonb_typeof(p_pot_details)<>'object' OR
       (p_pot_details ? 'operation_id' AND jsonb_typeof(p_pot_details->'operation_id')<>'string'))) THEN
    RETURN jsonb_build_object('error','Referencia de premio inválida');
  END IF;
  gross:=p_payout+p_rake;
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'El premio requiere una lectura actualizada' USING ERRCODE='55000';
  END IF;

  -- Primero el usuario, como en process_ledger_entry. Serializar la partida
  -- incluso si cambian tanto el destinatario como el formato de la referencia.
  PERFORM pg_advisory_xact_lock(('x'||left(replace(p_winner_id::text,'-',''),16))::bit(64)::bigint);
  PERFORM pg_advisory_xact_lock(hashtext('award_pot'),hashtext(p_game_id::text));

  -- Consultar después de esperar. La secuencia ordena el par incluso si los dos
  -- movimientos tienen la misma fecha. Un reintento puede llegar muchas manos después.
  expected_refs:=ARRAY[prize_ref];
  IF p_rake>0 THEN expected_refs:=array_append(expected_refs,fee_ref); END IF;
  SELECT array_agg(l.reference_id ORDER BY l.sequence),
    bool_and((l.user_id=p_winner_id AND l.game_id=p_game_id AND l.status='completed'
      AND l.counterpart_id IS NULL AND l.approved_by IS NULL
      AND l.balance_before_cents>=0 AND l.balance_after_cents>=0
      AND l.balance_after_cents::numeric-l.balance_before_cents=
        CASE WHEN l.reference_id=prize_ref THEN gross ELSE -p_rake END) IS TRUE),
    max(l.balance_after_cents) FILTER (WHERE l.reference_id=prize_ref),
    max(l.balance_before_cents) FILTER (WHERE l.reference_id=fee_ref)
  INTO prior_refs,valid,after_prize,before_fee
  FROM public.ledger l
  WHERE l.reference_id IN (prize_ref,fee_ref) AND (l.user_id=p_winner_id OR l.game_id=p_game_id);

  IF prior_refs IS NOT NULL AND (prior_refs<>expected_refs OR NOT valid
      OR (p_rake>0 AND after_prize IS DISTINCT FROM before_fee)) THEN
    RETURN conflict;
  END IF;

  -- La firma anterior liquida toda la mano. Al reintentar, comprobar también
  -- que el abono no conviva con otro formato de premio de la misma partida.
  -- El abono neto histórico podía no tener game_id. El adaptador moderno usa
  -- la partida como operación y su propio par de asientos sí es reutilizable.
  IF EXISTS (SELECT FROM public.ledger WHERE reference_id=p_game_id::text AND type='win')
     OR EXISTS (SELECT FROM public.ledger WHERE game_id=p_game_id AND type IN ('win','rake')
       AND (operation=p_game_id::text OR reference_id IN ('pot-win-'||p_game_id,'rake-'||p_game_id))
       AND reference_id IS DISTINCT FROM prize_ref AND reference_id IS DISTINCT FROM fee_ref) THEN
    RETURN conflict;
  END IF;

  IF prior_refs IS NULL THEN
    -- Esperar al cierre concurrente antes de autorizar un pago nuevo. El recibo
    -- de una mano ya liquidada continúa disponible sin escribir nada.
    PERFORM 1 FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'La mano no admite nuevos movimientos' USING ERRCODE='55000';
    END IF;
  END IF;

  -- process_ledger_entry contrasta también importe, dirección, tipo, mesa,
  -- descripción y metadatos antes de devolver un asiento ya confirmado.
  prize:=public.process_ledger_entry(
    p_user_id=>p_winner_id, p_amount_cents=>gross, p_type=>'win', p_direction=>'credit',
    p_game_id=>p_game_id, p_table_id=>p_table_id, p_description=>'Ganancia bruta de pozo',
    p_reference_id=>prize_ref, p_metadata=>coalesce(p_pot_details,'{}'::jsonb)||jsonb_build_object(
      'settlement_operation_id',operation,'payout_net',p_payout,'payout_gross',gross));
  IF prize ? 'error' THEN RETURN prize; END IF;
  -- Una respuesta incompleta puede llegar después de tocar la billetera.
  -- Abortar la transacción entera también protege los premios sin comisión.
  IF (prize->'success'='true'::jsonb AND prize->>'ledger_id' IS NOT NULL
      AND coalesce(prize->'idempotent','false'::jsonb)=to_jsonb(prior_refs IS NOT NULL)
      AND (prize->>'balance_after')::numeric-(prize->>'balance_before')::numeric=gross) IS NOT TRUE THEN
    RAISE EXCEPTION 'Liquidación sin recibo completo' USING ERRCODE='23514';
  END IF;

  IF p_rake>0 THEN
    fee:=public.process_ledger_entry(
      p_user_id=>p_winner_id, p_amount_cents=>p_rake, p_type=>'rake', p_direction=>'debit',
      p_game_id=>p_game_id, p_table_id=>p_table_id, p_description=>'Comisión de la casa (5%)',
      p_reference_id=>fee_ref, p_metadata=>jsonb_build_object(
        'settlement_operation_id',operation,'commission_pct',0.05));
    IF (fee->'success'='true'::jsonb AND fee->>'ledger_id'<>prize->>'ledger_id'
        AND fee->'idempotent' IS NOT DISTINCT FROM prize->'idempotent'
        AND fee->'balance_before'=prize->'balance_after'
        AND (fee->>'balance_before')::numeric-(fee->>'balance_after')::numeric=p_rake) IS NOT TRUE THEN
      RAISE EXCEPTION 'Liquidación sin recibo completo' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN jsonb_build_object('success',true,'idempotent',prior_refs IS NOT NULL,
    'win_result',prize,'rake_result',coalesce(fee,'{}'::jsonb),
    'balance_after',coalesce(fee->'balance_after',prize->'balance_after'));
END $$;

REVOKE ALL ON FUNCTION public.award_pot(uuid,integer,integer,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.award_pot(uuid,integer,integer,uuid,uuid,jsonb) TO service_role;
COMMIT;
