\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database()<>'referencias_real' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de referencias';
  END IF;
  IF to_regclass('public.tracking_references') IS NULL THEN RAISE EXCEPTION 'Falta el registro'; END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id,email) SELECT ('76000000-0000-4000-8000-00000000000'||i)::uuid,
  'ref_'||i||'@example.invalid' FROM generate_series(1,4) i;
INSERT INTO public.profiles(id,username) SELECT id,split_part(email,'@',1) FROM auth.users
  WHERE email LIKE 'ref_%@example.invalid' ORDER BY email;
UPDATE public.profiles SET role='admin' WHERE username='ref_4';
-- El clon no ejecuta el alta de Auth. El destinatario empieza con la
-- billetera vacía que crea handle_new_user, antes de su primer abono.
INSERT INTO public.wallets(user_id) VALUES ('76000000-0000-4000-8000-000000000002')
  ON CONFLICT (user_id) DO NOTHING;
UPDATE public.feature_flags SET enabled=true WHERE key='transfers_enabled';
INSERT INTO public.deposit_requests(id,user_id,amount_cents)
  VALUES ('80000000-0000-4000-8000-000000000001','76000000-0000-4000-8000-000000000001',5000000);
INSERT INTO public.withdrawal_requests(id,user_id,amount_cents) SELECT
  ('81000000-0000-4000-8000-00000000000'||i)::uuid,'76000000-0000-4000-8000-000000000001',
  CASE WHEN i=3 THEN 9000000 ELSE 100000 END FROM generate_series(1,3) i;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}';
DO $$ DECLARE d text:='80000000-0000-4000-8000-000000000001'; w text:='81000000-0000-4000-8000-000000000001';
BEGIN
  IF public.tracking_labels('deposit',ARRAY[d])->>d IS DISTINCT FROM 'DEP-1'
    OR public.tracking_labels('withdrawal',ARRAY[w])->>w IS DISTINCT FROM 'RET-1'
    OR public.tracking_labels('player',ARRAY[auth.uid()::text])->>auth.uid()::text IS DISTINCT FROM 'J-1'
    THEN RAISE EXCEPTION 'Solicitud pendiente sin número'; END IF;
  BEGIN PERFORM * FROM public.tracking_references; RAISE EXCEPTION 'Lectura directa'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.admin_tracking_find('DEP-1'); RAISE EXCEPTION 'Búsqueda abierta'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal1"}';
DO $$ BEGIN
  BEGIN PERFORM public.admin_tracking_find('DEP-1'); RAISE EXCEPTION 'Sin MFA'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}';
DO $$ DECLARE d uuid:='80000000-0000-4000-8000-000000000001'; w uuid:='81000000-0000-4000-8000-000000000001';
  r jsonb; s jsonb;
BEGIN
  r:=public.process_admin_transaction(d,'completed');
  s:=public.process_admin_transaction(w,'completed');
  IF r->>'success' IS DISTINCT FROM 'true' OR s->>'success' IS DISTINCT FROM 'true'
    OR public.admin_tracking_find('DEP-1')->'entries'->>0 IS DISTINCT FROM r->>'ledger_id'
    OR public.admin_tracking_find('RET-1')->'entries'->>0 IS DISTINCT FROM s->>'ledger_id'
    OR public.tracking_labels('ledger',ARRAY[r->>'ledger_id'])->>(r->>'ledger_id') IS DISTINCT FROM 'DEP-1'
    THEN RAISE EXCEPTION 'Aprobación sin vínculo % %',r,s; END IF;
  IF NOT (public.process_admin_transaction(d,'completed') ? 'error')
    OR public.process_admin_transaction('81000000-0000-4000-8000-000000000002','failed')->>'success' IS DISTINCT FROM 'true'
    OR NOT (public.process_admin_transaction('81000000-0000-4000-8000-000000000003','completed') ? 'error')
    OR public.admin_tracking_find('RET-2')->'entries' IS DISTINCT FROM '[]'::jsonb
    OR public.admin_tracking_find('RET-3')->'entries' IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'Reintento, rechazo o saldo insuficiente'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger)<>2 OR (SELECT balance_cents FROM public.wallets WHERE user_id='76000000-0000-4000-8000-000000000001')<>4900000
    THEN RAISE EXCEPTION 'Saldo o asientos alterados'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal1"}';
DO $$ DECLARE op uuid:=gen_random_uuid(); dest uuid:='76000000-0000-4000-8000-000000000002'; r jsonb; retry jsonb;
BEGIN
  r:=public.transfer_from_wallet(op,dest,100000);
  retry:=public.transfer_from_wallet(op,dest,100000);
  IF r->>'display_reference' IS DISTINCT FROM 'TRF-1' OR r->>'idempotent' IS DISTINCT FROM 'false'
    OR retry->>'display_reference' IS DISTINCT FROM 'TRF-1' OR retry->>'idempotent' IS DISTINCT FROM 'true'
    THEN RAISE EXCEPTION 'Referencia de envío o reintento incorrectos'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE type='transfer')<>2
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='76000000-0000-4000-8000-000000000001') IS DISTINCT FROM 4800000
    OR (SELECT balance_cents FROM public.wallets WHERE user_id='76000000-0000-4000-8000-000000000002') IS DISTINCT FROM 100000
    THEN RAISE EXCEPTION 'El reintento debe conservar los dos asientos y ambos saldos'; END IF;
