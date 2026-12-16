\set ON_ERROR_STOP on
BEGIN;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('beta1-demo',true,now()-interval '1 minute',now()+interval '30 days');
INSERT INTO public.beta_sms_limits(enabled,total_cap,day_cap,phone_cap) VALUES(true,150,30,3);
DO $$ DECLARE
  day_index integer;
  allowed integer;
  used integer:=0;
  phone text:='+573000000000';
BEGIN
  -- Simular los 30 días sin esperar ni contactar con Auth.
  FOR day_index IN 0..29 LOOP
    UPDATE public.beta_campaign SET starts_at=now()-interval '1 minute'-day_index*interval '24 hours';
    UPDATE public.beta_sms_attempts SET requested_at=requested_at-interval '24 hours';
    allowed:=21+floor(99.0*day_index/29);
    WHILE used<allowed LOOP
      IF public.beta_reserve_sms('beta1-demo','+573'||lpad(used::text,9,'0'),'register') IS NULL
      THEN RAISE EXCEPTION 'Alta bloqueada antes del límite el día %',day_index+1; END IF;
      used:=used+1;
    END LOOP;
    IF public.beta_reserve_sms('beta1-demo',phone,'register') IS NOT NULL
    THEN RAISE EXCEPTION 'Adelantó altas futuras el día %',day_index+1; END IF;
    IF day_index=0 THEN
      IF public.beta_reserve_sms('beta1-demo',phone,'resend') IS NULL
         OR public.beta_reserve_sms('beta1-demo',phone,'login') IS NULL
         OR public.beta_reserve_sms('beta1-demo',phone,'recovery') IS NOT NULL
      THEN RAISE EXCEPTION 'Reserva o límite compartido del celular incorrecto'; END IF;
    END IF;
  END LOOP;
  IF used<>120 OR (SELECT count(*) FROM public.beta_sms_attempts)<>122
  THEN RAISE EXCEPTION 'Consumo mensual incorrecto'; END IF;
  UPDATE public.beta_sms_limits SET enabled=false;
  IF public.beta_reserve_sms('beta1-demo',phone,'phone_change') IS NOT NULL
  THEN RAISE EXCEPTION 'No respetó la pausa'; END IF;
  UPDATE public.beta_sms_limits SET enabled=true;
  IF public.beta_reserve_sms('beta1-demo',phone,'register') IS NOT NULL
     OR public.beta_reserve_sms('beta1-demo',phone,'phone_change') IS NULL
  THEN RAISE EXCEPTION 'Reinició el cupo de altas o perdió la reserva al reanudar'; END IF;
END $$;
ROLLBACK;

BEGIN;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('beta1-demo',true,now()-interval '15 days',now()+interval '15 days');
INSERT INTO public.beta_sms_limits(enabled,total_cap,day_cap,phone_cap) VALUES(true,150,30,3);
DO $$ BEGIN
  FOR i IN 1..30 LOOP
    IF public.beta_reserve_sms('beta1-demo','+573'||lpad(i::text,9,'0'),'recovery') IS NULL
    THEN RAISE EXCEPTION 'Bloqueó una recuperación válida'; END IF;
  END LOOP;
  IF public.beta_reserve_sms('beta1-demo','+573000000000','register') IS NOT NULL
  THEN RAISE EXCEPTION 'Excedió el máximo de 24 horas'; END IF;
  UPDATE public.beta_sms_attempts SET requested_at=now()-interval '25 hours';
  IF public.beta_reserve_sms('beta1-demo','+573000000000','login') IS NOT NULL
  THEN RAISE EXCEPTION 'Consumió las altas con otro propósito'; END IF;
  FOR i IN 1..30 LOOP
    IF public.beta_reserve_sms('beta1-demo','+573'||lpad(i::text,9,'0'),'register') IS NULL
    THEN RAISE EXCEPTION 'Perdió altas acumuladas'; END IF;
  END LOOP;
  BEGIN
    UPDATE public.beta_sms_limits SET total_cap=151;
    RAISE EXCEPTION 'Permitió ampliar el presupuesto sin revisión';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.beta_sms_limits SET day_cap=31;
    RAISE EXCEPTION 'Permitió exceder el máximo diario';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.beta_sms_limits SET phone_cap=4;
    RAISE EXCEPTION 'Permitió exceder el máximo por número';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
ROLLBACK;
