-- Las manos finales son visibles únicamente a participantes de partidas cerradas.
CREATE OR REPLACE FUNCTION public.get_player_replay_detail(p_game_id UUID)
RETURNS TABLE (
  id UUID,
  game_id UUID,
  created_at TIMESTAMPTZ,
  players JSONB,
  timeline JSONB,
  pot_breakdown JSONB,
  final_hands JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT gr.id, gr.game_id, gr.created_at,
      (SELECT COALESCE(jsonb_agg(player - 'cards' - 'privateCards'), '[]'::jsonb)
       FROM jsonb_array_elements(gr.players) AS player),
      (SELECT COALESCE(jsonb_agg(event - 'cards' - 'privateCards' - 'droppedCards' - 'rng_state'), '[]'::jsonb)
       FROM jsonb_array_elements(gr.timeline) AS event),
      gr.pot_breakdown,
      gr.final_hands
    FROM public.game_replays gr
    INNER JOIN public.games g ON g.id = gr.game_id AND g.status = 'finished'
    WHERE gr.game_id = p_game_id
      AND gr.players @> jsonb_build_array(jsonb_build_object('userId', auth.uid()::text));
END;
$$;
