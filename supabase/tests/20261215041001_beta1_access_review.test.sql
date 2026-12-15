\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'beta_access_review' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon local beta_access_review';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth, extensions TO authenticated;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
INSERT INTO auth.users(id) SELECT ('41000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,4) n;
UPDATE auth.users SET phone='573000000099', phone_confirmed_at=now()
  WHERE id='41000000-0000-4000-8000-000000000001';
INSERT INTO public.profiles(id,username,phone,role) VALUES
  ('41000000-0000-4000-8000-000000000001','573000000001','+573000000001','player'),
  ('41000000-0000-4000-8000-000000000002','1234567890','+573000000002','player'),
  ('41000000-0000-4000-8000-000000000003','adminAcceso',NULL,'admin'),
  ('41000000-0000-4000-8000-000000000004','3000000004','+573000000004','player');
INSERT INTO public.friendships(id,user_id,friend_id) VALUES
  ('41000000-0000-4000-8000-000000000005','41000000-0000-4000-8000-000000000001','41000000-0000-4000-8000-000000000002');
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '1 hour');
INSERT INTO public.tables(id,name,game_type,table_category,max_players)
  VALUES ('41000000-0000-4000-8000-000000000006','Historial','primera','custom',3);
INSERT INTO public.games(id,table_id,status) VALUES
  ('41000000-0000-4000-8000-000000000007','41000000-0000-4000-8000-000000000006','finished'),
  ('41000000-0000-4000-8000-000000000008','41000000-0000-4000-8000-000000000006','in_progress');
INSERT INTO public.game_replays(game_id,players,timeline,rng_seed)
  SELECT id,'[{"userId":"41000000-0000-4000-8000-000000000001"}]','[]','prueba'
  FROM public.games WHERE table_id='41000000-0000-4000-8000-000000000006';

-- El esquema del ensayo no incluye los triggers de auth.
CREATE TRIGGER on_auth_user_created_test AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO auth.users(id,phone) VALUES ('41000000-0000-4000-8000-000000000009','573000000009');
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id='41000000-0000-4000-8000-000000000009'
    AND username NOT LIKE '%573000000009%' AND username ~ '^[a-zA-Z0-9_]{3,20}$')
    THEN RAISE EXCEPTION 'El alta sin alias copió el teléfono al perfil público'; END IF;
END $$;

-- El aviso inicial y la llamada de compatibilidad deben apuntar a la misma solicitud.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"41000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ DECLARE peer uuid := '41000000-0000-4000-8000-000000000002'; notice uuid; BEGIN
  notice := public.notify_social_user(peer,'friend_request');
  IF notice IS NULL OR public.notify_social_user(peer,'friend_request') IS DISTINCT FROM notice THEN
    RAISE EXCEPTION 'La RPC perdió la referencia original de la solicitud';
  END IF;
  PERFORM public.sync_my_auth_profile();
  IF NOT EXISTS (SELECT FROM public.get_player_replay_detail('41000000-0000-4000-8000-000000000007'))
    THEN RAISE EXCEPTION 'El participante perdió su historial'; END IF;
END $$;
RESET ROLE;
UPDATE public.profiles SET phone='+573000000098' WHERE id='41000000-0000-4000-8000-000000000002';
UPDATE public.profiles SET phone=NULL WHERE id='41000000-0000-4000-8000-000000000004';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"41000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  IF (SELECT count(*) FROM public.notifications WHERE type='friend_request'
      AND data->>'friendshipId'='41000000-0000-4000-8000-000000000005'
      AND data->>'senderId'='41000000-0000-4000-8000-000000000001') <> 1
    THEN RAISE EXCEPTION 'Solicitud ausente o duplicada'; END IF;
  IF EXISTS (SELECT FROM public.notifications WHERE type='friend_request' AND body LIKE '%573000000001%')
    THEN RAISE EXCEPTION 'El aviso de amistad reveló un alias provisional'; END IF;
  IF EXISTS (SELECT FROM public.search_player_aliases('573000000001'))
    OR EXISTS (SELECT FROM public.my_player_friendships() WHERE username='573000000001')
    THEN RAISE EXCEPTION 'El cambio de teléfono hizo público el número anterior'; END IF;
