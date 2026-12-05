-- PostgreSQL desechable, tras las migraciones. Nunca en Supabase remoto.
-- Verifica que public.ledger rechaza UPDATE, DELETE y TRUNCATE también para
-- service_role y para funciones SECURITY DEFINER, y que INSERT sigue funcionando.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere un PostgreSQL aislado (sin TCP)'; END IF;
END $$;

CREATE SCHEMA ledger_ao_test;
CREATE TABLE ledger_ao_test.ids AS SELECT gen_random_uuid() AS u;
GRANT USAGE ON SCHEMA ledger_ao_test TO service_role;
GRANT SELECT ON ledger_ao_test.ids TO service_role;

DO $$ DECLARE i ledger_ao_test.ids%ROWTYPE; BEGIN
  SELECT * INTO STRICT i FROM ledger_ao_test.ids;
  INSERT INTO auth.users(id,email) VALUES(i.u,'ledger-append-only@test.invalid');
  INSERT INTO public.profiles(id,username) VALUES(i.u,'ledger_ao_test');
  INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,reference_id)
    VALUES(i.u,'deposit','credit',1000,0,1000,'ledger-ao-seed');
END $$;

-- Función SECURITY DEFINER propiedad de postgres: omite RLS, no el trigger.
CREATE FUNCTION ledger_ao_test.definer_update() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.ledger SET amount_cents = 1 WHERE reference_id = 'ledger-ao-seed';
  RETURN 'updated';
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN 'blocked';
END $$;
GRANT EXECUTE ON FUNCTION ledger_ao_test.definer_update() TO service_role;

CREATE FUNCTION ledger_ao_test.try(sql text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RETURN 'ok';
EXCEPTION WHEN SQLSTATE '55000' THEN RETURN 'blocked';
END $$;
GRANT EXECUTE ON FUNCTION ledger_ao_test.try(text) TO service_role;

-- 1. Superusuario (equivale al propietario): bloqueado.
DO $$ BEGIN
  IF ledger_ao_test.try($q$UPDATE public.ledger SET amount_cents = 2 WHERE reference_id = 'ledger-ao-seed'$q$) <> 'blocked'
    THEN RAISE EXCEPTION 'UPDATE como propietario no se bloqueó'; END IF;
  IF ledger_ao_test.try($q$DELETE FROM public.ledger WHERE reference_id = 'ledger-ao-seed'$q$) <> 'blocked'
    THEN RAISE EXCEPTION 'DELETE como propietario no se bloqueó'; END IF;
  IF ledger_ao_test.try($q$TRUNCATE public.ledger CASCADE$q$) <> 'blocked'
    THEN RAISE EXCEPTION 'TRUNCATE como propietario no se bloqueó'; END IF;
END $$;

-- 2. service_role (omite RLS): bloqueado; INSERT sigue permitido.
SET ROLE service_role;
DO $$ DECLARE i ledger_ao_test.ids%ROWTYPE; BEGIN
  SELECT * INTO STRICT i FROM ledger_ao_test.ids;
  IF ledger_ao_test.try($q$UPDATE public.ledger SET amount_cents = 3 WHERE reference_id = 'ledger-ao-seed'$q$) <> 'blocked'
    THEN RAISE EXCEPTION 'UPDATE como service_role no se bloqueó'; END IF;
  IF ledger_ao_test.try($q$DELETE FROM public.ledger WHERE reference_id = 'ledger-ao-seed'$q$) <> 'blocked'
    THEN RAISE EXCEPTION 'DELETE como service_role no se bloqueó'; END IF;
  IF ledger_ao_test.definer_update() <> 'blocked'
    THEN RAISE EXCEPTION 'UPDATE desde SECURITY DEFINER no se bloqueó'; END IF;
  INSERT INTO public.ledger(user_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,reference_id)
    VALUES(i.u,'admin_adjustment','debit',1000,1000,0,'ledger-ao-reverse');
END $$;
RESET ROLE;

-- 3. El asiento original sigue intacto y el inverso existe.
DO $$ BEGIN
  IF (SELECT amount_cents FROM public.ledger WHERE reference_id = 'ledger-ao-seed') <> 1000
    THEN RAISE EXCEPTION 'El asiento original cambió'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ledger WHERE reference_id = 'ledger-ao-reverse')
    THEN RAISE EXCEPTION 'El asiento inverso no se insertó'; END IF;
END $$;

SELECT 'ledger_append_only: OK' AS resultado;
