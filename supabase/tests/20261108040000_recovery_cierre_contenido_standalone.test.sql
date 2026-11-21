-- Solo PostgreSQL desechable con public vacío: -v apply_fix=false (RED), true (GREEN).
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('test.uid',true),'')::uuid
$$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_setting('test.is_admin',true) = 'true'
$$;
CREATE TABLE public.games(id uuid PRIMARY KEY, status text NOT NULL);
CREATE TABLE public.game_recovery_incidents (
  id uuid PRIMARY KEY, game_id uuid NOT NULL, status text NOT NULL,
  acknowledged_at timestamptz, closed_by uuid, closed_at timestamptz, close_reason text
);
CREATE TABLE public.game_recovery_refunds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),incident_id uuid,status text,ledger_id uuid);
CREATE TABLE public.admin_audit_log(admin_id uuid,action text,target_type text,target_id text,details jsonb);
\ir ../migrations/20260718034000_harden_recovery_closure_ledger_evidence.sql
\if :apply_fix
\ir ../migrations/20261108040000_contener_cierre_recovery.sql
\endif
SELECT set_config('test.uid','00000000-0000-0000-0000-000000000001',true);
SELECT set_config('test.is_admin','true',true);
INSERT INTO public.games VALUES ('00000000-0000-0000-0000-000000000002','finished');
INSERT INTO public.game_recovery_incidents (id,game_id,status,acknowledged_at) VALUES
 ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000002','manual_review',now());
DO $$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    PERFORM public.close_game_recovery_incident('00000000-0000-0000-0000-000000000003','Revisión manual realizada');
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'Un incidente sin evidencia financiera no debe cerrarse'; END IF;
  IF (SELECT status FROM public.game_recovery_incidents WHERE id='00000000-0000-0000-0000-000000000003') <> 'manual_review'
     OR EXISTS(SELECT FROM public.admin_audit_log) THEN RAISE EXCEPTION 'El cierre fallido modificó el incidente'; END IF;
END $$;
-- Ni un registro completed con ledger_id constituye prueba de procedencia.
INSERT INTO public.game_recovery_refunds(incident_id,status,ledger_id) VALUES
 ('00000000-0000-0000-0000-000000000003','completed',gen_random_uuid());
DO $$
DECLARE rejected boolean := false;
BEGIN
  BEGIN PERFORM public.close_game_recovery_incident('00000000-0000-0000-0000-000000000003','Revisión manual realizada');
  EXCEPTION WHEN check_violation THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'Un refund sin procedencia no habilita el cierre'; END IF;
END $$;
SELECT set_config('test.is_admin','false',true);
DO $$
DECLARE rejected boolean := false;
BEGIN
  BEGIN PERFORM public.close_game_recovery_incident('00000000-0000-0000-0000-000000000003','Revisión manual realizada');
  EXCEPTION WHEN insufficient_privilege THEN rejected := true; END;
  IF NOT rejected THEN RAISE EXCEPTION 'Un no administrador no debe cerrar'; END IF;
END $$;
SELECT set_config('test.is_admin','true',true);
UPDATE public.game_recovery_incidents SET status='closed',closed_at=now() WHERE id='00000000-0000-0000-0000-000000000003';
DO $$
DECLARE r jsonb;
BEGIN
  r := public.close_game_recovery_incident('00000000-0000-0000-0000-000000000003','Revisión manual realizada');
  IF r->>'already_closed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'El reintento de cierre anterior debe seguir siendo idempotente'; END IF;
  IF has_function_privilege('anon','public.close_game_recovery_incident(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.close_game_recovery_incident(uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'Grants alterados'; END IF;
END $$;
ROLLBACK;
