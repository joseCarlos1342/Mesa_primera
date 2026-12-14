\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'push_preferences_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('60000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,2) n;
INSERT INTO public.profiles(id,username) SELECT id,'pref_'||right(id::text,2) FROM auth.users;
INSERT INTO public.notifications(user_id,type,title,body,created_at)
  SELECT '60000000-0000-4000-8000-000000000001',kind,label,'Prueba',now()-age
  FROM (VALUES ('game_invite','invitación vencida',interval '16 minutes'),
               ('direct_message','mensaje vencido',interval '25 hours'),
               ('promo','recuperación vencida',interval '2 days'),
               ('promo','en curso',interval '2 days'),
               ('promo','fallo histórico',interval '2 days'),
               ('promo','aceptado',interval '2 days'),
               ('game_invite','invitación vigente',interval '14 minutes'),
               ('direct_message','mensaje vigente',interval '23 hours')) f(kind,label,age);
UPDATE public.notification_outbox o SET status='processing',claim_token=gen_random_uuid(),
  claimed_at=CASE WHEN n.title='en curso' THEN now() ELSE now()-interval '6 minutes' END
  FROM public.notifications n WHERE n.id=o.notification_id AND n.title IN ('en curso','recuperación vencida');
UPDATE public.notification_outbox o SET status=CASE WHEN n.title='aceptado' THEN 'accepted' ELSE 'failed' END
  FROM public.notifications n WHERE n.id=o.notification_id AND n.title IN ('aceptado','fallo histórico');
DO $$ BEGIN
  IF (SELECT array_agg(title ORDER BY title) FROM public.claim_notification_outbox(50))
    IS DISTINCT FROM ARRAY['invitación vigente','mensaje vigente'] THEN RAISE EXCEPTION 'Se entregó un aviso vencido'; END IF;
  IF (SELECT count(*) FROM public.notification_outbox WHERE status='skipped' AND last_error='expired'
       AND claim_token IS NULL AND attempts=0)<>3 THEN RAISE EXCEPTION 'Caducidad mal registrada'; END IF;
  IF (SELECT count(*) FROM public.notification_outbox WHERE status IN ('accepted','failed'))<>2
    OR (SELECT count(*) FROM public.notification_outbox WHERE status='processing')<>3
    THEN RAISE EXCEPTION 'Alteró estados finales o una reserva vigente'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"60000000-0000-4000-8000-000000000001"}';
INSERT INTO public.push_preferences(user_id,category,enabled) VALUES(auth.uid(),'invites',false),(auth.uid(),'wallet',false);
DO $$ BEGIN
  BEGIN
    INSERT INTO public.push_preferences(user_id,category,enabled) VALUES('60000000-0000-4000-8000-000000000002','invites',false);
    RAISE EXCEPTION 'Editó otra cuenta';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.push_preferences(user_id,category,enabled) VALUES(auth.uid(),'sin_categoria',false);
    RAISE EXCEPTION 'Categoría desconocida';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM public.claim_notification_outbox(50);
    RAISE EXCEPTION 'El jugador puede reservar push';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims='{"sub":"60000000-0000-4000-8000-000000000002"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.push_preferences) THEN RAISE EXCEPTION 'Leyó preferencias ajenas'; END IF;
  UPDATE public.push_preferences SET enabled=true;
  IF FOUND THEN RAISE EXCEPTION 'Alteró preferencias ajenas'; END IF;
END $$;
RESET ROLE;
INSERT INTO public.notifications(user_id,type,title,body)
  SELECT id,'game_invite','invitación '||right(id::text,1),'Prueba' FROM auth.users;
INSERT INTO public.notifications(user_id,type,title,body)
  VALUES('60000000-0000-4000-8000-000000000001','transfer_received','transferencia','Prueba');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"60000000-0000-4000-8000-000000000001"}';
INSERT INTO public.push_preferences(user_id,category,enabled) VALUES(auth.uid(),'invites',true)
  ON CONFLICT(user_id,category) DO UPDATE SET enabled=excluded.enabled,category=excluded.category,user_id=excluded.user_id
  RETURNING user_id,category,enabled;
RESET ROLE;
INSERT INTO public.notifications(user_id,type,title,body)
  VALUES('60000000-0000-4000-8000-000000000001','game_invite','nueva','Prueba');
DO $$ BEGIN
  IF (SELECT array_agg(title ORDER BY title) FROM public.claim_notification_outbox(50))
    IS DISTINCT FROM ARRAY['invitación 2','nueva'] THEN RAISE EXCEPTION 'Silencio o reactivación incorrectos'; END IF;
  IF (SELECT count(*) FROM public.notifications)<>12 OR EXISTS(SELECT FROM public.notifications WHERE read_at IS NOT NULL)
    THEN RAISE EXCEPTION 'El filtro cambió la bandeja'; END IF;
  IF (SELECT count(*) FROM public.notification_outbox WHERE status='skipped' AND last_error='muted')<>2
    OR EXISTS (SELECT FROM public.claim_notification_outbox(50)) THEN RAISE EXCEPTION 'Reenvío de silenciados'; END IF;
END $$;
ROLLBACK;
