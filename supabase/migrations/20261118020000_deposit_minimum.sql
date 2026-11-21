-- Recarga mínima de $10.000 y múltiplos de $1.000 también en la base, no solo
-- en la acción web (la política RLS permite al jugador insertar directamente).
-- Solo aplica a filas nuevas y a cambios de importe: las solicitudes históricas
-- pueden seguir aprobándose o rechazándose. Un CHECK NOT VALID no sirve aquí
-- porque PostgreSQL lo revalida en cada UPDATE de la fila.
-- Rollback lógico: DROP TRIGGER deposit_requests_minimum_amount.
CREATE FUNCTION public.enforce_deposit_request_minimum()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents THEN
    IF NEW.amount_cents IS NULL OR NEW.amount_cents < 1000000 OR NEW.amount_cents % 100000 <> 0 THEN
      RAISE EXCEPTION 'La recarga mínima es $10.000 en múltiplos de $1.000' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_deposit_request_minimum() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER deposit_requests_minimum_amount
  BEFORE INSERT OR UPDATE OF amount_cents ON public.deposit_requests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_deposit_request_minimum();
