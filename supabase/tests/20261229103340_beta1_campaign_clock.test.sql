\set ON_ERROR_STOP on
BEGIN;
-- No hay acceso a la tabla de campaña ni a su reloj desde el navegador.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM public.beta_campaign_clock('local');
  RAISE EXCEPTION 'El visitante pudo consultar la función privada';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM public.beta_campaign_clock('local');
  RAISE EXCEPTION 'La cuenta autenticada pudo consultar la función privada';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

DO $$
DECLARE
  stamp timestamptz := statement_timestamp();
BEGIN
  IF public.beta_campaign_clock('local') IS NOT NULL THEN
    RAISE EXCEPTION 'Sin campaña no hay fecha de cierre confirmada';
  END IF;
  INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
    VALUES('local',true,stamp + interval '1 hour',stamp + interval '30 days');
  IF public.beta_campaign_clock('beta1-demo') IS NOT NULL OR public.beta_campaign_clock(NULL) IS NOT NULL
    OR public.beta_campaign_clock('local') IS DISTINCT FROM '{"phase":"upcoming","next_ms":3600000}'::jsonb
  THEN RAISE EXCEPTION 'Falló el aislamiento de destino o la espera antes de abrir'; END IF;
  UPDATE public.beta_campaign SET starts_at=stamp;
  IF public.beta_campaign_clock('local') IS DISTINCT FROM '{"phase":"open","next_ms":2592000000}'::jsonb
    OR NOT public.beta_campaign_active('local')
  THEN RAISE EXCEPTION 'La apertura debe incluir el instante inicial'; END IF;
  UPDATE public.beta_campaign SET enabled=false, ends_at=stamp+interval '0.1 milliseconds';
  IF public.beta_campaign_clock('local') IS DISTINCT FROM '{"phase":"paused","next_ms":1}'::jsonb
  THEN RAISE EXCEPTION 'Una pausa no indica el cierre definitivo'; END IF;
  UPDATE public.beta_campaign SET starts_at=stamp-interval '1 hour', ends_at=stamp;
  IF public.beta_campaign_clock('local') IS DISTINCT FROM '{"phase":"ended"}'::jsonb
    OR public.beta_campaign_active('local')
  THEN RAISE EXCEPTION 'El instante final ya pertenece al cierre'; END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
BEGIN
  IF public.beta_campaign_clock('local') IS DISTINCT FROM '{"phase":"ended"}'::jsonb
    OR has_table_privilege(current_user,'public.beta_campaign','SELECT')
  THEN RAISE EXCEPTION 'El servidor solo necesita conocer el estado del calendario'; END IF;
END $$;
ROLLBACK;
