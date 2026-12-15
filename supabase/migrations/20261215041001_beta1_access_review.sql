-- El perfil de un alta incompleta necesita un alias sin datos de contacto.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles(id,username,full_name,avatar_url,role)
  VALUES (
    NEW.id,
    coalesce(nullif(left(btrim(NEW.raw_user_meta_data->>'username'),30),''),
      'user_' || left(replace(gen_random_uuid()::text,'-',''),15)),
    nullif(left(btrim(NEW.raw_user_meta_data->>'full_name'),120),''),
    nullif(left(btrim(NEW.raw_user_meta_data->>'avatar_url'),255),''),
    'player'
  ) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.wallets(user_id) VALUES (NEW.id) ON CONFLICT (user_id) DO NOTHING;
  INSERT INTO public.player_stats(user_id) VALUES (NEW.id) ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;

-- En perfiles heredados el alias puede ser el teléfono completo o su parte
-- nacional. Retirarlo antes de perder la referencia, incluso al quitar el número.
CREATE FUNCTION public.retire_phone_alias()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE digits text := ltrim(NEW.username,'+');
BEGIN
  IF NEW.username ~ '^\+?[0-9]{7,15}$'
    AND right(coalesce(OLD.phone,NEW.phone),length(digits)) = digits THEN
    NEW.username := 'user_' || left(replace(gen_random_uuid()::text,'-',''),15);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.retire_phone_alias() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER profile_retire_phone_alias BEFORE UPDATE OF phone ON public.profiles
  FOR EACH ROW WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION public.retire_phone_alias();

-- El aviso debe usar la misma proyección pública que la lista de amistades.
CREATE OR REPLACE FUNCTION public.handle_friend_request_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE sender_name text;
BEGIN
  SELECT public.visible_player_alias(p.username,p.phone) INTO sender_name
    FROM public.profiles p WHERE p.id=NEW.user_id;
  INSERT INTO public.notifications(user_id,type,title,body,data)
    VALUES (NEW.friend_id,'friend_request','Nueva Solicitud de Amistad',
      coalesce(sender_name,'Un jugador') || ' te ha enviado una solicitud de amistad.',
      jsonb_build_object('friendshipId',NEW.id,'senderId',NEW.user_id));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.handle_friend_request_notification() FROM PUBLIC, anon, authenticated, service_role;

-- Cada entrega directa debe reproducir la difusión que registró su autor.
-- Los mensajes individuales pasan por notify_user con cuota y auditoría.
ALTER POLICY "Admins can create notifications for broadcasts" ON public.notifications TO authenticated
  WITH CHECK (
    (SELECT public.is_admin()) AND (SELECT auth.jwt()->>'aal')='aal2'
    AND broadcast_id IS NOT NULL AND data='{}'::jsonb
    AND EXISTS (
      SELECT FROM public.broadcast_messages b
      WHERE b.id=notifications.broadcast_id AND b.admin_id=(SELECT auth.uid())
        AND b.type=notifications.type AND b.title=notifications.title AND b.body=notifications.body
    )
  );

-- Exigir segundo factor en todas las consultas administrativas del historial.
-- Las consultas conservan el filtro de partida terminada y las firmas de la web.
CREATE OR REPLACE FUNCTION public.get_admin_replay_detail(p_game_id uuid)
RETURNS TABLE(id uuid, game_id uuid, created_at timestamptz, players jsonb, timeline jsonb,
              admin_timeline jsonb, pot_breakdown jsonb, final_hands jsonb, rng_seed text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT gr.id,gr.game_id,gr.created_at,gr.players,gr.timeline,
           gr.admin_timeline,gr.pot_breakdown,gr.final_hands,gr.rng_seed
    FROM public.game_replays gr
    JOIN public.games g ON g.id=gr.game_id AND g.status='finished'
    WHERE gr.game_id=p_game_id;
END $$;

CREATE OR REPLACE FUNCTION public.get_admin_replays(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
RETURNS TABLE(game_id uuid, played_at timestamptz, players jsonb, total_pot bigint, total_rake bigint, winner_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT gr.game_id,gr.created_at,gr.players,
      coalesce((SELECT sum(l.amount_cents) FROM public.ledger l
        WHERE l.game_id=gr.game_id AND l.direction='credit' AND l.type='win'),0)::bigint,
      coalesce((SELECT sum(l.amount_cents) FROM public.ledger l
        WHERE l.game_id=gr.game_id AND l.type='rake'),0)::bigint,
      (SELECT l.user_id::text FROM public.ledger l WHERE l.game_id=gr.game_id AND l.type='win' LIMIT 1)
    FROM public.game_replays gr
    JOIN public.games g ON g.id=gr.game_id AND g.status='finished'
    ORDER BY gr.created_at DESC LIMIT p_limit OFFSET p_offset;
END $$;

CREATE OR REPLACE FUNCTION public.get_admin_replays_summary()
RETURNS TABLE(total_games_with_replay bigint, total_replay_rake_cents bigint, total_unique_replay_players bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  WITH replay_scope AS (
    SELECT replay.game_id,
      CASE WHEN jsonb_typeof(replay.players) = 'array' THEN replay.players ELSE '[]'::jsonb END AS players
    FROM public.game_replays AS replay
    JOIN public.games AS game ON game.id = replay.game_id AND game.status = 'finished'
  ), replay_games AS (
    SELECT DISTINCT game_id FROM replay_scope
  )
  SELECT (SELECT count(*) FROM replay_games),
    coalesce((SELECT sum(ledger.amount_cents) FROM public.ledger AS ledger
      JOIN replay_games ON replay_games.game_id = ledger.game_id
      WHERE ledger.type = 'rake' AND ledger.status = 'completed'),0)::bigint,
    (SELECT count(DISTINCT player.value->>'userId') FROM replay_scope
      CROSS JOIN LATERAL jsonb_array_elements(replay_scope.players) AS player(value)
      WHERE jsonb_typeof(player.value)='object' AND nullif(player.value->>'userId','') IS NOT NULL);
END $$;

CREATE OR REPLACE FUNCTION public.search_admin_replays(p_identifier text)
RETURNS TABLE(id uuid, game_id uuid, rng_seed text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT gr.id,gr.game_id,gr.rng_seed,gr.created_at
    FROM public.game_replays gr
    JOIN public.games g ON g.id=gr.game_id AND g.status='finished'
    WHERE gr.game_id::text=p_identifier OR gr.rng_seed=p_identifier
    ORDER BY gr.created_at DESC LIMIT 10;
END $$;

CREATE OR REPLACE FUNCTION public.get_replay_ledger(p_game_id uuid)
RETURNS TABLE(id uuid, user_id uuid, type text, direction text, amount_cents bigint, balance_after_cents bigint,
              description text, metadata jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT l.id,l.user_id,l.type,l.direction,l.amount_cents::bigint,
           l.balance_after_cents::bigint,l.description,l.metadata,l.created_at
    FROM public.ledger l
    JOIN public.games g ON g.id=l.game_id AND g.status='finished'
    WHERE l.game_id=p_game_id ORDER BY l.created_at;
END $$;

REVOKE ALL ON FUNCTION public.get_admin_replay_detail(uuid), public.get_admin_replays(integer,integer),
  public.get_admin_replays_summary(), public.search_admin_replays(text), public.get_replay_ledger(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_replay_detail(uuid), public.get_admin_replays(integer,integer),
  public.get_admin_replays_summary(), public.search_admin_replays(text), public.get_replay_ledger(uuid)
  TO authenticated;
