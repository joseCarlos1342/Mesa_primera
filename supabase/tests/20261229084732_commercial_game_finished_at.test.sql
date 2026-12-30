-- Contrato entre el cierre del motor y el contador diario de partidas del panel.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'game_finished_at_test' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado game_finished_at_test';
  END IF;
END $$;

BEGIN;
DO $$
DECLARE
  t uuid := gen_random_uuid();
  g uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  legacy uuid := gen_random_uuid();
  closed timestamptz;
  original timestamptz := now() - interval '20 days';
  before_count integer;
BEGIN
  INSERT INTO auth.users(id) VALUES(a);
  INSERT INTO public.profiles(id,username,role) VALUES(a,'qa_cierre','admin')
    ON CONFLICT(id) DO UPDATE SET role=excluded.role;
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  INSERT INTO public.tables(id,name,game_type) VALUES(t,'Cierre comercial','Mesa');
  before_count := (public.get_admin_dashboard_metrics(7)#>>'{current,games}')::int;

  INSERT INTO public.games(id,table_id,status,created_at) VALUES(g,t,'in_progress',original);
  IF (SELECT finished_at IS NOT NULL FROM public.games WHERE id=g)
     OR (public.get_admin_dashboard_metrics(7)#>>'{current,games}')::int IS DISTINCT FROM before_count THEN
    RAISE EXCEPTION 'Una partida activa ya cuenta como cerrada';
  END IF;
  UPDATE public.games SET status='finished' WHERE id=g RETURNING finished_at INTO closed;
  IF closed IS NULL OR closed < now() OR closed > clock_timestamp() THEN
    RAISE EXCEPTION 'El cierre del motor no registró su fecha';
  END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  IF (SELECT finished_at FROM public.games WHERE id=g) IS DISTINCT FROM closed THEN
    RAISE EXCEPTION 'Guardar la repetición cambió la fecha de cierre';
  END IF;

  -- La ruta de respaldo puede insertar la partida ya finalizada.
  INSERT INTO public.games(table_id,status) VALUES(t,'finished') RETURNING finished_at INTO closed;
  IF closed IS NULL THEN RAISE EXCEPTION 'La partida de respaldo quedó sin fecha'; END IF;
  INSERT INTO public.games(table_id,status,finished_at) VALUES(t,'finished',original) RETURNING finished_at INTO closed;
  IF closed IS DISTINCT FROM original THEN RAISE EXCEPTION 'Se sobrescribió una fecha explícita'; END IF;
  -- Simular un registro histórico anterior a la migración y un reintento del motor.
  INSERT INTO public.games(id,table_id,status,created_at) VALUES(legacy,t,'finished',original);
  UPDATE public.games SET finished_at=NULL WHERE id=legacy;
  UPDATE public.games SET status='finished' WHERE id=legacy RETURNING finished_at INTO closed;
  IF closed IS NOT NULL THEN RAISE EXCEPTION 'Se atribuyó un cierre antiguo al día actual'; END IF;
  IF before_count IS NULL OR (public.get_admin_dashboard_metrics(7)#>>'{current,games}')::int IS DISTINCT FROM before_count+2 THEN
    RAISE EXCEPTION 'El panel debe contar una vez cada cierre reciente';
  END IF;
  IF has_function_privilege('authenticated','public.stamp_commercial_game_finish()','execute')
    OR has_function_privilege('anon','public.stamp_commercial_game_finish()','execute') THEN
    RAISE EXCEPTION 'Se expuso la función del disparador a clientes';
  END IF;
END $$;
ROLLBACK;
