-- La lectura histórica requiere sesión admin con MFA incluso por RPC directa.
-- CREATE OR REPLACE conserva propietario y permisos existentes; la respuesta
-- vacía para accesos no autorizados mantiene el contrato previo de la RPC.
CREATE OR REPLACE FUNCTION public.list_admin_recovery_refunds(p_game_id uuid)
RETURNS TABLE (
  refund_id uuid,
  user_id uuid,
  amount_cents integer,
  status text,
  ledger_id uuid,
  completed_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT refund.id, refund.user_id, refund.amount_cents, refund.status, refund.ledger_id, refund.completed_at
  FROM public.game_recovery_refunds AS refund
  INNER JOIN public.game_recovery_incidents AS incident ON incident.id = refund.incident_id
  INNER JOIN public.games AS game ON game.id = incident.game_id
  WHERE incident.game_id = p_game_id
    AND incident.status IN ('cancelled_crash', 'manual_review', 'closed')
    AND game.status = 'finished'
    AND (SELECT auth.uid()) IS NOT NULL
    AND COALESCE((SELECT public.is_admin()), false)
    AND (SELECT auth.jwt() ->> 'aal') = 'aal2'
  ORDER BY refund.created_at ASC, refund.id ASC;
$$;
