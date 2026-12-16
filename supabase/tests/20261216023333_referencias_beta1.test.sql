\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'referencias' OR current_setting('listen_addresses')<>'' THEN RAISE EXCEPTION 'Solo local'; END IF;
  IF to_regclass('public.tracking_references') IS NULL THEN RAISE EXCEPTION 'Falta el registro de referencias'; END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.tables(id,name,game_type,max_players,lobby_slot)
  VALUES ('75000000-0000-4000-8000-000000000001','Uno','primera',3,1);
-- Simula una mano creada antes de instalar la guarda de campaña, solo en este clon.
ALTER TABLE public.games DISABLE TRIGGER beta_guard_new_game;
INSERT INTO public.games(id,table_id,status) VALUES('77000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','in_progress');
INSERT INTO public.games(id,table_id,status) VALUES('77000000-0000-4000-8000-000000000002','75000000-0000-4000-8000-000000000001','finished');
ALTER TABLE public.games ENABLE TRIGGER beta_guard_new_game;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
DO $$ BEGIN
  IF public.tracking_room('sala','75000000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001')->>'game'
    IS DISTINCT FROM 'MAN-1' THEN RAISE EXCEPTION 'No se recuperó la partida abierta antes de la campaña'; END IF;
END $$;
UPDATE public.beta_campaign SET enabled=false;
UPDATE public.beta_campaign SET enabled=true;
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('76000000-0000-4000-8000-00000000000'||n)::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,4) n;
UPDATE public.profiles SET role='admin' WHERE id='76000000-0000-4000-8000-000000000004';
SET LOCAL ROLE authenticated;
DO $$ DECLARE u uuid; op uuid:=gen_random_uuid(); r jsonb; c jsonb;
BEGIN
  FOR n IN 1..3 LOOP
    u:=('76000000-0000-4000-8000-00000000000'||n)::uuid;
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
    IF public.claim_beta_credit('welcome')->>'display_reference' IS DISTINCT FROM 'BIE-'||n
      OR public.tracking_labels('player',ARRAY[u::text])->>u::text IS DISTINCT FROM 'J-'||n
      THEN RAISE EXCEPTION 'Numeración de bienvenida'; END IF;
  END LOOP;
  r:=public.claim_beta_credit('recharge',op);
  IF r->>'display_reference' IS DISTINCT FROM 'REC-1' OR r IS DISTINCT FROM public.claim_beta_credit('recharge',op)
    THEN RAISE EXCEPTION 'Recarga duplicada'; END IF;
  r:=public.transfer_beta_wallet(gen_random_uuid(),'76000000-0000-4000-8000-000000000002',100000);
  IF r->>'display_reference' IS DISTINCT FROM 'TRF-1' THEN RAISE EXCEPTION 'Envío'; END IF;
  c:=public.create_support_ticket(op,'Ayuda');
  r:=public.create_support_issue('transfer_missing','Prueba','TRF-1');
  IF public.tracking_labels('ticket',ARRAY[op::text])->>op::text IS DISTINCT FROM 'CAS-1'
    OR public.tracking_labels('issue',ARRAY[r->>'ticket_id'])->>(r->>'ticket_id') IS DISTINCT FROM 'CAS-2'
    THEN RAISE EXCEPTION 'Casos % %',c,r; END IF;
  BEGIN PERFORM public.admin_tracking_find('REC-1'); RAISE EXCEPTION 'Jugador buscó'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM * FROM public.tracking_references; RAISE EXCEPTION 'Lectura directa'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SELECT set_config('test.ids',(SELECT array_agg(id::text)::text FROM public.ledger WHERE type='demo_transfer'),true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE n int; result jsonb;
BEGIN
  FOR n IN 1..3 LOOP
    PERFORM set_config('request.jwt.claims',json_build_object('sub','76000000-0000-4000-8000-00000000000'||n,'role','authenticated')::text,true);
    result:=public.tracking_labels('ledger',current_setting('test.ids')::text[]);
    IF (n=1 AND result<>'{}') OR (n>1 AND (SELECT array_agg(value) FROM jsonb_each_text(result)) IS DISTINCT FROM ARRAY['TRF-1'])
      THEN RAISE EXCEPTION 'Transferencia ajena o código distinto %',result; END IF;
  END LOOP;
END $$;
RESET ROLE;
UPDATE public.games SET status='in_progress' WHERE status='in_progress';
DO $$ BEGIN
  IF EXISTS(SELECT FROM public.tracking_references WHERE kind='game' AND source_id='77000000-0000-4000-8000-000000000002')
    THEN RAISE EXCEPTION 'Se numeró el historial anterior'; END IF;
END $$;
DO $$ DECLARE g uuid:='77000000-0000-4000-8000-000000000001'; t uuid:='75000000-0000-4000-8000-000000000001';
BEGIN
  IF public.tracking_room('sala',t)->>'table' IS DISTINCT FROM 'M-1'
    OR public.tracking_room('sala',t,g)->>'room' IS DISTINCT FROM 'SAL-1'
    OR public.tracking_room('otra',t,g)->>'game' IS DISTINCT FROM 'MAN-1' THEN RAISE EXCEPTION 'Sala y mesa'; END IF;
  BEGIN
    PERFORM public.tracking_room('sala',t,'77000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Se aceptó una mano sin referencia';
  EXCEPTION WHEN no_data_found THEN
    IF SQLERRM <> 'Partida sin referencia para esta mesa' THEN RAISE; END IF;
  END;
  PERFORM public.process_ledger_entry(auth.uid(),100000,'bet','debit',g,NULL,NULL,'bet-1');
  PERFORM public.process_ledger_entry(auth.uid(),100000,'refund','credit',g,NULL,NULL,'refund-1');
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal1"}';
DO $$ BEGIN
  BEGIN PERFORM public.admin_tracking_find('REC-1'); RAISE EXCEPTION 'Sin MFA'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}';
DO $$ BEGIN
  IF public.admin_tracking_find('MAN-1/1') IS NOT NULL OR public.admin_tracking_find('MAN-1') IS NOT NULL
    OR jsonb_array_length(public.admin_tracking_find('TRF-1')->'entries') IS DISTINCT FROM 2
    THEN RAISE EXCEPTION 'Acceso administrativo'; END IF;
END $$;
RESET ROLE;
UPDATE public.games SET status='finished';
DO $$ BEGIN
  IF public.admin_tracking_find('MAN-1/2')->>'id' IS DISTINCT FROM (SELECT id::text FROM public.ledger WHERE type='refund')
     OR public.admin_tracking_find('MAN-1/1') IS NULL THEN RAISE EXCEPTION 'Movimiento sin referencia'; END IF;
END $$;
INSERT INTO public.game_replays(game_id,room_id,players,timeline,rng_seed)
  VALUES ('77000000-0000-4000-8000-000000000001','sala',
    '[{"userId":"76000000-0000-4000-8000-000000000001"}]','[]','fixture');
INSERT INTO public.server_alerts(id,severity,category,title)
  VALUES ('71000000-0000-4000-8100-000000000010','info','system','Alerta de prueba');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF public.admin_tracking_find('ALE-1')->>'id' IS DISTINCT FROM '71000000-0000-4000-8100-000000000010'
    OR public.admin_tracking_find('MAN-1')->>'replay' IS NULL THEN RAISE EXCEPTION 'Búsqueda de alerta o repetición'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000001","aal":"aal1"}';
DO $$ BEGIN
  IF public.tracking_labels('room',ARRAY['sala'])->>'sala' IS DISTINCT FROM 'SAL-1'
    OR public.tracking_labels('game',ARRAY['77000000-0000-4000-8000-000000000001'])->>'77000000-0000-4000-8000-000000000001' IS DISTINCT FROM 'MAN-1'
    OR public.tracking_labels('alert',ARRAY['71000000-0000-4000-8100-000000000010']) <> '{}' THEN RAISE EXCEPTION 'Permisos del participante'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000002","aal":"aal1"}';
DO $$ BEGIN
  IF public.tracking_labels('room',ARRAY['sala']) <> '{}'
    OR public.tracking_labels('game',ARRAY['77000000-0000-4000-8000-000000000001']) <> '{}'
    THEN RAISE EXCEPTION 'Acceso de un tercero'; END IF;
END $$;
ROLLBACK;
