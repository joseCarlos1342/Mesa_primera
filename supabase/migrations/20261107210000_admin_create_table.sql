-- La creación administrativa no concede INSERT directo ni acceso al estado de juego.
CREATE FUNCTION public.admin_create_table(
  p_name text,
  p_max_players integer,
  p_game_type text,
  p_category text,
  p_min_entry_cents bigint,
  p_min_pique_cents bigint,
  p_disabled_chips bigint[],
  p_lobby_slot integer DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := auth.uid();
  v_id uuid;
  v_constraint_name text;
  v_chips constant bigint[] := ARRAY[100000, 200000, 500000, 1000000, 2000000, 5000000]::bigint[];
BEGIN
  IF v_admin_id IS NULL OR (SELECT public.is_admin()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;
  IF (auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere autenticación multifactor' USING ERRCODE = '42501';
  END IF;

  IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 80
    OR p_max_players IS NULL OR p_max_players NOT BETWEEN 3 AND 7
    OR p_game_type IS NULL OR length(btrim(p_game_type)) NOT BETWEEN 1 AND 80
    OR p_category IS NULL OR p_category NOT IN ('common', 'custom')
    OR (p_lobby_slot IS NOT NULL AND (p_lobby_slot < 1 OR p_category <> 'common'))
    OR p_min_entry_cents IS NULL OR p_min_pique_cents IS NULL
    OR p_min_entry_cents <= 0 OR p_min_pique_cents <= 0
    OR p_min_entry_cents > 9007199254740991 OR p_min_pique_cents > 9007199254740991
    OR p_min_entry_cents % 100000 <> 0 OR p_min_pique_cents % 100000 <> 0
    OR p_min_entry_cents < p_min_pique_cents
    OR p_disabled_chips IS NULL
    OR array_position(p_disabled_chips, NULL) IS NOT NULL
    OR NOT (p_disabled_chips <@ v_chips)
    OR cardinality(p_disabled_chips) <> (SELECT count(DISTINCT chip) FROM unnest(p_disabled_chips) AS chip)
    OR cardinality(p_disabled_chips) >= cardinality(v_chips)
    OR (p_category = 'common' AND (p_min_entry_cents <> 5000000 OR p_min_pique_cents <> 500000 OR cardinality(p_disabled_chips) <> 0))
  THEN
    RAISE EXCEPTION 'Configuración de mesa inválida' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.tables (name, max_players, game_type, min_bet, created_by, table_category,
      min_entry_cents, min_pique_cents, disabled_chips, lobby_slot)
    VALUES (btrim(p_name), p_max_players, btrim(p_game_type), 1, v_admin_id, p_category,
      p_min_entry_cents, p_min_pique_cents, p_disabled_chips, p_lobby_slot)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
    IF v_constraint_name = 'idx_tables_common_lobby_slot' THEN
      RAISE EXCEPTION 'Posición del lobby ocupada' USING ERRCODE = 'P7501';
    END IF;
    RAISE;
  END;

  INSERT INTO public.admin_audit_log (admin_id, action, target_type, target_id, details, context, actor_kind)
  VALUES (v_admin_id, 'table_created', 'table', v_id::text,
    pg_catalog.jsonb_build_object(
      'name', btrim(p_name), 'max_players', p_max_players, 'game_type', btrim(p_game_type),
      'table_category', p_category, 'min_entry_cents', p_min_entry_cents,
      'min_pique_cents', p_min_pique_cents, 'disabled_chips', p_disabled_chips,
      'lobby_slot', p_lobby_slot
    ), 'tables', 'admin');
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_table(text, integer, text, text, bigint, bigint, bigint[], integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_table(text, integer, text, text, bigint, bigint, bigint[], integer) TO authenticated;
