-- Categoría beta_bug con cuota por cuenta (3/10 min), deduplicación idempotente
-- y bloqueo de referencias privadas o adicionales.
ALTER TABLE public.issue_tickets DROP CONSTRAINT issue_tickets_category_check;
ALTER TABLE public.issue_tickets ADD CONSTRAINT issue_tickets_category_check
  CHECK (category = ANY (ARRAY[
    'deposit_missing'::text,
    'transfer_missing'::text,
    'withdrawal_missing'::text,
    'table_error'::text,
    'other'::text,
    'beta_bug'::text
  ]));
ALTER TABLE public.issue_tickets ADD CONSTRAINT issue_tickets_beta_bug_no_refs_check
  CHECK (category <> 'beta_bug' OR (transaction_reference IS NULL AND table_reference IS NULL));

CREATE INDEX issue_tickets_beta_bug_user_time_idx
  ON public.issue_tickets(user_id, created_at DESC)
  WHERE category = 'beta_bug';

CREATE OR REPLACE FUNCTION public.create_support_issue(
  p_category text,
  p_message text,
  p_transaction_reference text DEFAULT NULL,
  p_table_reference text DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_message_id uuid;
  v_user uuid := auth.uid();
  v_msg text := btrim(p_message);
  v_tx text := NULLIF(btrim(p_transaction_reference), '');
  v_table text := NULLIF(btrim(p_table_reference), '');
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF p_category = 'beta_bug' THEN
    IF v_tx IS NOT NULL OR v_table IS NOT NULL OR p_occurred_at IS NOT NULL
       OR v_msg IS NULL OR char_length(v_msg) NOT BETWEEN 1 AND 2000 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Datos del reclamo inválidos');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('beta_bug:' || v_user::text, 0));

    -- Reintento idempotente dentro de la ventana de 10 minutos: devuelve la referencia original.
    SELECT t.id, m.id INTO v_id, v_message_id
    FROM public.issue_tickets t
    JOIN public.issue_ticket_messages m ON m.ticket_id = t.id
    WHERE t.user_id = v_user
      AND t.category = 'beta_bug'
      AND t.description = v_msg
      AND t.created_at >= now() - interval '10 minutes'
    ORDER BY t.created_at DESC, m.created_at ASC
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('success', true, 'ticket_id', v_id, 'message_id', v_message_id);
    END IF;

    IF (
      SELECT count(*) FROM public.issue_tickets
      WHERE user_id = v_user
        AND category = 'beta_bug'
        AND created_at >= now() - interval '10 minutes'
    ) >= 3 THEN
      RETURN jsonb_build_object('success', false, 'code', 'beta_limit', 'error', 'Límite de reportes alcanzado');
    END IF;
  END IF;

  INSERT INTO public.issue_tickets(user_id, category, description, transaction_reference, table_reference, occurred_at)
  VALUES (v_user, p_category, v_msg, v_tx, v_table, COALESCE(p_occurred_at, now()))
  RETURNING id INTO STRICT v_id;

  INSERT INTO public.issue_ticket_messages(ticket_id, author_id, from_admin, message)
  VALUES (v_id, v_user, false, v_msg)
  RETURNING id INTO STRICT v_message_id;

  RETURN jsonb_build_object('success', true, 'ticket_id', v_id, 'message_id', v_message_id);
EXCEPTION
  WHEN check_violation THEN
    RETURN jsonb_build_object('success', false, 'error', 'Datos del reclamo inválidos');
END;
$$;

REVOKE ALL ON FUNCTION public.create_support_issue(text, text, text, text, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_support_issue(text, text, text, text, timestamptz)
  TO authenticated;
