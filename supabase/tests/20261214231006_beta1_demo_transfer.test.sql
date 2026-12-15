\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'beta_transfer' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de transferencias demo';
  END IF;
  IF has_function_privilege('authenticated','public.lookup_user_by_phone(text)','EXECUTE')
    OR has_function_privilege('service_role','public.lookup_user_by_phone(text)','EXECUTE')
    OR has_function_privilege('anon','public.lookup_user_by_phone(text)','EXECUTE')
  THEN RAISE EXCEPTION 'La búsqueda de destinatario por teléfono sigue accesible'; END IF;
  IF has_function_privilege('authenticated','public.transfer_beta_table(uuid,uuid,uuid,bigint,text,uuid,uuid,bigint,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.transfer_beta_wallet(uuid,uuid,bigint)','EXECUTE')
     OR has_function_privilege('service_role','public.transfer_beta_wallet(uuid,uuid,bigint)','EXECUTE')
     OR has_function_privilege('authenticated','public.transfer_from_wallet(uuid,uuid,bigint)','EXECUTE')
     OR has_function_privilege('service_role','public.transfer_from_table(uuid,uuid,text,uuid,bigint)','EXECUTE')
  THEN RAISE EXCEPTION 'Permiso financiero indebido'; END IF;
END $$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('76000000-0000-4000-8000-00000000000'||n)::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,5) n;
SET LOCAL ROLE authenticated;
DO $$ DECLARE u uuid;
BEGIN
  FOR u IN SELECT ('76000000-0000-4000-8000-00000000000'||n)::uuid FROM generate_series(1,5) n LOOP
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
UPDATE public.profiles SET username='Jugador'||right(id::text,1);
UPDATE public.profiles SET role='admin' WHERE id='76000000-0000-4000-8000-000000000005';
-- La búsqueda general entrega diez coincidencias. Para la billetera el alias
-- exacto debe estar disponible incluso con muchos resultados parciales.
INSERT INTO auth.users(id,raw_user_meta_data)
  SELECT gen_random_uuid(),jsonb_build_object('username','AAJugador2_'||n) FROM generate_series(1,12) n;
CREATE FUNCTION pg_temp.reject_send(dest uuid, amount bigint, expected text, op uuid DEFAULT gen_random_uuid())
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.transfer_beta_wallet(op,dest,amount);
  RAISE EXCEPTION 'Envío inesperado %', amount;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM <> expected THEN RAISE; END IF;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000005","role":"authenticated","aal":"aal2"}';
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',100000,'Envío no disponible');
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.search_player_aliases('Jugador2') WHERE username='Jugador2')
  THEN RAISE EXCEPTION 'El apodo exacto quedó oculto entre coincidencias parciales'; END IF;
END $$;
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000005',100000,'Envío no disponible');
SELECT pg_temp.reject_send(auth.uid(),100000,'Solicitud inválida');
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',n,'Solicitud inválida')
  FROM unnest(ARRAY[NULL,-1,0,99999,100001,5000001,5100000]) n;
RESET ROLE;
UPDATE public.beta_campaign SET ends_at=now()-interval '1 second';
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',100000,'Envío no disponible');
UPDATE public.beta_campaign SET ends_at=now()+interval '30 days';
UPDATE auth.users SET phone_confirmed_at=NULL WHERE id='76000000-0000-4000-8000-000000000002';
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',100000,'Envío no disponible');
UPDATE auth.users SET phone_confirmed_at=now();

-- Fallo en el crédito tras el débito. Ningún asiento ni cupo puede persistir.
CREATE FUNCTION pg_temp.fail_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Crédito interrumpido'; END $$;
CREATE TRIGGER fail_credit BEFORE INSERT ON public.ledger FOR EACH ROW
  WHEN (NEW.type='demo_transfer' AND NEW.direction='credit') EXECUTE FUNCTION pg_temp.fail_credit();
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',5000000,'Crédito interrumpido');
DROP TRIGGER fail_credit ON public.ledger;
SET LOCAL ROLE authenticated;
DO $$ DECLARE
  b uuid:='76000000-0000-4000-8000-000000000002';
  op uuid:=gen_random_uuid();
  r jsonb;
