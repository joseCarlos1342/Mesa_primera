BEGIN;
-- El operador puede pausar o reducir los máximos sin cambiar la política.
ALTER TABLE public.beta_sms_limits ADD CONSTRAINT beta_sms_budget_maxima
  CHECK (total_cap<=150 AND day_cap<=30 AND phone_cap<=3);

CREATE OR REPLACE FUNCTION public.beta_reserve_sms(p_target text,p_phone text,p_purpose text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  limits public.beta_sms_limits%ROWTYPE;
  number_hash bytea;
  campaign_start timestamptz;
  checked_at timestamptz;
  cutoff timestamptz;
  registration_cap integer;
  ticket_id uuid;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+573[0-9]{9}$' OR p_purpose IS NULL
    OR p_purpose NOT IN ('register','login','recovery','resend','phone_change') THEN RETURN NULL; END IF;
  SELECT * INTO limits FROM public.beta_sms_limits WHERE enabled FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT starts_at INTO campaign_start FROM public.beta_campaign WHERE target=p_target AND enabled
    AND starts_at<=clock_timestamp() AND ends_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  number_hash:=sha256(convert_to(limits.salt::text||substring(p_phone FROM 2),'UTF8'));
  checked_at:=clock_timestamp();
  cutoff:=checked_at-interval '24 hours';
  -- Tres mesas al abrir. Acumular las otras 99 altas en 29 tramos de 24 h
  -- desde el inicio. Una prórroga nunca reinicia ni amplía el presupuesto.
  registration_cap:=21 + 99 * least(29,floor(extract(epoch FROM (checked_at-campaign_start))/86400))::int / 29;
  -- Las 30 solicitudes restantes se reservan para acceso y asistencia.
  -- Contar después del bloqueo para incluir al último solicitante confirmado.
  IF (SELECT count(*)>=limits.total_cap
         OR count(*) FILTER (WHERE (purpose='register')=(p_purpose='register'))
              >=CASE WHEN p_purpose='register' THEN registration_cap ELSE 30 END
         OR count(*) FILTER (WHERE requested_at>cutoff)>=limits.day_cap
         OR count(*) FILTER (WHERE requested_at>cutoff AND phone_hash=number_hash)>=limits.phone_cap
      FROM public.beta_sms_attempts) THEN RETURN NULL; END IF;
  INSERT INTO public.beta_sms_attempts(phone_hash,purpose) VALUES(number_hash,p_purpose)
    RETURNING ticket INTO ticket_id;
  RETURN ticket_id;
END $$;
REVOKE ALL ON FUNCTION public.beta_reserve_sms(text,text,text) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.beta_reserve_sms(text,text,text) TO service_role;

COMMIT;
