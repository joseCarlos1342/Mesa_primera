-- El game server (service_role) usa estas RPC para la transferencia P2P dentro
-- de la mesa: lookup_user_by_phone (buscar destinatario) y
-- transfer_between_players (mover saldo). La migracion 20260528005000 revoco
-- EXECUTE a todos los roles y solo devolvio lookup a authenticated, dejando
-- la transferencia de la mesa sin permisos para el game server.
--
-- transfer_between_players ya resuelve el emisor con COALESCE(auth.uid(),
-- p_sender_id): el cliente web sigue usando auth.uid() y solo el game server
-- (auth.uid() NULL) puede pasar p_sender_id. lookup solo expone username,
-- avatar y nivel. No se toca la logica, solo el permiso.

GRANT EXECUTE ON FUNCTION public.lookup_user_by_phone(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_between_players(UUID, INT, TEXT, UUID) TO service_role;