BEGIN
  r:=public.transfer_beta_wallet(op,b,5000000);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'sender_balance_after' IS DISTINCT FROM '1595000000'
    OR r ?| ARRAY['recipient_balance_after','recipient_cursor','sender_cursor']
    OR (r-'idempotent') IS DISTINCT FROM (public.transfer_beta_wallet(op,b,5000000)-'idempotent')
    OR (SELECT count(*) FROM public.ledger WHERE type='demo_transfer')<>1
  THEN RAISE EXCEPTION 'Recibo o visibilidad indebidos'; END IF;
  PERFORM pg_temp.reject_send(b,100000,'Operación en conflicto',op);
  PERFORM pg_temp.reject_send(b,5000000,'Envío ya utilizado');
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET ends_at=ends_at+interval '10 days';
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',100000,'Envío ya utilizado');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000003","role":"authenticated"}';
DO $$ BEGIN
  IF EXISTS(SELECT FROM public.player_transfers) OR EXISTS(SELECT FROM public.ledger WHERE type='demo_transfer')
  THEN RAISE EXCEPTION 'Tercero accedió a los envíos'; END IF;
END $$;
RESET ROLE;

-- B recibió de A y conserva su único envío. Mínimo libre exacto para C.
INSERT INTO public.tables(id,name,game_type,table_category,max_players,sort_order)
  VALUES ('75000000-0000-4000-8000-000000000001','Prueba','primera','custom',3,9999);
-- Agotar el presupuesto a lo largo de 160 manos respetando el límite de la demo.
DO $$ DECLARE g uuid; r jsonb; amount integer;
BEGIN
  FOR n IN 1..160 LOOP
    g:=gen_random_uuid();
    amount:=CASE WHEN n<160 THEN 10000000 ELSE 4900000 END;
    INSERT INTO public.games(id,table_id,status) VALUES(g,'75000000-0000-4000-8000-000000000001','in_progress');
    r:=public.process_ledger_entry(auth.uid(),amount,'bet','debit',g,NULL,NULL,'prueba-saldo-'||g);
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'No se preparó el saldo de prueba'; END IF;
    r:=public.award_pot('76000000-0000-4000-8000-000000000004',amount,0,g,NULL,NULL);
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Quedó un pozo sin liquidar'; END IF;
    UPDATE public.games SET status='finished' WHERE id=g;
  END LOOP;
END $$;
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000004',200000,'Saldo insuficiente');
SELECT public.transfer_beta_wallet(gen_random_uuid(),'76000000-0000-4000-8000-000000000004',100000);
SET LOCAL ROLE service_role;
DO $$ DECLARE
  a uuid:='76000000-0000-4000-8000-000000000001';
  b uuid:='76000000-0000-4000-8000-000000000002';
  la uuid:=gen_random_uuid(); lb uuid:=gen_random_uuid();
  op uuid:=gen_random_uuid(); r jsonb;
BEGIN
  PERFORM public.reserve_beta_seat(a,'mesa','local',5000000,la);
  PERFORM public.reserve_beta_seat(b,'mesa','local',5000000,lb);
  BEGIN
    PERFORM public.transfer_beta_table(op,b,a,100000,'mesa',lb,gen_random_uuid(),5000000,'local','Jugador1');
    RAISE EXCEPTION 'Reserva ajena';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Envío no disponible' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.transfer_beta_table(op,a,b,100000,'mesa',la,lb,5000000,'local','Jugador2');
    RAISE EXCEPTION 'Duplicó el cupo al cambiar de canal';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Envío ya utilizado' THEN RAISE; END IF; END;
  BEGIN
    PERFORM public.transfer_beta_table(op,b,a,100000,'mesa',lb,la,5000000,'local','Otro');
    RAISE EXCEPTION 'Se aceptó un apodo de mesa diferente al de la cuenta';
  EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Envío no disponible' THEN RAISE; END IF; END;
  r:=public.transfer_beta_table(op,b,a,100000,'mesa',lb,la,5000000,'local','Jugador1');
  IF r->>'sender_balance_after' IS DISTINCT FROM '1604900000'
    OR r->>'recipient_balance_after' IS DISTINCT FROM '1595100000'
    OR NOT (r ?& ARRAY['sender_cursor','recipient_cursor'])
    OR (r-'idempotent') IS DISTINCT FROM (public.transfer_beta_table(op,b,a,100000,'mesa',lb,la,5000000,'local','Jugador1')-'idempotent')
  THEN RAISE EXCEPTION 'Recibo de mesa incorrecto'; END IF;
END $$;
RESET ROLE;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated"}';
SELECT pg_temp.reject_send('76000000-0000-4000-8000-000000000002',100000,'Envío no disponible');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.player_transfers)<>3
     OR (SELECT count(*) FROM public.ledger WHERE type='demo_transfer')<>6
     OR EXISTS (SELECT FROM public.wallets w WHERE w.balance_cents IS DISTINCT FROM coalesce(
       (SELECT sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END)
        FROM public.ledger WHERE user_id=w.user_id),0))
  THEN RAISE EXCEPTION 'Falta un movimiento o hay descuadre'; END IF;
END $$;
ROLLBACK;
