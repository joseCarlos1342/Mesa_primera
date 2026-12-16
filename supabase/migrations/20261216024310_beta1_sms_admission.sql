BEGIN;
-- El operador configura la única campaña. No inferir un número de SMS del saldo en USD.
CREATE TABLE public.beta_sms_limits (
  campaign text PRIMARY KEY DEFAULT 'beta1-demo' REFERENCES public.beta_campaign(campaign),
  enabled boolean NOT NULL DEFAULT false,
  total_cap integer NOT NULL CHECK (total_cap>0),
  day_cap integer NOT NULL CHECK (day_cap BETWEEN 1 AND total_cap),
  phone_cap integer NOT NULL CHECK (phone_cap BETWEEN 1 AND day_cap),
  salt uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE TABLE public.beta_sms_attempts (
  ticket uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  phone_hash bytea NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('register','login','recovery','resend','phone_change')),
  redeemed boolean NOT NULL DEFAULT false
);
ALTER TABLE public.beta_sms_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.beta_sms_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_sms_limits, public.beta_sms_attempts FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

-- Cada reserva confirmada cuenta aunque el proveedor no responda. Serializar los
-- cambios sobre la misma fila incluso con dos procesos web y distintos teléfonos.
CREATE FUNCTION public.beta_reserve_sms(p_target text,p_phone text,p_purpose text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  limits public.beta_sms_limits%ROWTYPE;
  number_hash bytea;
  cutoff timestamptz;
  ticket_id uuid;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+573[0-9]{9}$' OR p_purpose IS NULL
    OR p_purpose NOT IN ('register','login','recovery','resend','phone_change') THEN RETURN NULL; END IF;
  SELECT * INTO limits FROM public.beta_sms_limits WHERE enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM FROM public.beta_campaign WHERE target=p_target AND enabled
    AND starts_at<=clock_timestamp() AND ends_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  number_hash:=sha256(convert_to(limits.salt::text||substring(p_phone FROM 2),'UTF8'));
  cutoff:=clock_timestamp()-interval '24 hours';
  IF (SELECT count(*)>=limits.total_cap
         OR count(*) FILTER (WHERE requested_at>cutoff)>=limits.day_cap
         OR count(*) FILTER (WHERE requested_at>cutoff AND phone_hash=number_hash)>=limits.phone_cap
      FROM public.beta_sms_attempts) THEN RETURN NULL; END IF;
  INSERT INTO public.beta_sms_attempts(phone_hash,purpose) VALUES(number_hash,p_purpose)
    RETURNING ticket INTO ticket_id;
  RETURN ticket_id;
END $$;
REVOKE ALL ON FUNCTION public.beta_reserve_sms(text,text,text) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.beta_reserve_sms(text,text,text) TO service_role;

-- Hook Before User Created. Los metadatos del cliente no conceden permiso por
-- sí solos. Solo sirve un recibo reciente de alta para el mismo número.
CREATE FUNCTION public.beta_before_signup(event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  phone text:=event#>>'{user,phone}';
  receipt text:=event#>>'{user,user_metadata,beta1_ticket}';
  denied constant jsonb:='{"error":{"http_code":403,"message":"Registro no autorizado. Inicia el registro desde la web."}}';
BEGIN
  IF phone IS NULL OR phone !~ '^\+?573[0-9]{9}$' OR coalesce(event#>>'{user,email}','')<>''
     OR receipt IS NULL OR receipt !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RETURN denied; END IF;
  UPDATE public.beta_sms_attempts a SET redeemed=true
    FROM public.beta_sms_limits l JOIN public.beta_campaign c USING (campaign)
    WHERE a.ticket=receipt::uuid AND a.purpose='register' AND NOT a.redeemed
      AND a.phone_hash=sha256(convert_to(l.salt::text||ltrim(phone,'+'),'UTF8'))
      AND a.requested_at>clock_timestamp()-interval '90 seconds'
      AND l.enabled AND c.enabled AND c.starts_at<=clock_timestamp() AND c.ends_at>clock_timestamp();
  IF NOT FOUND THEN RETURN denied; END IF;
  RETURN '{}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.beta_before_signup(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.beta_before_signup(jsonb) TO supabase_auth_admin;
COMMIT;
