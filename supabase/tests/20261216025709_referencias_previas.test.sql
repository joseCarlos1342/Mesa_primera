\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'referencias_previas' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de referencias previas';
  END IF;
END $$;

INSERT INTO public.tables(id,name,game_type,max_players,lobby_slot)
  VALUES ('75000000-0000-4000-8000-000000000001','Uno','primera',3,1);
INSERT INTO public.games(id,table_id,status) VALUES
  ('77000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','in_progress'),
  ('77000000-0000-4000-8000-000000000002','75000000-0000-4000-8000-000000000001','finished');

\i ../migrations/20261216025709_referencias_dinero_real.sql

DO $$ DECLARE g uuid:='77000000-0000-4000-8000-000000000001'; r jsonb;
BEGIN
  r:=public.tracking_room('sala','Uno',g);
  IF r->>'game' IS DISTINCT FROM 'MAN-1' OR r->>'table' IS DISTINCT FROM 'M-1' THEN
    RAISE EXCEPTION 'La mano abierta no se puede recuperar';
  END IF;
  UPDATE public.games SET status='in_progress' WHERE id=g;
  IF public.tracking_room('sala','Uno',g) IS DISTINCT FROM r
     OR (SELECT count(*) FROM public.tracking_references WHERE kind='game')<>1 THEN
    RAISE EXCEPTION 'Se renumeró una mano o se modificó el historial cerrado';
  END IF;
END $$;
