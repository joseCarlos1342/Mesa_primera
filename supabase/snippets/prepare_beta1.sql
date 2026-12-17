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
  -- Un volcado parcial puede conservar los nombres de las tablas y omitir controles.
  -- Comprobar la restauración antes de insertar la campaña. Ningún cliente
  -- ni servicio de aplicación accede directamente a estas tablas privadas.
  IF EXISTS (
    SELECT FROM (VALUES ('beta_session_fence'),('beta_sms_limits'),('beta_sms_attempts')) AS requerida(tabla)
    CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role'),('supabase_auth_admin')) AS acceso(rol)
    WHERE NOT EXISTS (
      SELECT FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND c.relname=requerida.tabla
        AND c.relkind='r' AND c.relrowsecurity
        AND NOT has_table_privilege(acceso.rol,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT has_any_column_privilege(acceso.rol,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
    )
  ) OR EXISTS (
    SELECT FROM (VALUES
      ('public.beta_session_fence','user_id','uuid'),
      ('public.beta_session_fence','session_started_at','timestamptz'),
      ('public.table_seats','beta_lease_id','uuid')
    ) AS requerida(tabla,columna,tipo)
    WHERE NOT EXISTS (
      SELECT FROM pg_attribute a WHERE a.attrelid=to_regclass(requerida.tabla)
        AND a.attname=requerida.columna AND a.atttypid=to_regtype(requerida.tipo)
        AND a.attnotnull AND NOT a.attisdropped
    )
  ) OR NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.beta_sms_limits')
      AND conname='beta_sms_budget_maxima' AND contype='c' AND convalidated
      AND pg_get_expr(conbin,conrelid)='((total_cap <= 150) AND (day_cap <= 30) AND (phone_cap <= 3))'
  ) THEN RAISE EXCEPTION 'Faltan controles de sesión o límites de SMS' USING ERRCODE='P0423'; END IF;

  -- La presencia de la tabla no garantiza que el motor y Auth puedan
  -- ejecutar sus funciones ni que el navegador tenga el acceso previsto.
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.rotate_my_profile_device()', 'uuid', 'authenticated'),
      ('public.recover_beta_seat(uuid,text,uuid,text)', 'boolean', 'service_role'),
      ('public.beta_reserve_sms(text,text,text)', 'uuid', 'service_role'),
      ('public.beta_before_signup(jsonb)', 'jsonb', 'supabase_auth_admin')
    ) AS requerida(firma,resultado,ejecutor)
    WHERE NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid=to_regprocedure(requerida.firma)
        AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']
        AND p.prorettype=to_regtype(requerida.resultado) AND NOT p.proretset
        AND has_function_privilege(requerida.ejecutor,p.oid,'EXECUTE')
        AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
        AND (requerida.ejecutor='authenticated' OR NOT has_function_privilege('authenticated',p.oid,'EXECUTE'))
        AND (requerida.ejecutor<>'supabase_auth_admin' OR NOT has_function_privilege('service_role',p.oid,'EXECUTE'))
        AND (requerida.ejecutor<>'service_role' OR NOT has_function_privilege('supabase_auth_admin',p.oid,'EXECUTE'))
    )
  ) THEN RAISE EXCEPTION 'Revisar las funciones de sesión, reserva y alta' USING ERRCODE='P0423'; END IF;

  -- pg_trigger.tgtype combina ROW=1, BEFORE=2, INSERT=4, DELETE=8, UPDATE=16 y TRUNCATE=32.
  -- AFTER no añade bits. Los recibos de deudas y bandas se comprueban al confirmar.
  IF EXISTS (
    SELECT FROM (VALUES
      ('auth.users','on_auth_user_created','handle_new_user',5),
      ('public.profiles','profile_retire_phone_alias','retire_phone_alias',19),
      ('public.profiles','beta_profile_ready','beta_welcome_on_profile_sync',17),
      ('public.tables','guard_beta_min_pique','beta_guard_min_pique',23),
      ('public.games','beta_guard_new_game','beta_guard_new_game',21),
      ('public.games','keep_beta_game_finished','beta_keep_game_finished',19),
      ('public.games','guard_beta_settlement','beta_guard_settlement',19),
      ('public.ledger','ledger_append_only_rows','ledger_reject_mutation',27),
      ('public.ledger','ledger_append_only_truncate','ledger_reject_mutation',34),
      ('public.ledger','guard_beta_game_entry','beta_guard_game_entry',7),
      ('public.ledger','guard_user_hand_limit','beta_guard_hand_limit',7),
      ('public.pique_banda_debts','guard_pending_hand_limit','beta_guard_hand_limit',7),
      ('public.ledger','guard_beta_debt_receipt','beta_guard_debt_receipt',5),
      ('public.ledger','guard_beta_debt_credit','beta_guard_debt_receipt',5),
      ('public.ledger','guard_beta_banda_credit','beta_guard_banda_credit',5),
      ('public.table_help_requests','beta_validate_help','beta_validate_help',23),
      ('public.table_help_requests','beta_help_quota','beta_support_quota',5),
      ('public.issue_tickets','beta_issue_quota','beta_support_quota',5),
      ('public.support_tickets','beta_ticket_quota','beta_support_quota',5),
      ('public.support_messages','beta_message_quota','beta_support_quota',5),
      ('public.support_attachments','beta_attachment_quota','beta_support_quota',5)
    ) AS requerido(tabla,nombre,funcion,tipo)
    WHERE NOT EXISTS (
      SELECT FROM pg_trigger t WHERE t.tgrelid=to_regclass(requerido.tabla)
        AND t.tgname=requerido.nombre AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
        AND t.tgtype=requerido.tipo
        AND t.tginitdeferred=(requerido.tabla='public.ledger' AND requerido.tipo=5)
        AND t.tgfoid=to_regprocedure('public.'||requerido.funcion||'()')
    )
  ) THEN RAISE EXCEPTION 'Faltan disparadores de la campaña' USING ERRCODE='P0423'; END IF;

  IF EXISTS (SELECT FROM public.feature_flags WHERE enabled OR cardinality(allowed_user_ids)>0)
     OR (SELECT count(*) FROM storage.buckets WHERE NOT public
         AND id IN ('support-attachments','deposits','issue-attachments','beta-voice'))<>4
     OR NOT EXISTS (SELECT FROM storage.buckets WHERE id='beta-voice'
         AND file_size_limit=2880044 AND allowed_mime_types=ARRAY['audio/wav'])
     OR EXISTS (SELECT FROM pg_class WHERE oid IN ('storage.objects'::regclass,'storage.buckets'::regclass)
         AND NOT relrowsecurity)
     OR EXISTS (
       -- Comparar la condición completa. Una política invertida o con OR true
       -- también podría mencionar el contenedor o la función de cuota.
       SELECT FROM (VALUES
         ('objects','beta_no_deposit_files','ALL',$p$(bucket_id <> 'deposits'::text)$p$),
         ('objects','beta_voice_private_objects','ALL',$p$(bucket_id <> 'beta-voice'::text)$p$),
         ('buckets','beta_voice_private_bucket','ALL',$p$(id <> 'beta-voice'::text)$p$),
         ('objects','beta_issue_files_mfa','SELECT',
          $p$((bucket_id <> 'issue-attachments'::text) OR ( SELECT ((public.is_admin() IS FALSE) OR ((auth.jwt() ->> 'aal'::text) = 'aal2'::text))))$p$),
         ('objects','beta_support_upload_limit','INSERT',
          $p$CASE WHEN (bucket_id = ANY (ARRAY['support-attachments'::text, 'issue-attachments'::text])) THEN ((owner_id = (auth.uid())::text) AND public.beta_support_upload_available()) ELSE true END$p$)
       ) AS requerida(tabla,nombre,comando,control)
       WHERE NOT EXISTS (
         SELECT FROM pg_policies p WHERE p.schemaname='storage' AND p.tablename=requerida.tabla
           AND p.policyname=requerida.nombre AND p.permissive='RESTRICTIVE' AND p.cmd=requerida.comando
           AND 'authenticated'=ANY(p.roles) AND (p.cmd<>'ALL' OR 'anon'=ANY(p.roles))
           AND (p.cmd='INSERT' OR p.qual=requerida.control)
           AND (p.cmd='SELECT' OR regexp_replace(btrim(p.with_check,E'\n '),E'\n *',' ','g')=requerida.control)
       )
     )
     OR has_table_privilege('authenticated','public.ledger','INSERT')
     OR has_table_privilege('service_role','public.wallets','UPDATE')
  THEN RAISE EXCEPTION 'Faltan controles de alta, privacidad o economía' USING ERRCODE='P0423'; END IF;
  INSERT INTO public.tables(name,game_type,max_players,table_category,lobby_slot,sort_order,
                            min_entry_cents,min_pique_cents,disabled_chips)
    SELECT 'Mesa #'||n,'primera_28',7,'common',n,n,5000000,500000,'{}'::bigint[]
    FROM generate_series(1,3) n;
  INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
    VALUES(destino,false,inicio,inicio+interval '720 hours');
  IF destino='beta1-demo' THEN
    -- La apertura de la campaña no autoriza por sí sola el envío de SMS.
    INSERT INTO public.beta_sms_limits(enabled,total_cap,day_cap,phone_cap)
      VALUES(false,150,30,3);
  END IF;
END $$;
