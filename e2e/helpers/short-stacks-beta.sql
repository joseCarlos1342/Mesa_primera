-- En la campaña todos reciben la misma bienvenida. Preparar tres saldos menores
-- que el límite por mano con partidas liquidadas, sin escribir wallets ni ledger.
BEGIN;
SET LOCAL mesa.qa_players = :'players';
SET LOCAL mesa.qa_table = :'table_id';
DO $$
DECLARE
  ids uuid[] := current_setting('mesa.qa_players')::uuid[];
  mesa uuid := current_setting('mesa.qa_table')::uuid;
  game uuid;
  stake integer;
  prize integer;
  receipt jsonb;
BEGIN
  IF NOT public.beta_campaign_active('local') OR cardinality(ids) IS DISTINCT FROM 5
    OR NOT EXISTS (SELECT FROM public.tables WHERE id=mesa AND name LIKE 'QA Lote 15 %')
    OR (SELECT count(*) FROM public.profiles p JOIN public.wallets w ON w.user_id=p.id
        WHERE p.id=ANY(ids) AND p.username LIKE 'qa_l15_%' AND w.balance_cents=1600000000) <> 5
  THEN RAISE EXCEPTION 'Solo jugadores sintéticos nuevos en una mesa de prueba local'; END IF;
  FOR n IN 1..160 LOOP
    INSERT INTO public.games(table_id,status) VALUES (mesa,'in_progress') RETURNING id INTO game;
    stake := CASE WHEN n=160 THEN 4500000 ELSE 10000000 END;
    FOR seat IN 1..3 LOOP
      receipt := public.process_ledger_entry(ids[seat],stake,'bet','debit',game,mesa,NULL,'qa-'||game||'-'||seat);
      IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta previa rechazada'; END IF;
    END LOOP;
    prize := 3*stake;
    receipt := public.award_pot(ids[4+n%2],prize-prize/20,prize/20,game,mesa,
      jsonb_build_object('operation_id','qa-pot-'||game));
    IF receipt->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Liquidación previa rechazada'; END IF;
    UPDATE public.games SET status='finished' WHERE id=game;
  END LOOP;
  IF (SELECT count(*) FROM public.wallets WHERE user_id=ANY(ids[1:3]) AND balance_cents=5500000) <> 3
    THEN RAISE EXCEPTION 'No se verificaron los tres saldos de 55.000 fichas'; END IF;
END $$;
COMMIT;
