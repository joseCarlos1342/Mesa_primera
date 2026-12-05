-- El ledger es de solo inserción también para service_role y funciones
-- SECURITY DEFINER. Hasta ahora lo garantizaban solo las políticas RLS
-- ledger_no_update y ledger_no_delete, que no se aplican a quien omite RLS
-- (service_role, propietario postgres). Un trigger se ejecuta para todos.
-- Las FK de ledger usan NO ACTION, así que ningún borrado en cascada escribe
-- en esta tabla. Corregir un asiento = insertar el asiento inverso.
-- Rollback lógico: DROP TRIGGER ledger_append_only_rows / _truncate.

CREATE OR REPLACE FUNCTION public.ledger_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'public.ledger es de solo inserción: % no permitido', TG_OP
    USING ERRCODE = '55000',
          HINT = 'Corrige con un asiento inverso mediante las RPC financieras.';
END
$$;

REVOKE ALL ON FUNCTION public.ledger_reject_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ledger_append_only_rows ON public.ledger;
CREATE TRIGGER ledger_append_only_rows
  BEFORE UPDATE OR DELETE ON public.ledger
  FOR EACH ROW EXECUTE FUNCTION public.ledger_reject_mutation();

DROP TRIGGER IF EXISTS ledger_append_only_truncate ON public.ledger;
CREATE TRIGGER ledger_append_only_truncate
  BEFORE TRUNCATE ON public.ledger
  FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_reject_mutation();
