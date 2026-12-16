\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'notification_read_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere PostgreSQL desechable'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES
 ('40000000-0000-4000-8000-000000000001'),('40000000-0000-4000-8000-000000000002');
INSERT INTO public.profiles(id,username) SELECT id,'notif_'||right(id::text,2) FROM auth.users
 WHERE id::text LIKE '40000000-0000-4000-8000-%';
INSERT INTO public.notifications(id,user_id,type,title,body)
SELECT id,id,'game_invite','Prueba','Prueba' FROM auth.users WHERE id::text LIKE '40000000-0000-4000-8000-%';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"40000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ DECLARE first_read timestamptz; BEGIN
  UPDATE public.notifications SET is_read=true WHERE id=auth.uid() RETURNING read_at INTO first_read;
  IF first_read IS NULL THEN RAISE EXCEPTION 'La lectura antigua no persiste en read_at'; END IF;
  UPDATE public.notifications SET is_read=false,read_at=NULL WHERE id=auth.uid();
  IF NOT EXISTS (SELECT FROM public.notifications WHERE id=auth.uid() AND is_read AND read_at=first_read)
    THEN RAISE EXCEPTION 'Un reintento deshizo la lectura'; END IF;
  UPDATE public.notifications SET read_at=now() WHERE id='40000000-0000-4000-8000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'Modificó un aviso ajeno'; END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"40000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  UPDATE public.notifications SET read_at='2099-01-01' WHERE id=auth.uid();
  IF NOT EXISTS (SELECT FROM public.notifications WHERE id=auth.uid() AND is_read
     AND read_at BETWEEN transaction_timestamp() AND clock_timestamp())
    THEN RAISE EXCEPTION 'Lectura sin indicador o sin fecha de servidor'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.notification_outbox WHERE notification_id::text LIKE '40000000-0000-4000-8000-%') <> 2
    THEN RAISE EXCEPTION 'Se alteró la cola de avisos'; END IF;
END $$;
-- Un evento, una fila y una entrada de outbox, incluso con la web anterior.
INSERT INTO public.friendships(user_id,friend_id) VALUES
 ('40000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"40000000-0000-4000-8000-000000000001"}';
DO $$ DECLARE peer uuid := '40000000-0000-4000-8000-000000000002'; BEGIN
  IF public.notify_social_user(peer,'friend_request') IS NULL THEN
    RAISE EXCEPTION 'Falta la referencia del aviso original'; END IF;
  BEGIN
    PERFORM public.notify_social_user(peer,'game_invite');
    RAISE EXCEPTION 'Invitación sin amistad aceptada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"40000000-0000-4000-8000-000000000002"}';
UPDATE public.friendships SET status='accepted' WHERE friend_id=auth.uid();
DO $$ BEGIN
  IF public.notify_social_user('40000000-0000-4000-8000-000000000001','friend_accepted') IS NULL THEN
    RAISE EXCEPTION 'Falta la referencia de la aceptación'; END IF;
END $$;
SELECT public.notify_social_user('40000000-0000-4000-8000-000000000001','game_invite');
RESET ROLE;
DO $$
DECLARE player uuid := '40000000-0000-4000-8000-000000000001';
        peer uuid := '40000000-0000-4000-8000-000000000002';
        kind text;
BEGIN
  INSERT INTO public.deposit_requests(user_id,amount_cents) VALUES(player,1000000);
  INSERT INTO public.withdrawal_requests(user_id,amount_cents) VALUES(player,1000000);
  UPDATE public.deposit_requests SET status='rejected' WHERE user_id=player;
  UPDATE public.withdrawal_requests SET status='rejected' WHERE user_id=player;
  FOREACH kind IN ARRAY ARRAY['friend_request','friend_accepted','game_invite','deposit_pending',
    'withdrawal_pending','deposit_failed','withdrawal_failed'] LOOP
    IF (SELECT count(*) FROM public.notifications n JOIN public.notification_outbox o ON o.notification_id=n.id
        WHERE n.user_id=CASE WHEN kind='friend_request' THEN peer ELSE player END
          AND n.type=kind AND n.id NOT IN (player,peer)) <> 1
      THEN RAISE EXCEPTION 'Aviso ausente o duplicado: %', kind; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM public.notifications WHERE user_id=player AND type IN ('deposit_rejected','withdrawal_rejected'))
    THEN RAISE EXCEPTION 'Segundo productor de rechazo'; END IF;
END $$;
ROLLBACK;
