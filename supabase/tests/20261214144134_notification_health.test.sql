\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'notification_health_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local'; END IF;
END $$;
INSERT INTO auth.users(id) SELECT ('70000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role)
  SELECT id,'health_'||right(id::text,1),(CASE WHEN right(id::text,1)='1' THEN 'player' ELSE 'admin' END)::public.user_role FROM auth.users;
DO $$ BEGIN
  IF to_regprocedure('public.monitor_notification_delivery()') IS NULL THEN
    RAISE EXCEPTION 'Falta supervisión del dispatcher'; END IF;
  IF has_function_privilege('authenticated','public.monitor_notification_delivery()','EXECUTE')
    OR has_function_privilege('anon','public.monitor_notification_delivery()','EXECUTE')
    THEN RAISE EXCEPTION 'La supervisión es solo del motor'; END IF;
END $$;
INSERT INTO public.server_alerts(severity,category,title,message,metadata,created_at,resolved)
  VALUES ('critical','privado','privado','privado','{"contenido":"privado"}',now()-interval '2 days',false),
         ('critical','privado','privado','privado','{}',now(),true),
         ('warning','privado','privado','privado','{}',now(),false);
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF public.monitor_notification_delivery() IS DISTINCT FROM '{"delivery":"ok","critical":false}'::jsonb
    THEN RAISE EXCEPTION 'Alerta histórica o sin actividad'; END IF;
END $$;
INSERT INTO public.server_alerts(severity,category,title,message,metadata)
  SELECT 'critical','privado','privado','privado','{"contenido":"privado"}'::jsonb FROM generate_series(1,2);
DO $$ BEGIN
  IF public.monitor_notification_delivery() IS DISTINCT FROM '{"delivery":"ok","critical":true}'::jsonb
     OR public.monitor_notification_delivery() IS DISTINCT FROM '{"delivery":"ok","critical":false}'::jsonb
    THEN RAISE EXCEPTION 'No se consumió el lote una vez'; END IF;
  IF (SELECT count(DISTINCT user_id) FROM public.notifications WHERE type='server_alert')<>2
    OR (SELECT count(*) FROM public.notifications)<>2
    OR EXISTS(SELECT FROM public.notifications n JOIN public.profiles p ON n.user_id=p.id
       WHERE p.role<>'admin' OR to_jsonb(n)::text LIKE '%privado%')
    OR EXISTS(SELECT FROM public.notification_outbox)
    THEN RAISE EXCEPTION 'Aviso crítico duplicado, expuesto o recursivo'; END IF;
END $$;
RESET ROLE;
INSERT INTO public.notifications(user_id,type,title,body)
  SELECT id,'game_invite','prueba','prueba' FROM public.profiles CROSS JOIN generate_series(1,3) WHERE role='player';
UPDATE public.notification_outbox SET available_at=now()-interval '6 minutes';
DO $$ BEGIN
  IF public.monitor_notification_delivery()->>'delivery' IS DISTINCT FROM 'stalled'
    THEN RAISE EXCEPTION 'No detectó pendientes sin progreso'; END IF;
  UPDATE public.notification_outbox SET status='processing',claimed_at=now();
  IF public.monitor_notification_delivery()->>'delivery' IS DISTINCT FROM 'ok'
    THEN RAISE EXCEPTION 'Confundió reservas vigentes con atraso'; END IF;
  UPDATE public.notification_outbox SET claimed_at=now()-interval '6 minutes';
  IF public.monitor_notification_delivery()->>'delivery' IS DISTINCT FROM 'stalled'
    THEN RAISE EXCEPTION 'No detectó reservas abandonadas'; END IF;
  UPDATE public.notification_outbox SET status='failed',failed_at=now();
  IF public.monitor_notification_delivery()->>'delivery' IS DISTINCT FROM 'failed'
    THEN RAISE EXCEPTION 'No detectó fallos consecutivos'; END IF;
  UPDATE public.notification_outbox SET failed_at=now()-interval '1 day';
  IF public.monitor_notification_delivery()->>'delivery' IS DISTINCT FROM 'ok'
    THEN RAISE EXCEPTION 'Alertó por fallos históricos'; END IF;
END $$;
ROLLBACK;
