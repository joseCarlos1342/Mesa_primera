-- Preparación explícita en una sesión de mantenimiento. No se ejecuta al migrar.
-- La función temporal desaparece al cerrar la sesión. Nunca abre el acceso.
CREATE OR REPLACE FUNCTION pg_temp.prepare_beta1(destino text, inicio timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  rel regclass;
  ocupada boolean;
BEGIN
  IF destino IS NULL OR destino NOT IN ('local','beta1-demo') OR inicio IS NULL OR NOT isfinite(inicio)
     OR (destino='beta1-demo' AND inicio<=clock_timestamp()) THEN
    RAISE EXCEPTION 'Indicar destino y fecha futura de la beta' USING ERRCODE='22023';
  END IF;
  LOCK TABLE public.beta_campaign, public.tables IN EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.beta_campaign) THEN
    RAISE EXCEPTION 'Ya hay una campaña. No se reinician plazos ni cupos' USING ERRCODE='P0421';
  END IF;
  -- El corte de escritores es previo. La preparación tampoco importa ni borra filas.
  IF EXISTS (SELECT FROM auth.users) OR EXISTS (SELECT FROM storage.objects)
    OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
               AND relkind IN ('r','p') AND NOT relrowsecurity) THEN
    RAISE EXCEPTION 'Revisar identidades, objetos y RLS' USING ERRCODE='P0422';
  END IF;
  FOR rel IN SELECT oid::regclass FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')
      AND relname NOT IN ('feature_flags','bonus_tiers')
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM %s)',rel) INTO ocupada;
    IF ocupada THEN RAISE EXCEPTION 'Proyecto con datos anteriores' USING ERRCODE='P0422'; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM public.feature_flags WHERE enabled OR cardinality(allowed_user_ids)>0)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='auth.users'::regclass
        AND tgname='on_auth_user_created' AND tgenabled IN ('O','A')
        AND tgfoid='public.handle_new_user()'::regprocedure)
     OR (SELECT count(*) FROM storage.buckets WHERE NOT public
         AND id IN ('support-attachments','deposits','issue-attachments','beta-voice'))<>4
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.table_help_requests'::regclass
         AND tgname='beta_validate_help' AND tgenabled IN ('O','A'))
     OR has_table_privilege('authenticated','public.ledger','INSERT')
     OR has_table_privilege('service_role','public.wallets','UPDATE')
  THEN RAISE EXCEPTION 'Faltan controles de alta, privacidad o economía' USING ERRCODE='P0423'; END IF;
  INSERT INTO public.tables(name,game_type,max_players,table_category,lobby_slot,sort_order,
                            min_entry_cents,min_pique_cents,disabled_chips)
    SELECT 'Mesa #'||n,'primera_28',7,'common',n,n,5000000,500000,'{}'::bigint[]
    FROM generate_series(1,3) n;
  INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
    VALUES(destino,false,inicio,inicio+interval '720 hours');
END $$;
