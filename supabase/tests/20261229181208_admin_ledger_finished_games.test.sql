\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'admin_ledger_real' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local de visibilidad del ledger';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id,email) VALUES
  ('76000000-0000-4000-8000-000000000001','jugador@example.invalid'),
  ('76000000-0000-4000-8000-000000000002','panel@example.invalid');
INSERT INTO public.profiles(id,username,role) VALUES
  ('76000000-0000-4000-8000-000000000001','jugador','player'),
  ('76000000-0000-4000-8000-000000000002','panel','admin');
INSERT INTO public.tables(id,name,game_type,max_players,lobby_slot)
  VALUES ('75000000-0000-4000-8000-000000000001','Uno','primera',3,1);
INSERT INTO public.games(id,table_id,status)
  VALUES ('77000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','in_progress');

DO $$ DECLARE
  u uuid := '76000000-0000-4000-8000-000000000001';
  g uuid := '77000000-0000-4000-8000-000000000001';
BEGIN
  PERFORM public.process_ledger_entry(u,5000000,'deposit','credit',p_reference_id=>'ingreso');
  PERFORM public.process_ledger_entry(u,100000,'bet','debit',g,NULL,NULL,'apuesta');
  IF (SELECT count(*) FROM public.ledger) <> 2 THEN RAISE EXCEPTION 'Faltan los asientos de prueba'; END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}';
DO $$ BEGIN
  IF public.is_admin() IS NOT TRUE OR NOT EXISTS (SELECT FROM public.ledger WHERE reference_id='ingreso') THEN
    RAISE EXCEPTION 'El administrador perdió el acceso a movimientos ajenos al juego';
  END IF;
  IF EXISTS (SELECT FROM public.ledger WHERE game_id='77000000-0000-4000-8000-000000000001')
     OR EXISTS (SELECT FROM public.ledger WHERE reference_id='apuesta') THEN
    RAISE EXCEPTION 'Un filtro directo reveló la mano activa';
  END IF;
END $$;
RESET ROLE;
UPDATE public.games SET status='finished' WHERE id='77000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE reference_id='apuesta') <> 1 THEN
    RAISE EXCEPTION 'El asiento cerrado debe aparecer una sola vez';
  END IF;
END $$;
ROLLBACK;
