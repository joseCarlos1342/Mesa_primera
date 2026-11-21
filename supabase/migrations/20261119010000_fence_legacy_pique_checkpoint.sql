-- Los writers legacy no tienen owner/fence. Una vez abierta la incidencia no
-- se les puede autorizar, ni siquiera después de resumed. Leer un recibo de
-- settle ya confirmado no inserta y sigue siendo idempotente.
CREATE FUNCTION public.lock_game_before_recovery_incident() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM public.games WHERE id = NEW.game_id FOR NO KEY UPDATE;
  RETURN NEW;
END $$;

CREATE FUNCTION public.guard_legacy_game_write() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- Dos sentencias: la segunda necesita un snapshot fresco TRAS la espera.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'Escritura sin snapshot vigente' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.games WHERE id = NEW.game_id FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT FROM public.game_recovery_incidents WHERE game_id = NEW.game_id) THEN
    RAISE EXCEPTION 'Partida no disponible para el escritor sin fence' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.lock_game_before_recovery_incident(), public.guard_legacy_game_write()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER lock_game_before_recovery_incident BEFORE INSERT ON public.game_recovery_incidents
  FOR EACH ROW EXECUTE FUNCTION public.lock_game_before_recovery_incident();
CREATE TRIGGER guard_legacy_checkpoint BEFORE INSERT OR UPDATE OF checkpoint_version, private_state, state_hash, room_id, roster_user_ids, game_id
  ON public.game_recovery_checkpoints FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_game_write();
CREATE TRIGGER guard_legacy_pique BEFORE INSERT ON public.pique_restart_settlements
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_game_write();
