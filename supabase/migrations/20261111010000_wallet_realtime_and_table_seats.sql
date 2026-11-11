-- Saldo en tiempo real y bloqueo de retiros mientras el jugador está en una mesa.
--
-- 1. `wallets` entra en la publicación de Realtime: el cliente ve el saldo nuevo
--    al aprobarse una recarga o un ajuste sin refrescar. RLS ya limita el SELECT
--    a la fila propia (y a admins).
-- 2. `table_seats` registra qué jugador está sentado en qué sala. Lo escribe solo
--    el game server (service_role) y renueva `last_seen_at` cada 30 s. Un asiento
--    sin heartbeat en más de 2 minutos se considera libre, así una caída del
--    servidor no deja retiros bloqueados.
-- 3. Crear o aprobar un retiro falla si el jugador tiene un asiento activo.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.table_seats (
  user_id      UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  room_id      TEXT NOT NULL CHECK (length(room_id) BETWEEN 1 AND 80),
  seated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS table_seats_room_id_idx ON public.table_seats (room_id);

-- Sin políticas: deny-by-default para anon y authenticated.
ALTER TABLE public.table_seats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.table_seats FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.table_seats TO service_role;

CREATE OR REPLACE FUNCTION public.is_user_seated(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.table_seats
    WHERE user_id = p_user_id
      AND last_seen_at > NOW() - INTERVAL '2 minutes'
  );
$$;

REVOKE ALL ON FUNCTION public.is_user_seated(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_user_seated(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.block_withdrawal_while_seated()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_user_seated(NEW.user_id) THEN
    RAISE EXCEPTION 'No puedes retirar mientras estás en una mesa. Sal de la mesa e inténtalo de nuevo.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.block_withdrawal_while_seated() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS withdrawal_requests_block_while_seated ON public.withdrawal_requests;
CREATE TRIGGER withdrawal_requests_block_while_seated
  BEFORE INSERT ON public.withdrawal_requests
  FOR EACH ROW EXECUTE FUNCTION public.block_withdrawal_while_seated();

-- Misma lógica que 20261107180030_fix_admin_transaction_bigint.sql más el
-- bloqueo de retiros con asiento activo. La aprobación devuelve el ledger_id
-- para que la web avise a la mesa del jugador.
CREATE OR REPLACE FUNCTION public.process_admin_transaction(
  p_request_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request RECORD;
  v_type TEXT;
  v_result JSONB;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RETURN jsonb_build_object('error', 'No autorizado');
  END IF;

  IF COALESCE(auth.jwt() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'Se requiere autenticación multifactor' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_request
  FROM public.deposit_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    v_type := 'deposit';
  ELSE
    SELECT * INTO v_request
    FROM public.withdrawal_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF FOUND THEN
      v_type := 'withdrawal';
    ELSE
      RETURN jsonb_build_object('error', 'Solicitud no encontrada');
    END IF;
  END IF;

  IF v_request.status != 'pending' THEN
    RETURN jsonb_build_object('error', 'La solicitud ya fue procesada');
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('completed', 'failed') THEN
    RETURN jsonb_build_object('error', 'Estado inválido');
  END IF;

  IF p_status = 'completed' THEN
    IF v_request.amount_cents IS NULL OR v_request.amount_cents <= 0 THEN
      RETURN jsonb_build_object('error', 'El monto debe ser positivo');
    END IF;

    IF v_request.amount_cents > 2147483647 THEN
      RETURN jsonb_build_object('error', 'El monto excede el límite permitido');
    END IF;

    IF v_type = 'withdrawal' AND public.is_user_seated(v_request.user_id) THEN
      RETURN jsonb_build_object('error', 'El jugador está en una mesa. Aprueba el retiro cuando salga.');
    END IF;

    v_result := public.process_ledger_entry(
      p_user_id      := v_request.user_id,
      p_amount_cents := v_request.amount_cents::integer,
      p_type         := v_type,
      p_direction    := CASE WHEN v_type = 'deposit' THEN 'credit' ELSE 'debit' END,
      p_description  := 'Admin procesó ' || v_type,
      p_reference_id  := p_request_id::text,
      p_approved_by   := auth.uid()
    );

    IF v_result ? 'error' THEN
      RETURN v_result;
    END IF;
  END IF;

  IF v_type = 'deposit' THEN
    UPDATE public.deposit_requests
    SET status = CASE WHEN p_status = 'completed' THEN 'approved' ELSE 'rejected' END,
        reviewed_by = auth.uid(), reviewed_at = NOW(), updated_at = NOW()
    WHERE id = p_request_id;
  ELSE
    UPDATE public.withdrawal_requests
    SET status = CASE WHEN p_status = 'completed' THEN 'approved' ELSE 'rejected' END,
        reviewed_by = auth.uid(), reviewed_at = NOW(), updated_at = NOW()
    WHERE id = p_request_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'type', v_type,
    'user_id', v_request.user_id,
    'ledger_id', v_result ->> 'ledger_id'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.process_admin_transaction(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.process_admin_transaction(UUID, TEXT) TO authenticated;