END $$;

-- La escritura directa solo debe reproducir una difusión registrada por su autor.
SET LOCAL request.jwt.claims = '{"sub":"41000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ DECLARE peer uuid := '41000000-0000-4000-8000-000000000002'; b uuid; delivery uuid; BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE username IN ('573000000001','3000000004'))
    OR NOT EXISTS (SELECT FROM public.profiles WHERE username='1234567890' AND id=peer)
    THEN RAISE EXCEPTION 'Se conservó un teléfono o se perdió un alias numérico legítimo'; END IF;
  BEGIN
    INSERT INTO public.notifications(user_id,type,title,body) VALUES(peer,'promo','T','B');
    RAISE EXCEPTION 'Se admitió un mensaje individual sin RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO public.broadcast_messages(admin_id,type,title,body)
    VALUES(auth.uid(),'promo','T','B') RETURNING id INTO b;
  BEGIN
    INSERT INTO public.notifications(user_id,type,title,body,broadcast_id) VALUES(peer,'promo','T','Otro',b);
    RAISE EXCEPTION 'Una difusión permitió enviar contenido distinto';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.notifications(user_id,type,title,body,broadcast_id,data)
      VALUES(peer,'promo','T','B',b,'{"url":"enlace"}');
    RAISE EXCEPTION 'Una difusión permitió adjuntar datos individuales';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  INSERT INTO public.notifications(user_id,type,title,body,broadcast_id)
    VALUES(peer,'promo','T','B',b) RETURNING id INTO delivery;
  IF delivery IS NULL OR public.notify_user(peer,'admin_message','T','B') IS NULL
    THEN RAISE EXCEPTION 'No se confirmó la difusión o el aviso individual'; END IF;
END $$;

-- El mismo admin con AAL1 o sin nivel y un jugador AAL2 deben recibir 42501.
DO $$ DECLARE claims text; rpc text; BEGIN
  FOREACH claims IN ARRAY ARRAY[
    '{"sub":"41000000-0000-4000-8000-000000000003","aal":"aal1"}',
    '{"sub":"41000000-0000-4000-8000-000000000003"}',
    '{"sub":"41000000-0000-4000-8000-000000000002","aal":"aal2"}'
  ] LOOP
    PERFORM set_config('request.jwt.claims',claims,true);
    FOREACH rpc IN ARRAY ARRAY[
      'public.get_admin_replay_detail(''41000000-0000-4000-8000-000000000007'')',
      'public.get_admin_replays()', 'public.get_admin_replays_summary()',
      'public.search_admin_replays(''prueba'')',
      'public.get_replay_ledger(''41000000-0000-4000-8000-000000000007'')'
    ] LOOP
      BEGIN
        EXECUTE 'SELECT * FROM '||rpc;
        RAISE EXCEPTION 'Acceso a % sin admin AAL2',rpc;
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    END LOOP;
  END LOOP;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"41000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ DECLARE done uuid := '41000000-0000-4000-8000-000000000007'; BEGIN
  IF NOT EXISTS (SELECT FROM public.get_admin_replay_detail(done))
    OR EXISTS (SELECT FROM public.get_admin_replay_detail('41000000-0000-4000-8000-000000000008'))
    OR (SELECT array_agg(game_id) FROM public.get_admin_replays()) IS DISTINCT FROM ARRAY[done]
    OR (SELECT array_agg(game_id) FROM public.search_admin_replays('prueba')) IS DISTINCT FROM ARRAY[done]
    OR (SELECT total_games_with_replay FROM public.get_admin_replays_summary()) IS DISTINCT FROM 1
    THEN RAISE EXCEPTION 'El admin AAL2 debe ver solo la partida terminada'; END IF;
  PERFORM public.get_replay_ledger(done);
END $$;
ROLLBACK;
