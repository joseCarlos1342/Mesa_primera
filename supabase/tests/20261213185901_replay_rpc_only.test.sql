\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'replay_rpc_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado replay_rpc_test';
  END IF;
END $$;
-- La mano de prueba debe poder abrirse también en el esquema de Beta 1.
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
      VALUES ('local',true,now()-interval '1 hour',now()+interval '1 hour');
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) SELECT ('30000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO public.profiles(id,username,role) VALUES
  ('30000000-0000-4000-8000-000000000001','replayUno','player'),
  ('30000000-0000-4000-8000-000000000002','replayDos','player'),
  ('30000000-0000-4000-8000-000000000003','replayAdmin','admin');
INSERT INTO public.tables(id,name,game_type,table_category,max_players)
VALUES ('30000000-0000-4000-8000-000000000004','Historial','primera','custom',3);
INSERT INTO public.games(id,table_id,status) VALUES
  ('30000000-0000-4000-8000-000000000005','30000000-0000-4000-8000-000000000004','finished'),
  ('30000000-0000-4000-8000-000000000006','30000000-0000-4000-8000-000000000004','in_progress');
INSERT INTO public.game_replays(game_id,players,timeline,rng_seed)
SELECT id,'[{"userId":"30000000-0000-4000-8000-000000000001","cards":[1],"privateCards":[2]}]',
  '[{"cards":[1],"privateCards":[2],"droppedCards":[3],"rng_state":"test"}]','fixture'
FROM public.games WHERE table_id='30000000-0000-4000-8000-000000000004';

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"30000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM public.game_replays;
    RAISE EXCEPTION 'La lectura directa debe devolver 42501, no una lista vacía';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF (SELECT count(*) FROM public.get_player_replays(auth.uid(),100,NULL,NULL)) <> 1
    OR NOT EXISTS (SELECT FROM public.get_player_replay_detail('30000000-0000-4000-8000-000000000005') r
      WHERE NOT (r.players->0 ?| ARRAY['cards','privateCards'])
        AND NOT (r.timeline->0 ?| ARRAY['cards','privateCards','droppedCards','rng_state'])
        AND NOT (to_jsonb(r) ?| ARRAY['admin_timeline','rng_seed']))
    OR EXISTS (SELECT FROM public.get_player_replay_detail('30000000-0000-4000-8000-000000000006'))
    THEN RAISE EXCEPTION 'Historial de participante incorrecto'; END IF;
  BEGIN
    PERFORM public.get_admin_replay_detail('30000000-0000-4000-8000-000000000005');
    RAISE EXCEPTION 'Jugador con acceso administrativo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"30000000-0000-4000-8000-000000000002","aal":"aal2"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.get_player_replay_detail('30000000-0000-4000-8000-000000000005'))
    THEN RAISE EXCEPTION 'Replay ajeno visible'; END IF;
END $$;
RESET ROLE;
-- Un grant accidental no debe reactivar las políticas heredadas.
SAVEPOINT accidental;
GRANT SELECT ON public.game_replays TO authenticated;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"30000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.game_replays) THEN RAISE EXCEPTION 'RLS expone replay crudo al jugador'; END IF;
END $$;
SET LOCAL request.jwt.claims = '{"sub":"30000000-0000-4000-8000-000000000003","aal":"aal2"}';
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.game_replays)
    OR EXISTS (SELECT FROM public.get_admin_replay_detail('30000000-0000-4000-8000-000000000006'))
    OR NOT EXISTS (SELECT FROM public.get_admin_replay_detail('30000000-0000-4000-8000-000000000005'))
    THEN RAISE EXCEPTION 'Acceso administrativo incorrecto'; END IF;
END $$;
ROLLBACK TO accidental;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_table_privilege(r,'public.game_replays','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      THEN RAISE EXCEPTION 'Privilegios directos residuales: %',r; END IF;
  END LOOP;
  IF NOT has_table_privilege('service_role','public.game_replays','INSERT')
    THEN RAISE EXCEPTION 'Motor sin escritura'; END IF;
END $$;
ROLLBACK;
