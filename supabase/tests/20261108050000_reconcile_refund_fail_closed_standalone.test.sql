-- Solo PostgreSQL desechable con public vacío: -v apply_fix=false (RED), true (GREEN).
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
  CREATE ROLE recovery_test_inherited;
END $$;
GRANT recovery_test_inherited TO authenticated;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.games(id uuid, status text);
CREATE TABLE public.game_recovery_incidents(id uuid, game_id uuid, status text);
CREATE TABLE public.game_recovery_refunds(id uuid, incident_id uuid, user_id uuid, amount_cents int, operation_id uuid, status text, ledger_id uuid, completed_at timestamptz);
CREATE TABLE public.ledger(id uuid, user_id uuid, amount_cents int, direction text, type text, game_id uuid, status text, reference_id text, metadata jsonb);
CREATE TABLE public.admin_audit_log(admin_id uuid, action text, target_type text, target_id text, details jsonb);
CREATE FUNCTION public.process_ledger_entry(p_user_id uuid, p_amount_cents int, p_type text, p_direction text, p_game_id uuid, p_description text, p_reference_id text, p_approved_by uuid, p_metadata jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO public.ledger(id,user_id,amount_cents,direction,type,game_id,status,reference_id,metadata)
  VALUES ('00000000-0000-0000-0000-000000000005',p_user_id,p_amount_cents,p_direction,p_type,p_game_id,'completed',p_reference_id,p_metadata);
  RETURN '{"ledger_id":"00000000-0000-0000-0000-000000000005"}'::jsonb;
END $$;
\ir ../migrations/20260718020246_reconcile_recovery_refund.sql
GRANT EXECUTE ON FUNCTION public.reconcile_game_recovery_refund(uuid,text) TO service_role, recovery_test_inherited;
CREATE FUNCTION public.recovery_test_wrapper() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual')
$$;
INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000002','finished');
INSERT INTO public.game_recovery_incidents VALUES ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002','manual_review');
INSERT INTO public.game_recovery_refunds(id,incident_id,user_id,amount_cents,operation_id,status) VALUES
 ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000001',1000,'00000000-0000-0000-0000-000000000006','pending');
ALTER TABLE public.game_recovery_refunds ENABLE ROW LEVEL SECURITY;
\if :apply_fix
\ir ../migrations/20261108050000_contener_reconciliacion_recovery.sql
\endif
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000001',true), set_config('request.jwt.claims','{"aal":"aal2"}',true);
-- Ni el propietario ni un SECURITY DEFINER intermediario pueden crear créditos.
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.recovery_test_wrapper(); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'La reconciliación debe fallar incluso para el propietario'; END IF;
  IF EXISTS(SELECT FROM public.ledger) OR EXISTS(SELECT FROM public.admin_audit_log)
     OR (SELECT status FROM public.game_recovery_refunds LIMIT 1) <> 'pending' THEN
    RAISE EXCEPTION 'La contención no debe alterar ledger, refund ni auditoría';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.game_recovery_refunds'::regclass) THEN RAISE EXCEPTION 'RLS alterada'; END IF;
  IF has_function_privilege('anon','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('recovery_test_inherited','public.reconcile_game_recovery_refund(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Los permisos efectivos existentes deben preservarse';
  END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund(NULL,NULL); EXCEPTION WHEN insufficient_privilege THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'anon ejecutó la RPC'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'authenticated creó un crédito'; END IF;
  blocked := false;
  BEGIN PERFORM public.recovery_test_wrapper(); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'El wrapper SECURITY DEFINER sorteó la contención'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ DECLARE blocked boolean := false; BEGIN
  BEGIN PERFORM public.reconcile_game_recovery_refund('00000000-0000-0000-0000-000000000003','Motivo de revisión manual'); EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'service_role creó un crédito'; END IF;
END $$;
RESET ROLE;
-- El reconocimiento de un resultado existente no verifica la obligación original.
INSERT INTO public.ledger VALUES ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-000000000001',1000,'credit','refund','00000000-0000-0000-0000-000000000002','completed','recovery-refund-00000000-0000-0000-0000-000000000006','{"operation_id":"00000000-0000-0000-0000-000000000006","recovery_incident_id":"00000000-0000-0000-0000-000000000004"}');
UPDATE public.game_recovery_refunds SET status='completed', ledger_id='00000000-0000-0000-0000-000000000005';
SET LOCAL ROLE authenticated;
DO $$ DECLARE result jsonb; BEGIN
  result := public.recovery_test_wrapper();
  IF result IS DISTINCT FROM '{"success":true,"refund_id":"00000000-0000-0000-0000-000000000003","ledger_id":"00000000-0000-0000-0000-000000000005","already_reconciled":true}'::jsonb THEN
    RAISE EXCEPTION 'Respuesta de reintento inesperada: %', result;
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger) <> 1 OR EXISTS (SELECT FROM public.admin_audit_log) THEN
    RAISE EXCEPTION 'El reintento verificable produjo efectos secundarios';
  END IF;
END $$;
ROLLBACK;
