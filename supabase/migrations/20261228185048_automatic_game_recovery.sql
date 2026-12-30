-- E-008. Las capturas anteriores al protocolo 2 siguen requiriendo revisión.
-- El sello se guarda en la transacción del checkpoint. El permiso de escritura
-- vive solo dentro de la RPC que ha bloqueado y validado la generación.
CREATE TABLE public.game_recovery_authority (
  game_id uuid PRIMARY KEY REFERENCES public.games(id) ON DELETE CASCADE,
  checkpoint_version bigint NOT NULL,
  state_hash text NOT NULL,
  financial_digest text,
  fence bigint NOT NULL DEFAULT 0,
  writer xid8
);
ALTER TABLE public.game_recovery_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.game_recovery_authority FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.recovery_snapshot_digest(c public.game_recovery_checkpoints)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  s jsonb := c.private_state;
  expected jsonb;
  evidence jsonb;
BEGIN
  IF (s->'recoveryProtocol' = '2'::jsonb AND s->'version' = '1'::jsonb
      AND s->'currentGameId' = to_jsonb(c.game_id) AND s->'rosterUserIds' = to_jsonb(c.roster_user_ids)
      AND cardinality(c.roster_user_ids) BETWEEN 2 AND 7
      AND jsonb_array_length(s->'players') = cardinality(c.roster_user_ids)
      AND s#>>'{gameState,phase}' IN ('APUESTA_4_CARTAS','PIQUE','DESCARTE','CANTICOS','DECLARAR_JUEGO','GUERRA','GUERRA_JUEGO','PIQUE_REVEAL')
      AND s#>>'{runtime,pendingPiqueSettlement}' IS NULL AND NOT s ? 'declarationLateral'
      AND c.state_hash ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN RETURN NULL; END IF;

  -- Una distribución iniciada, incluso parcial, impide devolver el pozo.
  IF EXISTS (SELECT FROM public.ledger WHERE game_id=c.game_id AND
    (status IS DISTINCT FROM 'completed' OR NOT (user_id = ANY(c.roster_user_ids))
     OR user_id IS NULL OR (type IN ('win','rake') AND coalesce(reference_id,'') NOT LIKE 'pique:%:banda:%'
       AND coalesce(reference_id,'') NOT LIKE 'pique-debt:%'))) THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
    'pot_cents', (s#>>'{gameState,pot}')::bigint + (s#>>'{gameState,piquePot}')::bigint,
    'players', jsonb_agg(jsonb_build_object(
      'user_id', p#>'{serverState,supabaseUserId}', 'chips', p#>'{publicState,chips}',
      'contributed_cents', (p#>>'{serverState,totalMainBet}')::bigint + coalesce((
        SELECT sum((x->>1)::bigint) FROM jsonb_array_elements(s#>'{runtime,piqueContributions}') x
        WHERE x->>0 = p->>'sessionId'),0)
    ) ORDER BY p#>>'{serverState,supabaseUserId}'))
  INTO expected FROM jsonb_array_elements(s->'players') p
  WHERE (p#>>'{serverState,supabaseUserId}')::uuid = ANY(c.roster_user_ids)
    AND (p#>>'{serverState,totalMainBet}')::bigint >= 0 AND (p#>>'{publicState,chips}')::bigint >= 0;
  IF jsonb_array_length(expected->'players') IS DISTINCT FROM cardinality(c.roster_user_ids) THEN RETURN NULL; END IF;
  evidence := public.verify_game_recovery_financials(c.game_id, expected);
  IF evidence->'verified' = 'true'::jsonb THEN RETURN evidence->>'digest'; END IF;
  RETURN NULL;
EXCEPTION WHEN data_exception THEN RETURN NULL;
END $$;

CREATE FUNCTION public.seal_game_recovery_checkpoint() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.game_recovery_authority(game_id,checkpoint_version,state_hash,financial_digest)
  VALUES (NEW.game_id,NEW.checkpoint_version,NEW.state_hash,public.recovery_snapshot_digest(NEW))
  ON CONFLICT (game_id) DO UPDATE SET checkpoint_version=excluded.checkpoint_version,
    state_hash=excluded.state_hash,financial_digest=excluded.financial_digest;
  RETURN NEW;
END $$;
CREATE TRIGGER seal_game_recovery AFTER INSERT OR UPDATE OF checkpoint_version,private_state,state_hash,room_id,roster_user_ids
  ON public.game_recovery_checkpoints FOR EACH ROW
  WHEN (NEW.private_state->'recoveryProtocol' = '2'::jsonb)
  EXECUTE FUNCTION public.seal_game_recovery_checkpoint();

-- Se conserva el lock que excluye al escritor original al abrir el incidente.
-- Ni la metadata del ledger ni parámetros de sesión pueden otorgar permiso.
CREATE OR REPLACE FUNCTION public.guard_legacy_game_write() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'Escritura sin snapshot vigente' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.games WHERE id=NEW.game_id FOR SHARE;
  IF NOT FOUND OR (EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=NEW.game_id)
    AND NOT EXISTS (SELECT FROM public.game_recovery_authority WHERE game_id=NEW.game_id AND writer=pg_current_xact_id()))
    OR (EXISTS (SELECT FROM public.game_hand_cancellations WHERE game_id=NEW.game_id)
        AND NOT (TG_TABLE_NAME='ledger'
          AND coalesce(to_jsonb(NEW)->'metadata'->>'reason','') IN ('banda_pending','banda_pending_payout'))) THEN
    RAISE EXCEPTION 'Partida no disponible para el escritor sin fence' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

-- La comparación se repite al activar y al vencer. Un reloj de una generación
-- anterior solo puede observar que su versión ya no está pendiente.
CREATE FUNCTION public.check_game_recovery(p_game_id uuid,p_version bigint,p_hash text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  c public.game_recovery_checkpoints%ROWTYPE;
  i public.game_recovery_incidents%ROWTYPE;
  a public.game_recovery_authority%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN 'review'; END IF;
  PERFORM FROM public.games WHERE id=p_game_id AND status='in_progress' FOR SHARE;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR i.status <> 'recovery_pending' THEN RETURN 'inactive'; END IF;
  SELECT * INTO c FROM public.game_recovery_checkpoints WHERE game_id=p_game_id FOR SHARE;
  IF NOT FOUND OR (c.checkpoint_version,c.state_hash) IS DISTINCT FROM (p_version,p_hash) THEN RETURN 'stale'; END IF;
  SELECT * INTO a FROM public.game_recovery_authority WHERE game_id=p_game_id;
  IF NOT FOUND OR i.cause_code <> 'process_restart' OR c.room_id <> i.room_id OR
     (a.checkpoint_version,a.state_hash) IS DISTINCT FROM (p_version,p_hash) OR a.financial_digest IS NULL
     OR a.fence > i.recovery_claim_fence THEN RETURN 'review'; END IF;
  PERFORM FROM public.wallets WHERE user_id=ANY(c.roster_user_ids) ORDER BY user_id FOR SHARE;
  IF public.recovery_snapshot_digest(c) IS DISTINCT FROM a.financial_digest THEN RETURN 'review'; END IF;
  RETURN 'verified';
END $$;

-- El mismo control de asientos que en la ruta privada. La captura reindexada,
-- el nuevo permiso y la resolución son indivisibles, incluso si se pierde el acuse.
CREATE FUNCTION public.resume_verified_game(p_game_id uuid,p_room_id text,p_owner_id uuid,p_fence bigint,
  p_base_version bigint,p_base_state_hash text,p_state_hash text,p_private_state jsonb,p_roster_user_ids uuid[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result text;
  origin text;
  prior_digest text;
  saved jsonb;
BEGIN
  result:=public.check_game_recovery(p_game_id,p_base_version,p_base_state_hash);
  IF result='inactive' THEN
    RETURN EXISTS (SELECT FROM public.game_recovery_incidents i JOIN public.game_recovery_authority a USING(game_id)
      WHERE i.game_id=p_game_id AND i.status='resumed' AND i.resolution_reason='verified_roster'
        AND i.recovered_room_id=p_room_id AND i.recovered_room_owner_id=p_owner_id AND i.recovered_room_fence=p_fence
        AND i.recovered_room_lease_expires_at>clock_timestamp() AND a.fence=p_fence
        AND a.checkpoint_version=p_base_version+1 AND a.state_hash=p_state_hash);
  END IF;
  IF result <> 'verified' OR p_private_state->'recoveryProtocol' IS DISTINCT FROM '2'::jsonb THEN RETURN false; END IF;
  saved:=public.record_recovery_roster_checkpoint(p_game_id,p_room_id,p_owner_id,p_fence,p_base_version,
    p_state_hash,p_private_state,p_roster_user_ids,p_base_state_hash);
  IF saved->'saved' IS DISTINCT FROM 'true'::jsonb THEN RETURN false; END IF;
  UPDATE public.game_recovery_incidents SET status='resumed',resolution_reason='verified_roster',resolved_at=clock_timestamp(),
    recovery_claim_expires_at=clock_timestamp()+interval '30 seconds',recovered_room_lease_expires_at=clock_timestamp()+interval '30 seconds'
    WHERE game_id=p_game_id AND status='recovery_pending' AND recovery_deadline_at>clock_timestamp()
      AND recovered_room_lease_expires_at>clock_timestamp() AND recovery_claim_expires_at>clock_timestamp()
    RETURNING room_id INTO origin;
  IF NOT FOUND THEN RAISE EXCEPTION 'Venció el permiso del roster'; END IF;
  UPDATE public.game_recovery_authority SET fence=p_fence,writer=pg_current_xact_id()
    WHERE game_id=p_game_id AND fence<p_fence RETURNING financial_digest INTO prior_digest;
  IF NOT FOUND THEN RAISE EXCEPTION 'Generación sin permiso'; END IF;
  saved:=public.save_game_recovery_checkpoint(p_game_id,origin,p_base_version+1,p_state_hash,p_private_state,p_roster_user_ids);
  UPDATE public.game_recovery_authority SET writer=NULL WHERE game_id=p_game_id AND financial_digest=prior_digest;
  IF NOT FOUND OR saved->'saved' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Captura reindexada sin confirmar'; END IF;
  RETURN true;
END $$;

-- Las únicas operaciones económicas admitidas son las mismas RPC del motor.
-- Se serializan con un relevo, la expiración y el cierre de la mano.
CREATE FUNCTION public.write_recovered_game(p_game_id uuid,p_room_id text,p_owner_id uuid,p_fence bigint,
  p_operation text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  i public.game_recovery_incidents%ROWTYPE;
  result jsonb;
  roster uuid[];
  already_finished boolean;
  denied constant jsonb := '{"error":"recovery_fenced"}';
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN denied; END IF;
  -- El cierre cambia el estado de la partida. Reservar ese bloqueo antes
  -- del incidente evita una promoción de SHARE con otro escritor en espera.
  SELECT status='finished' INTO already_finished FROM public.games WHERE id=p_game_id
    AND (status='in_progress' OR (p_operation='finish' AND status='finished')) FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT * INTO i FROM public.game_recovery_incidents
    WHERE game_id=p_game_id AND status='resumed' AND resolution_reason='verified_roster'
      AND recovered_room_id=p_room_id AND recovered_room_owner_id=p_owner_id AND recovered_room_fence=p_fence
      AND recovery_claim_owner_id=p_owner_id AND recovery_claim_fence=p_fence FOR UPDATE;
  IF NOT FOUND THEN RETURN denied; END IF;
  -- Tras perder el acuse, el titular del cierre solo puede leer su resultado.
  -- La consulta no renueva el permiso ni habilita otra escritura.
  IF already_finished THEN
    IF EXISTS (SELECT FROM public.game_recovery_authority WHERE game_id=p_game_id AND fence=p_fence)
      THEN RETURN '{"finished":true}'::jsonb; END IF;
    RETURN denied;
  END IF;
  IF (i.recovered_room_lease_expires_at>clock_timestamp()
     AND i.recovery_claim_expires_at>clock_timestamp()) IS NOT TRUE THEN RETURN denied; END IF;
  UPDATE public.game_recovery_authority SET writer=pg_current_xact_id() WHERE game_id=p_game_id AND fence=p_fence;
  IF NOT FOUND THEN RETURN denied; END IF;
  SELECT roster_user_ids INTO STRICT roster FROM public.game_recovery_checkpoints WHERE game_id=p_game_id;
  IF p_operation='renew' THEN
    UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=clock_timestamp()+interval '30 seconds',
      recovered_room_lease_expires_at=clock_timestamp()+interval '30 seconds' WHERE game_id=p_game_id;
    result:='{"renewed":true}';
  ELSIF p_operation='finish' THEN
    UPDATE public.games SET status='finished' WHERE id=p_game_id;
    result:='{"finished":true}';
  ELSIF p_operation='save_game_recovery_checkpoint' AND p_payload#>'{p_private_state,recoveryProtocol}'='2'::jsonb
      AND p_payload->'p_roster_user_ids'=to_jsonb(roster) THEN
    result:=public.save_game_recovery_checkpoint(p_game_id,i.room_id,(p_payload->>'p_checkpoint_version')::bigint,
      p_payload->>'p_state_hash',p_payload->'p_private_state',roster);
  ELSIF p_operation='process_ledger_entry' AND
      ((p_payload->>'p_type'='bet' AND p_payload->>'p_direction'='debit')
       OR (p_payload->>'p_type'='refund' AND p_payload->>'p_direction'='credit'))
      AND btrim(p_payload->>'p_reference_id')<>'' AND (p_payload->>'p_user_id')::uuid=ANY(roster) THEN
    result:=public.process_ledger_entry((p_payload->>'p_user_id')::uuid,(p_payload->>'p_amount_cents')::int,
      p_payload->>'p_type',p_payload->>'p_direction',p_game_id,(p_payload->>'p_table_id')::uuid,
      p_payload->>'p_description',p_payload->>'p_reference_id',NULL,NULL,p_payload->'p_metadata');
  ELSIF p_operation='award_pot' AND (p_payload->>'p_winner_id')::uuid=ANY(roster)
      AND btrim(p_payload#>>'{p_pot_details,operation_id}')<>'' THEN
    result:=public.award_pot((p_payload->>'p_winner_id')::uuid,(p_payload->>'p_payout')::int,
      (p_payload->>'p_rake')::int,p_game_id,(p_payload->>'p_table_id')::uuid,p_payload->'p_pot_details');
  ELSIF p_operation='settle_pique_restart' AND (p_payload->>'p_winner_id')::uuid=ANY(roster)
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(p_payload->'p_payers') p WHERE NOT (p->>'user_id')::uuid=ANY(roster)) THEN
    result:=public.settle_pique_restart((p_payload->>'p_operation_id')::uuid,p_game_id,
      (p_payload->>'p_round_no')::int,(p_payload->>'p_winner_id')::uuid,(p_payload->>'p_refund_cents')::int,
      p_payload->'p_payers',p_payload->'p_metadata');
  ELSE
    result:=denied;
  END IF;
  UPDATE public.game_recovery_authority SET writer=NULL WHERE game_id=p_game_id;
  RETURN result;
END $$;

-- Un servidor anterior tampoco puede terminar la partida por la vía REST.
CREATE FUNCTION public.guard_recovery_finish() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT FROM public.game_recovery_incidents i LEFT JOIN public.game_recovery_authority a USING(game_id)
      WHERE i.game_id=NEW.id AND i.status IN ('recovery_pending','resumed')
        AND a.writer IS DISTINCT FROM pg_current_xact_id()) THEN
    RAISE EXCEPTION 'Cierre sin permiso de recuperación' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_recovery_finish BEFORE UPDATE OF status ON public.games FOR EACH ROW
  WHEN (OLD.status='in_progress' AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.guard_recovery_finish();

-- Vuelve a la espera una generación ya reanudada únicamente al perder ambos
-- permisos. Conserva el contador del fence y el identificador original de sala.
CREATE FUNCTION public.reopen_expired_recovered_games() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE affected integer;
BEGIN
  UPDATE public.game_recovery_incidents SET status='recovery_pending',resolution_reason=NULL,resolved_at=NULL,
    detected_at=statement_timestamp(),recovery_deadline_at=statement_timestamp()+interval '120 seconds',
    recovered_room_id=NULL,recovered_room_owner_id=NULL,recovered_room_fence=NULL,
    recovered_room_lease_expires_at=NULL,recovery_claim_owner_id=NULL,recovery_claim_expires_at=NULL,
    recovered_at=NULL,recovery_claimed_at=NULL
    WHERE game_id IN (
      SELECT i.game_id FROM public.game_recovery_incidents i JOIN public.games g ON g.id=i.game_id
      JOIN public.game_recovery_authority a ON a.game_id=i.game_id AND a.fence=i.recovered_room_fence
      WHERE g.status='in_progress' AND i.status='resumed' AND i.resolution_reason='verified_roster'
        AND i.recovered_room_lease_expires_at<=statement_timestamp() AND i.recovery_claim_expires_at<=statement_timestamp()
      ORDER BY i.game_id LIMIT 64 FOR UPDATE OF i SKIP LOCKED);
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected;
END $$;

-- El motor nunca proporciona cantidades ni beneficiarios. El mismo lock que
-- permite reanudar excluye el vencimiento. Todo el lote o ningún crédito.
CREATE FUNCTION public.expire_verified_game(p_game_id uuid,p_version bigint,p_hash text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  checked text;
  i public.game_recovery_incidents%ROWTYPE;
  item record;
  bytes bytea;
  op uuid;
  receipt jsonb;
BEGIN
  -- Dos vencimientos deben esperar en games antes de tomar el incidente.
  -- Con SHARE ambos podrían bloquearse al intentar actualizar el estado.
  PERFORM FROM public.games WHERE id=p_game_id FOR NO KEY UPDATE;
  checked:=public.check_game_recovery(p_game_id,p_version,p_hash);
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  IF i.status <> 'recovery_pending' THEN RETURN i.status; END IF;
  IF checked <> 'verified' THEN RETURN checked; END IF;
  IF i.recovery_deadline_at>clock_timestamp() THEN RETURN 'recovery_pending'; END IF;
  UPDATE public.game_recovery_authority SET writer=pg_current_xact_id() WHERE game_id=p_game_id;
  FOR item IN
    SELECT user_id, sum(CASE direction WHEN 'debit' THEN amount_cents ELSE -amount_cents END) AS amount
    FROM public.ledger WHERE game_id=p_game_id AND status='completed'
      AND coalesce(reference_id,'') NOT LIKE 'pique:%:banda:%' AND coalesce(reference_id,'') NOT LIKE 'pique-debt:%'
    GROUP BY user_id ORDER BY user_id
  LOOP
    IF item.amount=0 THEN CONTINUE; END IF;
    IF item.amount<0 THEN RAISE EXCEPTION 'Aporte negativo'; END IF;
    bytes:=sha256(convert_to('recovery-refund:'||p_game_id::text||':'||item.user_id::text,'UTF8'));
    bytes:=set_byte(bytes,6,(get_byte(bytes,6)&15)|80);
    bytes:=set_byte(bytes,8,(get_byte(bytes,8)&63)|128);
    op:=encode(substr(bytes,1,16),'hex')::uuid;
    receipt:=public.process_ledger_entry(item.user_id,item.amount::int,'refund','credit',p_game_id,NULL,
      'Reembolso por recuperación de partida','recovery-refund-'||op::text,NULL,NULL,
      jsonb_build_object('operation_id',op,'recovery_incident_id',i.id,'reason','recovery_deadline_expired'));
    IF receipt->'success' IS DISTINCT FROM 'true'::jsonb OR receipt->'idempotent'='true'::jsonb
       OR receipt->>'ledger_id' IS NULL THEN RAISE EXCEPTION 'Reembolso sin confirmar'; END IF;
    INSERT INTO public.game_recovery_refunds(incident_id,user_id,amount_cents,operation_id,ledger_id,status,completed_at)
      VALUES (i.id,item.user_id,item.amount,op,(receipt->>'ledger_id')::uuid,'completed',clock_timestamp());
  END LOOP;
  UPDATE public.game_recovery_incidents SET status='cancelled_crash',resolution_reason='recovery_deadline_expired',
    resolved_at=clock_timestamp() WHERE game_id=p_game_id;
  UPDATE public.games SET status='finished' WHERE id=p_game_id;
  UPDATE public.game_recovery_authority SET writer=NULL WHERE game_id=p_game_id;
  RETURN 'cancelled_crash';
END $$;

REVOKE ALL ON FUNCTION public.recovery_snapshot_digest(public.game_recovery_checkpoints),
  public.seal_game_recovery_checkpoint(),public.guard_recovery_finish(),
  public.check_game_recovery(uuid,bigint,text),public.reopen_expired_recovered_games(),
  public.resume_verified_game(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[]),
  public.write_recovered_game(uuid,text,uuid,bigint,text,jsonb),public.expire_verified_game(uuid,bigint,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.check_game_recovery(uuid,bigint,text),public.reopen_expired_recovered_games(),
  public.resume_verified_game(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[]),
  public.write_recovered_game(uuid,text,uuid,bigint,text,jsonb),public.expire_verified_game(uuid,bigint,text)
  TO service_role;

-- El esquema instalado no devolvía la fecha en ninguna de las dos ramas.
-- En un reintento se conserva siempre la fecha original, incluso si ya venció.
CREATE OR REPLACE FUNCTION public.open_game_recovery_incident(
  p_game_id uuid,p_room_id text,p_detected_at timestamptz,p_cause_code text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  i public.game_recovery_incidents%ROWTYPE;
  created boolean;
  detected timestamptz := coalesce(p_detected_at,clock_timestamp());
BEGIN
  IF nullif(btrim(p_room_id),'') IS NULL OR nullif(btrim(p_cause_code),'') IS NULL THEN
    RETURN '{"error":"Datos de incidente incompletos"}'::jsonb;
  END IF;
  INSERT INTO public.game_recovery_incidents(game_id,room_id,detected_at,recovery_deadline_at,cause_code,status)
    VALUES (p_game_id,btrim(p_room_id),detected,detected+interval '120 seconds',btrim(p_cause_code),'recovery_pending')
    ON CONFLICT (game_id) DO NOTHING RETURNING * INTO i;
  created:=FOUND;
  IF NOT created THEN
    SELECT * INTO STRICT i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  END IF;
  RETURN jsonb_build_object('success',true,'status',i.status,'created',created,
    'already_resolved',i.status<>'recovery_pending','recovery_deadline_at',i.recovery_deadline_at);
END $$;
REVOKE ALL ON FUNCTION public.open_game_recovery_incident(uuid,text,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.open_game_recovery_incident(uuid,text,timestamptz,text) TO service_role;

-- La URL puede pertenecer a la sala original o a un relevo previo. Se expone
-- exclusivamente el destino vivo al titular de un asiento de la mano abierta.
CREATE OR REPLACE FUNCTION public.resolve_player_recovery_room(p_original_room_id text)
RETURNS TABLE(status text,recovered_room_id text,recovery_deadline_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT i.status,i.recovered_room_id,i.recovery_deadline_at
  FROM public.game_recovery_incidents i JOIN public.game_recovery_checkpoints c USING(game_id)
  JOIN public.games g ON g.id=i.game_id
  JOIN public.profiles p ON p.id=auth.uid() AND p.role='player'
  WHERE g.status='in_progress' AND p.id=ANY(c.roster_user_ids)
    AND (i.room_id=btrim(p_original_room_id) OR i.recovered_room_id=btrim(p_original_room_id)
      OR EXISTS (SELECT FROM public.game_recovery_roster_checkpoints r
        WHERE r.game_id=i.game_id AND r.room_id=btrim(p_original_room_id)))
    AND i.status IN ('recovery_pending','resumed') AND i.recovered_room_id IS NOT NULL
    AND i.recovered_room_owner_id=i.recovery_claim_owner_id AND i.recovered_room_fence=i.recovery_claim_fence
    AND i.recovered_room_lease_expires_at>statement_timestamp() AND i.recovery_claim_expires_at>statement_timestamp()
  ORDER BY i.detected_at DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.resolve_player_recovery_room(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.resolve_player_recovery_room(text) TO authenticated;

-- El matchmaking público también admite opciones de creación. Antes de
-- restaurar en memoria exigimos la reserva interna, ligada al contenido.
CREATE FUNCTION public.validate_game_recovery_claim(p_game_id uuid,p_version bigint,p_hash text,p_owner_id uuid,p_fence bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF public.check_game_recovery(p_game_id,p_version,p_hash)<>'verified' THEN RETURN false; END IF;
  RETURN EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id=p_game_id
    AND recovery_claim_owner_id=p_owner_id AND recovery_claim_fence=p_fence AND p_fence>0
    AND recovery_claim_expires_at>clock_timestamp() AND recovery_deadline_at>clock_timestamp()
    AND (recovered_room_id IS NULL OR recovered_room_lease_expires_at<=clock_timestamp()));
END $$;
REVOKE ALL ON FUNCTION public.validate_game_recovery_claim(uuid,bigint,text,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.validate_game_recovery_claim(uuid,bigint,text,uuid,bigint) TO service_role;

-- Un proceso que perdió la publicación no puede cambiar a revisión el relevo
-- que otro proceso ya está esperando. La sala reanudada renueva por su propia RPC.
CREATE OR REPLACE FUNCTION public.renew_game_recovery_room_mapping_lease(
  p_game_id uuid,p_recovered_room_id text,p_owner_id uuid,p_claim_fence bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE i public.game_recovery_incidents%ROWTYPE; now_at timestamptz;
BEGIN
  SELECT * INTO i FROM public.game_recovery_incidents WHERE game_id=p_game_id FOR UPDATE;
  IF NOT FOUND OR (i.status,i.recovered_room_id,i.recovered_room_owner_id,i.recovered_room_fence,
      i.recovery_claim_owner_id,i.recovery_claim_fence) IS DISTINCT FROM
      ('recovery_pending'::text,btrim(p_recovered_room_id),p_owner_id,p_claim_fence,p_owner_id,p_claim_fence)
     OR p_owner_id IS NULL OR p_claim_fence IS NULL THEN
    RETURN '{"renewed":false,"inactive":true}'::jsonb;
  END IF;
  now_at:=clock_timestamp();
  IF (i.recovery_deadline_at>now_at AND i.recovery_claim_expires_at>now_at
      AND i.recovered_room_lease_expires_at>now_at) IS NOT TRUE THEN
    RETURN '{"renewed":false,"inactive":true}'::jsonb;
  END IF;
  UPDATE public.game_recovery_incidents SET recovery_claim_expires_at=now_at+interval '30 seconds',
    recovered_room_lease_expires_at=now_at+interval '30 seconds' WHERE game_id=p_game_id;
  RETURN '{"renewed":true}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.renew_game_recovery_room_mapping_lease(uuid,text,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.renew_game_recovery_room_mapping_lease(uuid,text,uuid,bigint) TO service_role;
