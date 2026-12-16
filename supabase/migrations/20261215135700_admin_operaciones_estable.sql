-- Panel estable. Verificar la edición antes de modificar permisos o funciones.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El esquema no corresponde a la edición estable del administrador';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.site_settings (
  id text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id)
);
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT(id,value) ON public.site_settings TO anon, authenticated;
DROP POLICY IF EXISTS "Anyone can read settings" ON public.site_settings;
DROP POLICY IF EXISTS "Admins can update settings" ON public.site_settings;
CREATE POLICY read_rulebook ON public.site_settings FOR SELECT TO anon, authenticated USING (id='rulebook');

CREATE FUNCTION public.admin_publish_rulebook(p_content text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE old_content text;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_content IS NULL OR length(btrim(p_content)) NOT BETWEEN 1 AND 50000
     OR p_content ~* '</?[a-z][^>]*>' THEN
    RAISE EXCEPTION 'Anexo no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('public.admin_publish_rulebook'));
  SELECT value->>'content' INTO old_content FROM public.site_settings WHERE id='rulebook';
  INSERT INTO public.site_settings(id,value,updated_at,updated_by)
    VALUES ('rulebook',jsonb_build_object('content',p_content),now(),auth.uid())
    ON CONFLICT (id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details,before_state,after_state)
    VALUES(auth.uid(),'admin','rulebook_updated','settings','setting','rulebook',
      jsonb_build_object('length',length(p_content)),jsonb_build_object('content',left(old_content,500)),
      jsonb_build_object('content',left(p_content,500)));
END $$;
REVOKE ALL ON FUNCTION public.admin_publish_rulebook(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_publish_rulebook(text) TO authenticated;

-- La protección restrictiva se aplica también a políticas permisivas anteriores.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_audit_log','admin_dispute_cases','admin_dispute_case_events',
    'server_alerts','ledger','wallets','games','game_participants','user_sanctions','tables',
    'broadcast_messages','broadcast_deliveries','table_help_requests','tournaments','chat_messages','user_devices',
    'transactions','deposit_requests','withdrawal_requests','issue_ticket_attachments','issue_tickets',
    'issue_ticket_messages','issue_ticket_adjustments','support_tickets','support_messages','support_attachments']
  LOOP
    EXECUTE format('CREATE POLICY require_admin_mfa ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING ((SELECT public.is_admin()) IS NOT TRUE OR (SELECT auth.jwt()->>''aal'')=''aal2'')
      WITH CHECK ((SELECT public.is_admin()) IS NOT TRUE OR (SELECT auth.jwt()->>''aal'')=''aal2'')',t);
    EXECUTE format('REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.%I FROM PUBLIC, anon, authenticated',t);
  END LOOP;
END $$;
REVOKE INSERT, UPDATE, DELETE ON public.game_participants,public.games FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE ON public.admin_audit_log FROM PUBLIC, anon, authenticated;
CREATE POLICY audit_own_actor ON public.admin_audit_log AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (actor_kind='admin' AND admin_id=(SELECT auth.uid()) AND (SELECT public.is_admin()));

-- La antigüedad por sí sola no demuestra que una mano se pueda cerrar.
-- Solo se archivan esperas vacías sin aportes, jugadores ni recuperación.
CREATE FUNCTION public.admin_cleanup_waiting_games() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  UPDATE public.games g SET status='finished', finished_at=now()
  WHERE g.status='waiting' AND g.started_at IS NULL AND g.created_at<now()-interval '2 hours'
    AND NOT EXISTS(SELECT FROM public.game_participants p WHERE p.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.ledger l WHERE l.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.game_recovery_incidents i WHERE i.game_id=g.id)
    AND NOT EXISTS(SELECT FROM public.game_recovery_checkpoints c WHERE c.game_id=g.id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n>0 THEN
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(auth.uid(),'admin','stale_games_cleanup','tables','system','games',jsonb_build_object('cleaned',n));
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.admin_cleanup_waiting_games() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_cleanup_waiting_games() TO authenticated;
-- Conservamos las firmas y las comprobaciones de las RPC instaladas. Sus cuerpos
-- originales quedan fuera de los permisos de PostgREST, incluso con un JWT válido.
DO $migration$
DECLARE
  fn record;
  target text;
  args text;
  guard text;
  names text[] := ARRAY[
    'get_admin_dashboard_metrics','get_admin_ledger_summary','get_vault_status',
    'list_admin_recovery_incidents','list_admin_recovery_incidents_v2','list_admin_recovery_incidents_export',
    'acknowledge_game_recovery_incident','close_game_recovery_incident',
    'create_admin_investigation','start_admin_investigation','dismiss_admin_investigation',
    'resolve_admin_investigation','propose_admin_investigation_compensation',
    'approve_admin_investigation_compensation','cancel_admin_investigation_compensation',
    'resolve_support_issue_adjustment','append_issue_ticket_message','close_issue_ticket'
  ];
BEGIN
  FOREACH target IN ARRAY names LOOP
    SELECT p.oid, pg_get_function_arguments(p.oid) AS arguments,
      pg_get_function_identity_arguments(p.oid) AS signature, pg_get_function_result(p.oid) AS result,
      p.pronargs,p.proretset,p.provolatile INTO STRICT fn
    FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname=target AND p.prosecdef;
    SELECT coalesce(string_agg('$'||n,', ' ORDER BY n),'') INTO args FROM generate_series(1,fn.pronargs) AS n;
    EXECUTE format('ALTER FUNCTION public.%I(%s) RENAME TO %I',target,fn.signature,'internal_'||target);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role',
      'internal_'||target,fn.signature);
    guard := CASE WHEN target IN ('append_issue_ticket_message','close_issue_ticket')
      THEN 'public.is_admin() IS TRUE AND auth.jwt()->>''aal'' IS DISTINCT FROM ''aal2'''
      ELSE 'public.is_admin() IS NOT TRUE OR auth.jwt()->>''aal'' IS DISTINCT FROM ''aal2''' END;
    IF target='get_vault_status' THEN
      guard := 'auth.role() IS DISTINCT FROM ''service_role'' AND ('||guard||')';
    END IF;
    EXECUTE format($ddl$
      CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE plpgsql SECURITY DEFINER %s SET search_path='' AS $body$
      BEGIN
        IF %s THEN RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501'; END IF;
        %s public.%I(%s);
      END $body$
    $ddl$,target,fn.arguments,fn.result,CASE WHEN fn.provolatile='s' THEN 'STABLE' ELSE 'VOLATILE' END,guard,
      CASE WHEN fn.proretset THEN 'RETURN QUERY SELECT * FROM' ELSE 'RETURN' END,'internal_'||target,args);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role',target,fn.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO authenticated',target,fn.signature);
    IF target='get_vault_status' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role',target,fn.signature);
    END IF;
  END LOOP;
END $migration$;

-- Una difusión tiene un único instante, un único conjunto de destinatarios y una
-- sola confirmación. Un fallo al escribir la última entrega revierte todo el envío.
-- Las notificaciones se generan dentro de sus RPC y disparadores de confianza.
REVOKE INSERT ON public.broadcast_messages, public.broadcast_deliveries, public.notifications FROM PUBLIC, anon, authenticated;
DROP POLICY "Admins can create notifications for broadcasts" ON public.notifications;
CREATE FUNCTION public.admin_send_broadcast(p_type text,p_title text,p_body text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  b uuid;
  audience integer;
  sent_at timestamptz;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_type IS NULL OR p_type NOT IN ('system_announcement','security','maintenance','promo')
      OR length(btrim(coalesce(p_title,''))) NOT BETWEEN 1 AND 120
      OR length(btrim(coalesce(p_body,''))) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Mensaje no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('public.admin_send_broadcast'));
  sent_at := clock_timestamp();
  IF EXISTS (SELECT 1 FROM public.broadcast_messages WHERE created_at>sent_at-interval '30 seconds') THEN
    RAISE EXCEPTION 'Espera 30 segundos antes de enviar otro mensaje' USING ERRCODE='P0001';
  END IF;
  INSERT INTO public.broadcast_messages(admin_id,type,title,body,audience_count,created_at)
    VALUES(auth.uid(),p_type,p_title,p_body,0,sent_at) RETURNING id INTO b;
  WITH inbox AS (
    INSERT INTO public.notifications(user_id,type,title,body,broadcast_id,created_at)
      SELECT id,p_type,p_title,p_body,b,sent_at FROM public.profiles WHERE role='player'
      RETURNING id,user_id
  )
  INSERT INTO public.broadcast_deliveries(broadcast_id,user_id,notification_id,in_app_sent_at)
    SELECT b,user_id,id,sent_at FROM inbox;
  GET DIAGNOSTICS audience = ROW_COUNT;
  IF audience=0 THEN RAISE EXCEPTION 'No hay jugadores para recibir el mensaje' USING ERRCODE='P0002'; END IF;
  UPDATE public.broadcast_messages SET audience_count=audience WHERE id=b;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(auth.uid(),'admin','broadcast_sent','communications','broadcast',b::text,
      jsonb_build_object('type',p_type,'audience_count',audience,'broadcast_id',b));
  RETURN jsonb_build_object('broadcastId',b,'audienceCount',audience,'createdAt',sent_at);
END $$;
REVOKE ALL ON FUNCTION public.admin_send_broadcast(text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_send_broadcast(text,text,text) TO authenticated;

CREATE FUNCTION public.admin_broadcast_history(p_limit integer DEFAULT 50)
RETURNS TABLE(id uuid,type text,title text,body text,created_at timestamptz,audience_count integer,
  read_count bigint,push_sent_count bigint,push_failed_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT b.id,b.type::text,b.title,b.body,b.created_at,b.audience_count::integer,
      count(n.read_at),count(d.push_sent_at),count(d.push_failed_at)
    FROM (SELECT m.* FROM public.broadcast_messages m ORDER BY m.created_at DESC,m.id DESC LIMIT greatest(1,least(p_limit,100))) b
    LEFT JOIN public.broadcast_deliveries d ON d.broadcast_id=b.id
    LEFT JOIN public.notifications n ON n.id=d.notification_id AND n.user_id=d.user_id AND n.broadcast_id=b.id
    GROUP BY b.id,b.type,b.title,b.body,b.created_at,b.audience_count
    ORDER BY b.created_at DESC,b.id DESC;
END $$;
REVOKE ALL ON FUNCTION public.admin_broadcast_history(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_broadcast_history(integer) TO authenticated;

-- Una sesión previa al segundo factor no puede leer los hashes ni emitir códigos.
REVOKE ALL ON public.admin_mfa_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT(id,admin_id,consumed_at) ON public.admin_mfa_recovery_codes TO authenticated;
CREATE POLICY recovery_code_count_mfa ON public.admin_mfa_recovery_codes AS RESTRICTIVE FOR SELECT TO authenticated
  USING (admin_id=(SELECT auth.uid()) AND (SELECT auth.jwt()->>'aal')='aal2');

CREATE FUNCTION public.admin_rotate_recovery_codes(p_batch uuid, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_batch IS NULL OR cardinality(p_hashes) IS DISTINCT FROM 8
    OR (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$')<>8 THEN
    RAISE EXCEPTION 'Lote no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('recovery:'||auth.uid()::text));
  DELETE FROM public.admin_mfa_recovery_codes WHERE admin_id=auth.uid();
  INSERT INTO public.admin_mfa_recovery_codes(admin_id,batch_id,code_hash)
    SELECT auth.uid(),p_batch,h FROM unnest(p_hashes) h;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(auth.uid(),'admin','admin_mfa_recovery_codes_rotated','security','admin_security',
      auth.uid()::text,jsonb_build_object('batch_id',p_batch,'count',8));
END $$;
REVOKE ALL ON FUNCTION public.admin_rotate_recovery_codes(uuid,text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_rotate_recovery_codes(uuid,text[]) TO authenticated;

-- El servidor comprueba la identidad, rol y límite antes de intentar el canje.
CREATE FUNCTION public.admin_consume_recovery_code(p_admin uuid,p_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE code_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('recovery:'||p_admin::text));
  UPDATE public.admin_mfa_recovery_codes SET consumed_at=now()
    WHERE admin_id=p_admin AND code_hash=p_hash AND consumed_at IS NULL
      AND EXISTS (SELECT 1 FROM public.profiles WHERE id=p_admin AND role='admin')
    RETURNING id INTO code_id;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(p_admin,'admin','admin_mfa_recovery_code_redeemed','security','admin_security',
      p_admin::text,jsonb_build_object('recovery_code_id',code_id));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.admin_consume_recovery_code(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_consume_recovery_code(uuid,text) TO service_role;

-- Se conserva la edición del perfil propio. Solo una RPC puede cambiar el bloqueo.
REVOKE UPDATE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE(username,avatar_url,updated_at,full_name,phone,last_device_id,is_online,has_pin)
  ON public.profiles TO authenticated;
CREATE POLICY require_admin_mfa_profiles ON public.profiles AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id=(SELECT auth.uid()) OR (SELECT public.is_admin()) IS NOT TRUE OR (SELECT auth.jwt()->>'aal')='aal2');

CREATE FUNCTION public.set_player_ban(p_user_id uuid, p_banned boolean, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF p_banned IS NULL OR (p_banned AND coalesce(length(btrim(p_reason)),0) NOT BETWEEN 1 AND 500) THEN
    RAISE EXCEPTION 'Bloqueo inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles
     SET is_banned = p_banned, ban_reason = CASE WHEN p_banned THEN btrim(p_reason) END,
         banned_at = CASE WHEN p_banned THEN now() END,
         banned_by = CASE WHEN p_banned THEN auth.uid() END
   WHERE id = p_user_id AND role = 'player';
  IF NOT FOUND THEN RAISE EXCEPTION 'Jugador no encontrado'; END IF;
  INSERT INTO public.admin_audit_log(admin_id,action,target_type,target_id,details)
  VALUES (auth.uid(), CASE WHEN p_banned THEN 'user_banned' ELSE 'user_unbanned' END,
          'user',p_user_id::text,jsonb_build_object('is_banned',p_banned,
          'ban_reason',CASE WHEN p_banned THEN btrim(p_reason) END));
END $$;
REVOKE ALL ON FUNCTION public.set_player_ban(uuid,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_player_ban(uuid,boolean,text) TO authenticated;

-- SEG-07: solo las RPC de historial filtran partidas terminadas y ocultan
-- campos privados. RLS debe seguir denegando si reaparece un grant de lectura.
ALTER TABLE public.game_replays ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.game_replays FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "Players can view replays of games they participated in" ON public.game_replays;
DROP POLICY IF EXISTS replay_player_access ON public.game_replays;
DROP POLICY IF EXISTS replay_admin_access ON public.game_replays;

-- Se conservan replay_server_insert, las denegaciones de UPDATE/DELETE
-- y las RPC SECURITY DEFINER existentes, sin ampliar permisos del motor.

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

-- Cada orden del panel tiene una referencia estable para reintentos. La firma
-- antigua no identifica la operación, por lo que deja de ser invocable por RPC.
REVOKE ALL ON FUNCTION public.admin_adjust_user_balance(uuid,integer,text) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.admin_adjust_user_balance(p_user_id uuid,p_delta_cents integer,p_reason text,p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  prior public.ledger%ROWTYPE;
  result jsonb;
  ref text := 'admin-adjustment:'||p_operation_id::text;
  direction_key text := CASE WHEN p_delta_cents>0 THEN 'credit' ELSE 'debit' END;
  reason text := btrim(p_reason);
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  IF p_operation_id IS NULL OR coalesce(p_delta_cents,0)=0 OR p_delta_cents=-2147483648
     OR length(coalesce(reason,'')) NOT BETWEEN 1 AND 1000
     OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND role='player') THEN
    RAISE EXCEPTION 'Ajuste no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(ref));
  SELECT * INTO prior FROM public.ledger WHERE reference_id=ref;
  IF FOUND THEN
    IF prior.type IS DISTINCT FROM 'adjustment' OR prior.user_id IS DISTINCT FROM p_user_id
       OR prior.approved_by IS DISTINCT FROM auth.uid() OR prior.direction IS DISTINCT FROM direction_key
       OR prior.amount_cents IS DISTINCT FROM abs(p_delta_cents) OR prior.metadata->>'reason' IS DISTINCT FROM reason THEN
      RAISE EXCEPTION 'Referencia de ajuste en conflicto' USING ERRCODE='22023';
    END IF;
    RETURN jsonb_build_object('success',true,'ledger_id',prior.id,'balance_after',prior.balance_after_cents);
  END IF;
  result := public.process_ledger_entry(p_user_id:=p_user_id,p_amount_cents:=abs(p_delta_cents),
    p_type:='adjustment',p_direction:=direction_key,p_description:='Ajuste administrativo: '||reason,
    p_approved_by:=auth.uid(),p_reference_id:=ref,p_metadata:=jsonb_build_object('reason',reason,'admin_id',auth.uid()));
  IF result->>'success' IS DISTINCT FROM 'true' THEN RETURN result; END IF;
  INSERT INTO public.notifications(user_id,type,title,body,data)
    VALUES(p_user_id,'balance_adjustment',CASE WHEN p_delta_cents>0 THEN 'Saldo Acreditado' ELSE 'Saldo Debitado' END,
      format('Ajuste de %s COP. Motivo: %s', round(p_delta_cents::numeric/100,2), reason),
      jsonb_build_object('amount_cents',abs(p_delta_cents),'direction',direction_key,'balance_after',result->'balance_after'));
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(auth.uid(),'admin','balance_adjusted','wallet','user',p_user_id::text,
      jsonb_build_object('delta_cents',p_delta_cents,'direction',direction_key,'amount_cents',abs(p_delta_cents),
        'reason',reason,'balance_after',result->'balance_after','operation_id',p_operation_id,'ledger_id',result->'ledger_id'));
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.admin_adjust_user_balance(uuid,integer,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_adjust_user_balance(uuid,integer,text,uuid) TO authenticated;
COMMIT;
