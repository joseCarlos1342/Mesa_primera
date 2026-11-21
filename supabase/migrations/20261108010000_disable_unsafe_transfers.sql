-- Cierre preventivo: el contrato actual no ofrece idempotencia ni garantiza
-- atomicidad entre el ledger y los chips de una mesa. No rehabilitar hasta
-- disponer de un protocolo durable y pruebas de concurrencia y recuperación.
-- Se conserva la firma para que los clientes reciban un error explícito.
CREATE OR REPLACE FUNCTION public.transfer_between_players(
  p_recipient_id uuid,
  p_amount_cents integer,
  p_description text DEFAULT NULL,
  p_sender_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('error', 'Transferencias temporalmente deshabilitadas');
$$;

REVOKE ALL ON FUNCTION public.transfer_between_players(uuid, integer, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_between_players(uuid, integer, text, uuid) TO authenticated, service_role;
