\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('local',true,now()-interval '1 hour',now()+interval '1 day');
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','supabase_auth_admin'] LOOP
    IF has_table_privilege(r,'public.beta_sms_limits','SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege(r,'public.beta_sms_attempts','SELECT,INSERT,UPDATE,DELETE')
       OR has_function_privilege(r,'public.beta_reserve_sms(text,text,text)','EXECUTE') <> (r='service_role')
       OR has_function_privilege(r,'public.beta_before_signup(jsonb)','EXECUTE') <> (r='supabase_auth_admin')
    THEN RAISE EXCEPTION 'Permisos SMS incorrectos para %',r; END IF;
  END LOOP;
  IF public.beta_reserve_sms('local','+573000000000','register') IS NOT NULL THEN
    RAISE EXCEPTION 'Envía sin límites definidos';
  END IF;
END $$;
INSERT INTO public.beta_sms_limits(total_cap,day_cap,phone_cap) VALUES (4,3,1);
DO $$ DECLARE
  ticket uuid; event jsonb; phone text:='+573000000000';
BEGIN
  IF public.beta_reserve_sms('local',phone,'register') IS NOT NULL THEN RAISE EXCEPTION 'Activo por defecto'; END IF;
  UPDATE public.beta_sms_limits SET enabled=true;
  IF public.beta_reserve_sms('beta1-demo',phone,'register') IS NOT NULL
    OR public.beta_reserve_sms('local','+571000000000','login') IS NOT NULL
    OR public.beta_reserve_sms('local',phone,'otro') IS NOT NULL
    OR public.beta_reserve_sms('local',phone,NULL) IS NOT NULL
  THEN RAISE EXCEPTION 'Aceptó solicitud inválida'; END IF;
  ticket:=public.beta_reserve_sms('local',phone,'register');
  IF ticket IS NULL OR public.beta_reserve_sms('local',phone,'resend') IS NOT NULL THEN
    RAISE EXCEPTION 'Falló cuota compartida'; END IF;
  event:=jsonb_build_object('user',jsonb_build_object('phone',substring(phone from 2),
    'user_metadata',jsonb_build_object('beta1_ticket',ticket)));
  IF NOT (public.beta_before_signup('{}') ? 'error')
     OR NOT (public.beta_before_signup(event#-'{user,user_metadata,beta1_ticket}') ? 'error')
     OR NOT (public.beta_before_signup(jsonb_set(event,'{user,phone}','"573000000001"')) ? 'error')
     OR NOT (public.beta_before_signup(jsonb_set(event,'{user,email}','"x@example.invalid"')) ? 'error')
  THEN RAISE EXCEPTION 'Alta sin autorización'; END IF;
  UPDATE public.beta_campaign SET enabled=false;
  IF NOT (public.beta_before_signup(event) ? 'error')
     OR public.beta_reserve_sms('local','+573000000004','register') IS NOT NULL THEN RAISE EXCEPTION 'Campaña cerrada'; END IF;
  UPDATE public.beta_campaign SET enabled=true;
  IF public.beta_before_signup(event) IS DISTINCT FROM '{}'::jsonb
     OR NOT (public.beta_before_signup(event) ? 'error') THEN RAISE EXCEPTION 'Consumo único'; END IF;
  ticket:=public.beta_reserve_sms('local','+573000000001','login');
  event:=jsonb_set(jsonb_set(event,'{user,phone}','"+573000000001"'),'{user,user_metadata,beta1_ticket}',to_jsonb(ticket));
  IF ticket IS NULL OR NOT (public.beta_before_signup(event) ? 'error') THEN RAISE EXCEPTION 'Alta con permiso de acceso'; END IF;
  ticket:=public.beta_reserve_sms('local','+573000000002','register');
  IF ticket IS NULL OR public.beta_reserve_sms('local','+573000000003','recovery') IS NOT NULL THEN RAISE EXCEPTION 'Cuota diaria'; END IF;
  UPDATE public.beta_sms_attempts SET requested_at=now()-interval '25 hours';
  event:=jsonb_set(jsonb_set(event,'{user,phone}','"+573000000002"'),'{user,user_metadata,beta1_ticket}',to_jsonb(ticket));
  IF NOT (public.beta_before_signup(event) ? 'error') THEN RAISE EXCEPTION 'Permiso vencido'; END IF;
  IF public.beta_reserve_sms('local',phone,'phone_change') IS NULL
     OR public.beta_reserve_sms('local','+573000000003','recovery') IS NOT NULL THEN RAISE EXCEPTION 'Cuota total'; END IF;
END $$;
ROLLBACK;
