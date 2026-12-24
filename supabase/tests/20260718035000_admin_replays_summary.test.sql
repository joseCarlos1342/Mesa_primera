BEGIN;

SELECT plan(7);

SELECT has_function('public', 'get_admin_replays_summary', ARRAY[]::text[], 'Existe el summary administrativo de replays');
SELECT ok(has_function_privilege('authenticated', 'public.get_admin_replays_summary()', 'EXECUTE'), 'authenticated puede invocar la RPC para que valide rol internamente');
SELECT ok(NOT has_function_privilege('anon', 'public.get_admin_replays_summary()', 'EXECUTE'), 'anon no puede invocar el summary');
INSERT INTO auth.users(id) VALUES ('60000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username,role)
  VALUES ('60000000-0000-4000-8000-000000000001','replayAdmin','admin');
INSERT INTO public.tables(id,name,game_type)
  VALUES ('60000000-0000-4000-8000-000000000002','Mesa replay','primera_28');
INSERT INTO public.games(id,table_id,status)
  SELECT ('60000000-0000-4000-8000-00000000000'||n)::uuid,'60000000-0000-4000-8000-000000000002','in_progress'
  FROM generate_series(3,5) n;
INSERT INTO public.game_replays(game_id,round_number,players,timeline,pot_breakdown,final_hands,rng_seed)
  SELECT id,1,CASE WHEN id::text LIKE '%4' THEN '{}' ELSE '[{"userId":"externo"}]' END::jsonb,
    '[]','{}','{}','prueba' FROM public.games;
INSERT INTO public.ledger(user_id,game_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,status)
  SELECT '60000000-0000-4000-8000-000000000001',id,'rake','debit',100,100,0,'completed' FROM public.games;
INSERT INTO public.ledger(user_id,game_id,type,direction,amount_cents,balance_before_cents,balance_after_cents,status)
  VALUES ('60000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000003','rake','debit',25,25,0,'completed');
UPDATE public.games SET status='finished',finished_at=now() WHERE id::text NOT LIKE '%5';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000001","aal":"aal1"}';
SELECT throws_ok($$SELECT * FROM public.get_admin_replays_summary()$$,'42501',NULL,'Sin MFA se deniega el resumen');
SET LOCAL request.jwt.claims = '{"sub":"60000000-0000-4000-8000-000000000001","aal":"aal2"}';
SELECT is((SELECT total_games_with_replay FROM public.get_admin_replays_summary()),2::bigint,
  'Varios asientos contables no duplican la partida y se omite la activa');
SELECT is((SELECT total_replay_rake_cents FROM public.get_admin_replays_summary()),225::bigint,
  'La comisión suma los tres asientos de las partidas terminadas');
SELECT is((SELECT total_unique_replay_players FROM public.get_admin_replays_summary()),1::bigint,
  'Tolera snapshots sin arreglo y deduplica identificadores no UUID');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
