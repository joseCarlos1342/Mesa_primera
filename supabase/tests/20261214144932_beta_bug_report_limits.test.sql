\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_reports_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('80000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,2) n;
INSERT INTO public.profiles(id,username) SELECT id,'report_'||right(id::text,1) FROM auth.users;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"80000000-0000-4000-8000-000000000001"}';
DO $$ DECLARE r jsonb; BEGIN
  r := public.create_support_issue('beta_bug','[Bug beta · Mesa] Audio');
  IF r->>'ticket_id' IS NULL OR r->>'message_id' IS NULL THEN RAISE EXCEPTION 'Reporte no creado'; END IF;
  IF public.create_support_issue('beta_bug','[Bug beta · Mesa] Audio','privado')->>'success' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'Aceptó datos adicionales'; END IF;
  PERFORM public.create_support_issue('beta_bug','[Bug beta · Inicio] Perfil');
  PERFORM public.create_support_issue('beta_bug','[Bug beta · Lobby] Mesas');
  IF public.create_support_issue('beta_bug','[Bug beta · Mesa] Otro')->>'code' IS DISTINCT FROM 'beta_limit'
    THEN RAISE EXCEPTION 'No se aplicó la cuota'; END IF;
  IF public.create_support_issue('beta_bug','[Bug beta · Mesa] Audio') IS DISTINCT FROM r
    THEN RAISE EXCEPTION 'El reintento no devolvió la referencia inicial'; END IF;
  IF (SELECT count(*) FROM public.issue_ticket_messages)<>3
    OR public.create_support_issue('other','Otro problema')->>'success' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Se duplicó un aviso o se bloqueó el soporte ordinario'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"sub":"80000000-0000-4000-8000-000000000002"}';
DO $$ BEGIN
  IF public.create_support_issue('beta_bug','[Bug beta · Mesa] Audio')->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Cuota compartida entre cuentas';
  END IF;
  IF (SELECT count(*) FROM public.issue_tickets WHERE user_id=auth.uid())<>1 THEN
    RAISE EXCEPTION 'Cuota compartida entre cuentas';
  END IF;
END $$;
ROLLBACK;
