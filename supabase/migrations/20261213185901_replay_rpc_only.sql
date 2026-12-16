-- SEG-07: solo las RPC de historial filtran partidas terminadas y ocultan
-- campos privados. RLS debe seguir denegando si reaparece un grant de lectura.
ALTER TABLE public.game_replays ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.game_replays FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "Players can view replays of games they participated in" ON public.game_replays;
DROP POLICY IF EXISTS replay_player_access ON public.game_replays;
DROP POLICY IF EXISTS replay_admin_access ON public.game_replays;

-- Se conservan replay_server_insert, las denegaciones de UPDATE/DELETE
-- y las RPC SECURITY DEFINER existentes, sin ampliar permisos del motor.
