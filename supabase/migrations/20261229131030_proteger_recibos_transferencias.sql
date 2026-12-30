-- El recibo se comparte entre sus dos participantes. El saldo posterior
-- solo se entrega al emisor en la respuesta de la RPC y en su billetera.
BEGIN;
REVOKE ALL ON TABLE public.player_transfers FROM PUBLIC,anon,authenticated;
GRANT SELECT (operation_id,sender_id,recipient_id,amount_cents,origin,created_at)
  ON public.player_transfers TO authenticated;
-- El motor conserva el acceso a las referencias contables y al identificador de la sala.
GRANT SELECT ON public.player_transfers TO service_role;
COMMIT;
