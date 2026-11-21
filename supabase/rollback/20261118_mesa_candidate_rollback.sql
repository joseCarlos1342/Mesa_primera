-- Rollback lógico (forward-only) de 20261118000000, 20261118010000, 20261118020000 y 20261118040000.
-- No borra evidencia ni ledger: solo quita la ejecución y el trigger de mínimo.
-- Con las RPC revocadas, el motor recibe "rejected/uncertain" y deja la mesa en
-- revisión financiera sin mover fichas; volver a la versión anterior del motor
-- reactiva la guardia que bloquea reinicios con dinero.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.settle_pique_restart(uuid, uuid, integer, uuid, integer, jsonb, jsonb) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.collect_pique_banda_debts(uuid, uuid) FROM service_role;
DROP TRIGGER IF EXISTS deposit_requests_minimum_amount ON public.deposit_requests;
-- Sin verificación, toda restauración tras crash vuelve a revisión manual.
REVOKE EXECUTE ON FUNCTION public.verify_game_recovery_financials(uuid, jsonb) FROM service_role;
COMMIT;
