-- Transferencias entre jugadores, idempotentes y atómicas.
-- Diseño: docs/finance/transferencias-protocolo.md.
--
-- - public.feature_flags('transfers_enabled') queda APAGADO. Encender:
--     UPDATE public.feature_flags SET allowed_user_ids = ARRAY['<uuid>']::uuid[] WHERE key = 'transfers_enabled';  -- solo pruebas
--     UPDATE public.feature_flags SET enabled = true WHERE key = 'transfers_enabled';                             -- todos
-- - public.player_transfers: un registro por operation_id, solo inserción.
-- - public._transfer_core: núcleo interno (sin EXECUTE para clientes). Débito y
--   crédito en la misma transacción; cualquier fallo es RAISE y no queda nada.
-- - public.transfer_from_wallet: web (authenticated, emisor = auth.uid(), sin asiento).
-- - public.transfer_from_table: motor (service_role, emisor sentado en esa sala).
-- La firma antigua transfer_between_players sigue devolviendo el error explícito.
-- Rollback lógico: dejar el interruptor apagado. No se borra ningún dato.

-- ── Interruptores ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.feature_flags (
  key              TEXT PRIMARY KEY CHECK (key ~ '^[a-z_]{3,60}$'),
  enabled          BOOLEAN NOT NULL DEFAULT false,
  allowed_user_ids UUID[] NOT NULL DEFAULT '{}',
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.feature_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feature_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.feature_flags TO service_role;

INSERT INTO public.feature_flags (key, enabled) VALUES ('transfers_enabled', false)
ON CONFLICT (key) DO NOTHING;

-- ── Registro de transferencias ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.player_transfers (
  operation_id          UUID PRIMARY KEY,
  sender_id             UUID NOT NULL REFERENCES public.profiles(id),
  recipient_id          UUID NOT NULL REFERENCES public.profiles(id),
  amount_cents          BIGINT NOT NULL
    CHECK (amount_cents BETWEEN 100000 AND 50000000 AND amount_cents % 100000 = 0),
  origin                TEXT NOT NULL CHECK (origin IN ('wallet', 'table')),
  room_id               TEXT CHECK (room_id IS NULL OR length(room_id) BETWEEN 1 AND 80),
  shared_table_recently BOOLEAN NOT NULL DEFAULT false,
  debit_ledger_id       UUID NOT NULL,
  credit_ledger_id      UUID NOT NULL,
  sender_balance_after  BIGINT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT player_transfers_distinct_players CHECK (sender_id <> recipient_id),
  CONSTRAINT player_transfers_room_matches_origin CHECK ((origin = 'table') = (room_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS player_transfers_sender_created_idx
  ON public.player_transfers (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS player_transfers_recipient_created_idx
  ON public.player_transfers (recipient_id, created_at DESC);

ALTER TABLE public.player_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_transfers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.player_transfers TO authenticated, service_role;

DROP POLICY IF EXISTS player_transfers_select_own ON public.player_transfers;
CREATE POLICY player_transfers_select_own ON public.player_transfers
  FOR SELECT TO authenticated
  USING (sender_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.player_transfers_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'public.player_transfers es de solo inserción: % no permitido', TG_OP
    USING ERRCODE = '55000';
END
$$;

REVOKE ALL ON FUNCTION public.player_transfers_reject_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS player_transfers_append_only_rows ON public.player_transfers;
CREATE TRIGGER player_transfers_append_only_rows
  BEFORE UPDATE OR DELETE ON public.player_transfers
  FOR EACH ROW EXECUTE FUNCTION public.player_transfers_reject_mutation();

DROP TRIGGER IF EXISTS player_transfers_append_only_truncate ON public.player_transfers;
CREATE TRIGGER player_transfers_append_only_truncate
  BEFORE TRUNCATE ON public.player_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION public.player_transfers_reject_mutation();

-- Señal anticolusión nueva. El CHECK nuevo es un superconjunto del anterior.
ALTER TABLE public.anti_cheat_events DROP CONSTRAINT IF EXISTS anti_cheat_events_signal_type_check;
ALTER TABLE public.anti_cheat_events ADD CONSTRAINT anti_cheat_events_signal_type_check
  CHECK (signal_type = ANY (ARRAY['rate_limit', 'burst', 'out_of_turn', 'invalid_payload',
    'server_override', 'resync_abuse', 'transfer_shared_table']::text[]));

-- ── Núcleo ─────────────────────────────────────────────────────────────────
-- Errores de negocio: RAISE con SQLSTATE P0001 y mensaje para el jugador.
-- Los envoltorios lo convierten en {"error": ...}; el EXCEPTION deshace todo.
CREATE OR REPLACE FUNCTION public._transfer_core(
  p_operation_id UUID,
  p_sender_id    UUID,
  p_recipient_id UUID,
  p_amount_cents BIGINT,
  p_origin       TEXT,
  p_room_id      TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c_max_single  CONSTANT BIGINT := 50000000;   -- $500.000
  c_max_daily   CONSTANT BIGINT := 100000000;  -- $1.000.000 en 24 h
  c_max_count   CONSTANT INT    := 10;         -- transferencias en 24 h
  v_existing    public.player_transfers%ROWTYPE;
  v_flag        public.feature_flags%ROWTYPE;
  v_first       UUID;
  v_second      UUID;
  v_sender      public.profiles%ROWTYPE;
  v_recipient   public.profiles%ROWTYPE;
  v_sum         BIGINT;
  v_count       INT;
  v_shared      BOOLEAN;
  v_meta        JSONB;
  v_debit       JSONB;
  v_credit      JSONB;
BEGIN
  IF p_operation_id IS NULL OR p_sender_id IS NULL OR p_recipient_id IS NULL OR p_amount_cents IS NULL
     OR p_origin NOT IN ('wallet', 'table') THEN
    RAISE EXCEPTION 'Datos de transferencia inválidos' USING ERRCODE = 'P0001';
  END IF;
  IF p_sender_id = p_recipient_id THEN
    RAISE EXCEPTION 'No puedes transferirte a ti mismo' USING ERRCODE = 'P0001';
  END IF;

  -- Orden global fijo (mismo cálculo de clave que process_ledger_entry, que es
  -- reentrante): A→B y B→A simultáneas no se bloquean mutuamente.
  v_first  := LEAST(p_sender_id, p_recipient_id);
  v_second := GREATEST(p_sender_id, p_recipient_id);
  PERFORM pg_advisory_xact_lock(('x' || left(replace(v_first::text, '-', ''), 16))::bit(64)::bigint);
  PERFORM pg_advisory_xact_lock(('x' || left(replace(v_second::text, '-', ''), 16))::bit(64)::bigint);

  -- Idempotencia: un reintento devuelve el recibo original sin escribir.
  SELECT * INTO v_existing FROM public.player_transfers WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF v_existing.sender_id <> p_sender_id OR v_existing.recipient_id <> p_recipient_id
       OR v_existing.amount_cents <> p_amount_cents OR v_existing.origin <> p_origin
       OR v_existing.room_id IS DISTINCT FROM p_room_id THEN
      RAISE EXCEPTION 'La operación ya existe con otros datos' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_recipient FROM public.profiles WHERE id = v_existing.recipient_id;
    RETURN jsonb_build_object(
      'success', true,
      'idempotent', true,
      'operation_id', v_existing.operation_id,
      'amount_cents', v_existing.amount_cents,
      'sender_balance_after', v_existing.sender_balance_after,
      'recipient_id', v_existing.recipient_id,
      'recipient_name', v_recipient.username
    );
  END IF;

  SELECT * INTO v_flag FROM public.feature_flags WHERE key = 'transfers_enabled';
  IF NOT FOUND OR NOT (v_flag.enabled OR p_sender_id = ANY (v_flag.allowed_user_ids)) THEN
    RAISE EXCEPTION 'Transferencias temporalmente deshabilitadas' USING ERRCODE = 'P0001';
  END IF;

  IF p_amount_cents < 100000 OR p_amount_cents % 100000 <> 0 THEN
    RAISE EXCEPTION 'El monto mínimo es $1.000, en múltiplos de $1.000' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount_cents > c_max_single THEN
    RAISE EXCEPTION 'El máximo por transferencia es $500.000' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_sender FROM public.profiles WHERE id = p_sender_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Jugador no válido' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_recipient FROM public.profiles WHERE id = p_recipient_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Destinatario no encontrado' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(v_sender.is_banned, false) OR EXISTS (
    SELECT 1 FROM public.user_sanctions s
    WHERE s.user_id = p_sender_id AND s.revoked_at IS NULL
      AND s.sanction_type IN ('full_suspension', 'permanent_ban')
      AND s.starts_at <= now() AND (s.expires_at IS NULL OR s.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'Tu cuenta no puede transferir en este momento' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(v_recipient.is_banned, false) OR EXISTS (
    SELECT 1 FROM public.user_sanctions s
    WHERE s.user_id = p_recipient_id AND s.revoked_at IS NULL
      AND s.sanction_type IN ('full_suspension', 'permanent_ban')
      AND s.starts_at <= now() AND (s.expires_at IS NULL OR s.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'Ese jugador no puede recibir transferencias' USING ERRCODE = 'P0001';
  END IF;

  -- Asiento: desde la Billetera el emisor no puede estar en una mesa (sus fichas
  -- no verían el débito); desde la mesa debe estar sentado en esa sala.
  IF p_origin = 'wallet' THEN
    IF p_room_id IS NOT NULL THEN
      RAISE EXCEPTION 'Datos de transferencia inválidos' USING ERRCODE = 'P0001';
    END IF;
    IF public.is_user_seated(p_sender_id) THEN
      RAISE EXCEPTION 'Estás en una mesa: transfiere desde el menú de la mesa' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    IF p_room_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.table_seats ts
      WHERE ts.user_id = p_sender_id AND ts.room_id = p_room_id
        AND ts.last_seen_at > now() - interval '2 minutes'
    ) THEN
      RAISE EXCEPTION 'No tienes asiento activo en esta mesa' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Límites en 24 h, contando los dos orígenes. Serializados por el lock del emisor.
  SELECT COALESCE(sum(amount_cents), 0), count(*) INTO v_sum, v_count
  FROM public.player_transfers
  WHERE sender_id = p_sender_id AND created_at > now() - interval '24 hours';
  IF v_count >= c_max_count THEN
    RAISE EXCEPTION 'Llegaste al máximo de 10 transferencias en 24 horas' USING ERRCODE = 'P0001';
  END IF;
  IF v_sum + p_amount_cents > c_max_daily THEN
    RAISE EXCEPTION 'Superas el máximo de $1.000.000 transferidos en 24 horas' USING ERRCODE = 'P0001';
  END IF;

  v_shared := EXISTS (
    SELECT 1 FROM public.game_participants a
    JOIN public.game_participants b ON b.game_id = a.game_id
    WHERE a.user_id = p_sender_id AND b.user_id = p_recipient_id
      AND a.joined_at > now() - interval '24 hours'
  ) OR EXISTS (
    SELECT 1 FROM public.table_seats a
    JOIN public.table_seats b ON b.room_id = a.room_id
    WHERE a.user_id = p_sender_id AND b.user_id = p_recipient_id
      AND a.last_seen_at > now() - interval '2 minutes'
      AND b.last_seen_at > now() - interval '2 minutes'
  );

  v_meta := jsonb_build_object('operation_id', p_operation_id, 'origin', p_origin, 'room_id', p_room_id);

  v_debit := public.process_ledger_entry(
    p_user_id        := p_sender_id,
    p_amount_cents   := p_amount_cents::int,
    p_type           := 'transfer',
    p_direction      := 'debit',
    p_description    := 'Transferencia a ' || v_recipient.username,
    p_reference_id   := 'transfer:' || p_operation_id || ':debit',
    p_counterpart_id := p_recipient_id,
    p_metadata       := v_meta
  );
  IF v_debit ? 'error' THEN
    RAISE EXCEPTION '%', v_debit->>'error' USING ERRCODE = 'P0001';
  END IF;

  v_credit := public.process_ledger_entry(
    p_user_id        := p_recipient_id,
    p_amount_cents   := p_amount_cents::int,
    p_type           := 'transfer',
    p_direction      := 'credit',
    p_description    := 'Transferencia de ' || v_sender.username,
    p_reference_id   := 'transfer:' || p_operation_id || ':credit',
    p_counterpart_id := p_sender_id,
    p_metadata       := v_meta
  );
  IF v_credit ? 'error' THEN
    RAISE EXCEPTION '%', v_credit->>'error' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.player_transfers (
    operation_id, sender_id, recipient_id, amount_cents, origin, room_id,
    shared_table_recently, debit_ledger_id, credit_ledger_id, sender_balance_after
  ) VALUES (
    p_operation_id, p_sender_id, p_recipient_id, p_amount_cents, p_origin, p_room_id,
    v_shared, (v_debit->>'ledger_id')::uuid, (v_credit->>'ledger_id')::uuid,
    (v_debit->>'balance_after')::bigint
  );

  IF v_shared THEN
    INSERT INTO public.anti_cheat_events (signal_type, severity, room_id, player_id, session_id, message_type, evidence)
    VALUES ('transfer_shared_table', 'warning', p_room_id, p_sender_id::text, p_operation_id::text, 'transfer',
      jsonb_build_object('operation_id', p_operation_id, 'recipient_id', p_recipient_id,
        'amount_cents', p_amount_cents, 'origin', p_origin));
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'idempotent', false,
    'operation_id', p_operation_id,
    'amount_cents', p_amount_cents,
    'sender_balance_after', (v_debit->>'balance_after')::bigint,
    'recipient_id', p_recipient_id,
    'recipient_name', v_recipient.username
  );
END
$$;

REVOKE ALL ON FUNCTION public._transfer_core(UUID, UUID, UUID, BIGINT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- ── Billetera (web) ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transfer_from_wallet(
  p_operation_id UUID,
  p_recipient_id UUID,
  p_amount_cents BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sender UUID := auth.uid();
BEGIN
  IF v_sender IS NULL THEN
    RETURN jsonb_build_object('error', 'No autenticado');
  END IF;
  BEGIN
    RETURN public._transfer_core(p_operation_id, v_sender, p_recipient_id, p_amount_cents, 'wallet', NULL);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    RETURN jsonb_build_object('error', SQLERRM);
  END;
END
$$;

REVOKE ALL ON FUNCTION public.transfer_from_wallet(UUID, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_from_wallet(UUID, UUID, BIGINT) TO authenticated;

-- ── Mesa (motor) ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transfer_from_table(
  p_operation_id UUID,
  p_sender_id    UUID,
  p_room_id      TEXT,
  p_recipient_id UUID,
  p_amount_cents BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  BEGIN
    RETURN public._transfer_core(p_operation_id, p_sender_id, p_recipient_id, p_amount_cents, 'table', p_room_id);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    RETURN jsonb_build_object('error', SQLERRM);
  END;
END
$$;

REVOKE ALL ON FUNCTION public.transfer_from_table(UUID, UUID, TEXT, UUID, BIGINT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_from_table(UUID, UUID, TEXT, UUID, BIGINT) TO service_role;
