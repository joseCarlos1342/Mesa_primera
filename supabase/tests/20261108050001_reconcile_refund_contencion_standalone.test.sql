-- PostgreSQL desechable con public vacío; apply_fix=false para RED, true para GREEN.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.admin', true) = 'yes' $$;
CREATE TABLE public.games(id uuid, status text);
CREATE TABLE public.game_recovery_incidents(id uuid, game_id uuid, status text);
CREATE TABLE public.game_recovery_refunds(id uuid, incident_id uuid, user_id uuid, amount_cents int, operation_id uuid, status text, ledger_id uuid, completed_at timestamptz);
CREATE TABLE public.ledger(id uuid, user_id uuid, amount_cents int, direction text, type text, game_id uuid, status text, reference_id text, metadata jsonb);
CREATE TABLE public.admin_audit_log(admin_id uuid, action text, target_type text, target_id text, details jsonb);
CREATE FUNCTION public.process_ledger_entry(p_user_id uuid, p_amount_cents int, p_type text, p_direction text, p_game_id uuid, p_description text, p_reference_id text, p_approved_by uuid, p_metadata jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO public.ledger VALUES ('00000000-0000-0000-0000-000000000005',p_user_id,p_amount_cents,p_direction,p_type,p_game_id,'completed',p_reference_id,p_metadata);
  RETURN '{"ledger_id":"00000000-0000-0000-0000-000000000005"}'::jsonb;
END $$;
\ir ../migrations/20260718020246_reconcile_recovery_refund.sql
GRANT EXECUTE ON FUNCTION public.reconcile_game_recovery_refund(uuid,text) TO service_role;
CREATE FUNCTION public.recovery_contencion_wrapper() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual')
$$;
\if :apply_fix
\ir ../migrations/20261108050000_contener_reconciliacion_recovery.sql
\endif
INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000002','finished');
INSERT INTO public.game_recovery_incidents VALUES ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002','manual_review');
INSERT INTO public.game_recovery_refunds VALUES ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000001',1000,'00000000-0000-0000-0000-000000000006','pending',NULL,NULL);
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000001',true), set_config('test.admin','yes',true), set_config('request.jwt.claims','{"aal":"aal2"}',true);
SELECT set_config('request.jwt.claims','{"aal":"aal1"}',true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Admin AAL1 accedió al refund pendiente'; END IF;
  blocked := false;
  BEGIN PERFORM public.recovery_contencion_wrapper(); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Wrapper permitió acceso AAL1'; END IF;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{"aal":"aal2"}',true);
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual');
  EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Crédito inseguro no bloqueado'; END IF;
  IF EXISTS(SELECT FROM public.ledger) OR EXISTS(SELECT FROM public.admin_audit_log) OR (SELECT status FROM public.game_recovery_refunds LIMIT 1) <> 'pending' THEN
    RAISE EXCEPTION 'La contención produjo efectos secundarios';
  END IF;
  IF NOT has_function_privilege('authenticated','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE') OR NOT has_function_privilege('service_role','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE') OR has_function_privilege('anon','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Se alteraron los permisos de ejecución';
  END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'authenticated sorteó la contención'; END IF;
  blocked := false;
  BEGIN PERFORM public.recovery_contencion_wrapper(); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Wrapper sorteó la contención'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'service_role sorteó la contención'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund(NULL,NULL); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'anon ejecutó la RPC'; END IF;
END $$;
RESET ROLE;
-- Un refund completado solo es reintentable cuando su ledger vinculado coincide íntegramente.
UPDATE public.game_recovery_refunds SET status='completed', ledger_id='00000000-0000-0000-0000-000000000005';
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Refund completado sin ledger aceptado'; END IF;
END $$;
INSERT INTO public.ledger VALUES ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000001',1000,'credit','refund','00000000-0000-0000-0000-000000000002','completed','recovery-refund-00000000-0000-0000-0000-000000000006','{"operation_id":"00000000-0000-0000-0000-000000000006","recovery_incident_id":"00000000-0000-0000-0000-000000000004"}');
UPDATE public.game_recovery_refunds SET status='failed', ledger_id=NULL;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked OR (SELECT status FROM public.game_recovery_refunds LIMIT 1) <> 'failed' OR EXISTS(SELECT FROM public.admin_audit_log) THEN
    RAISE EXCEPTION 'Refund fallido con ledger previo modificado o aceptado';
  END IF;
END $$;
UPDATE public.game_recovery_refunds SET status='completed', ledger_id='00000000-0000-0000-0000-000000000005';
-- AAL1 no puede consultar ni siquiera un reintento completado y verificable.
SELECT set_config('request.jwt.claims','{"aal":"aal1"}',true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Admin AAL1 accedió al reintento'; END IF;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.recovery_contencion_wrapper(); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'JWT sin AAL sorteó la contención'; END IF;
END $$;
SELECT set_config('test.uid','',true), set_config('request.jwt.claims','{"aal":"aal2"}',true);
SET LOCAL ROLE service_role;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Sin sesión accedió al reintento'; END IF;
END $$;
RESET ROLE;
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000001',true);
DO $$ DECLARE result jsonb; BEGIN
  result := public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual');
  IF result IS DISTINCT FROM '{"success":true,"refund_id":"00000000-0000-0000-0000-000000000003","ledger_id":"00000000-0000-0000-0000-000000000005","already_reconciled":true}'::jsonb OR (SELECT count(*) FROM public.ledger) <> 1 OR EXISTS(SELECT FROM public.admin_audit_log) THEN
    RAISE EXCEPTION 'Reintento verificable inválido o con efectos secundarios';
  END IF;
END $$;
-- Validar los límites del payload también en la rama idempotente.
DO $$ DECLARE input record; blocked boolean; result jsonb; BEGIN
  FOR input IN SELECT * FROM (VALUES
    (NULL::uuid, 'Motivo de revisión manual'::text),
    ('00000000-0000-0000-0000-000000000003'::uuid, NULL::text),
    ('00000000-0000-0000-0000-000000000003'::uuid, '         '::text),
    ('00000000-0000-0000-0000-000000000003'::uuid, repeat('x',9)),
    ('00000000-0000-0000-0000-000000000003'::uuid, repeat('x',501))
  ) AS cases(refund_id, reason) LOOP
    blocked := false;
    BEGIN PERFORM public.reconcile_game_recovery_refund(input.refund_id,input.reason); EXCEPTION WHEN SQLSTATE '22023' THEN blocked := true; END;
    IF NOT blocked THEN RAISE EXCEPTION 'Payload inválido aceptado: %', input; END IF;
  END LOOP;
  FOR input IN SELECT * FROM (VALUES (repeat('x',10)), (repeat('x',500))) AS cases(reason) LOOP
    result := public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003',input.reason);
    IF result->>'already_reconciled' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Límite válido rechazado'; END IF;
  END LOOP;
END $$;
-- Cada campo del movimiento vinculado forma parte de la comprobación de identidad.
DO $test$ DECLARE mutation text; blocked boolean; BEGIN
  FOREACH mutation IN ARRAY ARRAY[
    $$user_id = '00000000-0000-0000-0000-000000000099'$$,
    $$amount_cents = 999$$, $$direction = 'debit'$$, $$type = 'other'$$,
    $$game_id = '00000000-0000-0000-0000-000000000099'$$, $$status = 'pending'$$,
    $$reference_id = 'incorrecto'$$, $$metadata = '{}'::jsonb$$,
    $$metadata = '{"operation_id":"incorrecto","recovery_incident_id":"00000000-0000-0000-0000-000000000004"}'::jsonb$$,
    $$metadata = '{"operation_id":"00000000-0000-0000-0000-000000000006","recovery_incident_id":"incorrecto"}'::jsonb$$
  ] LOOP
    EXECUTE 'UPDATE public.ledger SET ' || mutation;
    blocked := false;
    BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
    IF NOT blocked THEN RAISE EXCEPTION 'Ledger incompatible aceptado: %', mutation; END IF;
    UPDATE public.ledger SET user_id='00000000-0000-0000-0000-000000000001', amount_cents=1000,
      direction='credit', type='refund', game_id='00000000-0000-0000-0000-000000000002', status='completed',
      reference_id='recovery-refund-00000000-0000-0000-0000-000000000006',
      metadata='{"operation_id":"00000000-0000-0000-0000-000000000006","recovery_incident_id":"00000000-0000-0000-0000-000000000004"}';
  END LOOP;
  IF (SELECT count(*) FROM public.ledger) <> 1 OR EXISTS (SELECT FROM public.admin_audit_log) THEN RAISE EXCEPTION 'Se alteró el número de movimientos o la auditoría'; END IF;
END $test$;
UPDATE public.ledger SET amount_cents=999;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Ledger inconsistente aceptado'; END IF;
END $$;
SELECT set_config('test.admin','no',true);
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Jugador ejecutó RPC de administrador'; END IF;
END $$;
ROLLBACK;