END $$;
SELECT set_config('test.ids',(SELECT array_agg(id::text)::text FROM public.ledger WHERE type='transfer'),true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE u uuid; codes jsonb;
BEGIN
  FOR n IN 1..3 LOOP
    u:=('76000000-0000-4000-8000-00000000000'||n)::uuid;
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
    codes:=public.tracking_labels('ledger',current_setting('test.ids')::text[]);
    IF (n=3 AND codes<>'{}') OR (n<3 AND (SELECT array_agg(value) FROM jsonb_each_text(codes)) IS DISTINCT FROM ARRAY['TRF-1'])
      THEN RAISE EXCEPTION 'Acceso de contraparte'; END IF;
    IF n>1 AND public.tracking_labels('deposit',ARRAY['80000000-0000-4000-8000-000000000001'])<>'{}'
      THEN RAISE EXCEPTION 'Solicitud ajena'; END IF;
  END LOOP;
END $$;
RESET ROLE;
-- El ajuste de soporte y la compensación tienen el mismo tipo contable en main.
DO $$ DECLARE u uuid:='76000000-0000-4000-8000-000000000001'; r jsonb; s jsonb;
BEGIN
  r:=public.process_ledger_entry(u,100000,'adjustment','debit',p_reference_id=>'ajuste-1');
  s:=public.process_ledger_entry(u,100000,'adjustment','credit',p_reference_id=>'investigation:1',
    p_metadata=>'{"operation_kind":"admin_investigation_compensation"}');
  IF public.tracking_labels('ledger',ARRAY[r->>'ledger_id',s->>'ledger_id'])<>'{}'
     OR NOT EXISTS(SELECT FROM public.tracking_references WHERE source_id=r->>'ledger_id' AND display_reference='AJU-1')
     OR NOT EXISTS(SELECT FROM public.tracking_references WHERE source_id=s->>'ledger_id' AND display_reference='COMP-1')
    THEN RAISE EXCEPTION 'Ajuste o compensación mal identificados'; END IF;
END $$;
INSERT INTO public.tables(id,name,game_type,max_players,lobby_slot)
  VALUES ('75000000-0000-4000-8000-000000000001','Uno','primera',3,1);
INSERT INTO public.games(id,table_id,status)
  VALUES ('77000000-0000-4000-8000-000000000001','75000000-0000-4000-8000-000000000001','in_progress');
DO $$ DECLARE g uuid:='77000000-0000-4000-8000-000000000001'; u uuid:='76000000-0000-4000-8000-000000000001';
BEGIN
  IF public.tracking_room('sala','Uno')->>'table' IS DISTINCT FROM 'M-1'
    OR public.tracking_room('sala','Uno',g)->>'room' IS DISTINCT FROM 'SAL-1'
    OR public.tracking_room('otra','Uno',g)->>'game' IS DISTINCT FROM 'MAN-1'
    THEN RAISE EXCEPTION 'Identidad de mesa, sala o mano'; END IF;
  PERFORM public.process_ledger_entry(u,100000,'bet','debit',g,NULL,NULL,'bet-1');
  PERFORM public.process_ledger_entry(u,100000,'refund','credit',g,NULL,NULL,'refund-1');
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"76000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}';
DO $$ BEGIN
  IF public.admin_tracking_find('MAN-1') IS NOT NULL OR public.admin_tracking_find('MAN-1/1') IS NOT NULL
    OR jsonb_array_length(public.admin_tracking_find('TRF-1')->'entries') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Visibilidad administrativa'; END IF;
  IF EXISTS(SELECT FROM public.ledger WHERE game_id='77000000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'El panel puede localizar asientos de la mano activa por UUID';
  END IF;
  IF (SELECT count(*) FROM public.ledger WHERE type='transfer')<>2 THEN
    RAISE EXCEPTION 'Los asientos de la transferencia deben seguir visibles';
  END IF;
END $$;
RESET ROLE;
UPDATE public.games SET status='finished' WHERE id='77000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE game_id='77000000-0000-4000-8000-000000000001')<>2 THEN
    RAISE EXCEPTION 'Se perdió el acceso a los asientos al cerrar la mano';
  END IF;
  IF public.admin_tracking_find('MAN-1/2')->>'id' IS DISTINCT FROM (SELECT id::text FROM public.ledger WHERE reference_id='refund-1')
    OR public.admin_tracking_find('MAN-1/1') IS NULL THEN RAISE EXCEPTION 'Asiento de mano'; END IF;
END $$;
ROLLBACK;
