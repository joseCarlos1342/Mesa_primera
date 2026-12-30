-- La búsqueda por UUID y los listados directos deben respetar el mismo
-- límite de visibilidad que la resolución de referencias de seguimiento.
CREATE POLICY admin_ledger_finished_games ON public.ledger
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    game_id IS NULL
    OR (SELECT public.is_admin()) IS FALSE
    OR EXISTS (
      SELECT FROM public.games g
      WHERE g.id = ledger.game_id AND g.status = 'finished'
    )
  );
