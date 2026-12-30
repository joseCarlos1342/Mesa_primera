-- Tanto el motor como la recuperación cierran con un cambio de estado.
-- El panel agrupa por la fecha de cierre, que puede diferir del día de apertura.
BEGIN;
CREATE FUNCTION public.stamp_commercial_game_finish() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Si solo se conserva la repetición, la fila nace ya finalizada.
    NEW.finished_at := coalesce(NEW.created_at, statement_timestamp());
  ELSIF OLD.status IS DISTINCT FROM 'finished' THEN
    -- La misma sentencia puede consultar integrity_pair_metrics, cuyo límite es este instante.
    NEW.finished_at := coalesce(OLD.finished_at, statement_timestamp());
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.stamp_commercial_game_finish() FROM PUBLIC, anon, authenticated, service_role;

-- Un reintento sobre una partida histórica sin fecha no debe contarla como nueva.
CREATE TRIGGER stamp_commercial_game_finish
  BEFORE INSERT OR UPDATE OF status ON public.games
  FOR EACH ROW WHEN (NEW.status = 'finished' AND NEW.finished_at IS NULL)
  EXECUTE FUNCTION public.stamp_commercial_game_finish();
COMMIT;
