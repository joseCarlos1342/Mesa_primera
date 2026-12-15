\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'beta_economy' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Solo en el clon local de Beta 1';
  END IF;
END $$;

DO $$ DECLARE r text; t text; f regprocedure; BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.beta_campaign'::regclass)
     OR has_function_privilege('anon','public.claim_beta_credit(text,uuid)','EXECUTE')
     OR has_function_privilege('service_role','public.claim_beta_credit(text,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.beta_campaign_active(text)','EXECUTE')
     OR has_function_privilege('authenticated','public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)','EXECUTE')
     OR has_function_privilege('service_role','public.award_pot(uuid,bigint,bigint,uuid)','EXECUTE')
    THEN RAISE EXCEPTION 'Privilegios de Beta 1'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH t IN ARRAY ARRAY['wallets','ledger','transactions','deposit_requests','withdrawal_requests','player_transfers'] LOOP
      IF has_table_privilege(r,'public.'||t,'INSERT,UPDATE,DELETE,TRUNCATE')
         OR has_any_column_privilege(r,'public.'||t,'INSERT,UPDATE') THEN
        RAISE EXCEPTION 'Escritura directa en % para %',t,r;
      END IF;
    END LOOP;
    FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='public'::regnamespace
      AND proname IN ('process_admin_transaction','claim_bonus','record_ledger_entry',
        'admin_adjust_user_balance','approve_admin_investigation_compensation','resolve_support_issue_adjustment',
        'transfer_from_table','transfer_from_wallet','transfer_between_players','_transfer_core',
        'apply_support_adjustment_internal','beta_post_internal') LOOP
      IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'RPC % abierta a %',f,r; END IF;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER beta_signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT ('72000000-0000-4000-8000-00000000000'||n)::uuid,'57300123456'||n,now(),'prueba'
  FROM generate_series(1,6) n;
-- Aislar el motivo del rechazo: todos salvo el quinto perfil tienen PIN.
UPDATE public.profiles p SET phone='+'||u.phone,has_pin=true FROM auth.users u
  WHERE p.id=u.id AND p.id IN ('72000000-0000-4000-8000-000000000002',
    '72000000-0000-4000-8000-000000000003','72000000-0000-4000-8000-000000000004');
UPDATE public.profiles SET role='admin' WHERE id='72000000-0000-4000-8000-000000000002';
UPDATE public.profiles SET is_banned=true WHERE id='72000000-0000-4000-8000-000000000003';
UPDATE auth.users SET phone_confirmed_at=NULL WHERE id='72000000-0000-4000-8000-000000000004';

-- Incluso con una política permisiva preexistente, rechazar el comprobante.
INSERT INTO storage.buckets(id,name) VALUES('deposits','deposits'),('other','other');
CREATE POLICY fixture_storage_write ON storage.objects FOR INSERT TO authenticated WITH CHECK (true);

-- La base recién migrada está cerrada. Probar denegaciones reales y no solo recuentos.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"sub":"72000000-0000-4000-8000-000000000001","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
INSERT INTO storage.objects(bucket_id,name) VALUES('other','objeto');
DO $$ BEGIN
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES('deposits','comprobante');
    RAISE EXCEPTION 'Se pudo subir un comprobante';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.claim_beta_credit('welcome');
    RAISE EXCEPTION 'Emitió sin campaña';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.deposit_requests(user_id,amount_cents) VALUES(auth.uid(),1000000);
    RAISE EXCEPTION 'Depósito real';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.withdrawal_requests(user_id,amount_cents) VALUES(auth.uid(),1000000);
    RAISE EXCEPTION 'Retiro real';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES('local',true,now()-interval '1 hour',now()+interval '30 days');
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF public.beta_campaign_active('local') IS NOT TRUE OR public.beta_campaign_active('beta1-demo') IS NOT FALSE
    THEN RAISE EXCEPTION 'Destino cruzado'; END IF;
  BEGIN
    PERFORM public.process_ledger_entry('72000000-0000-4000-8000-000000000001',100000,'deposit','credit');
    RAISE EXCEPTION 'Ruta de depósito abierta';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.process_ledger_entry('72000000-0000-4000-8000-000000000001',100000,'demo_welcome','credit');
    RAISE EXCEPTION 'Emisión genérica';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ DECLARE n int; BEGIN
  FOR n IN 2..5 LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub','72000000-0000-4000-8000-00000000000'||n,'aal','aal2','role','authenticated')::text,true);
    BEGIN
      UPDATE public.beta_campaign SET enabled=false;
      RAISE EXCEPTION 'Se pudo cambiar la campaña';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM 1 FROM public.beta_campaign;
      RAISE EXCEPTION 'Configuración expuesta';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      PERFORM public.claim_beta_credit('welcome');
      RAISE EXCEPTION 'Cuenta no apta %',n;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
SET LOCAL request.jwt.claims='{"sub":"72000000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ DECLARE a jsonb; BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'Recarga antes de bienvenida';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.claim_beta_credit('recharge');
    RAISE EXCEPTION 'Recarga sin referencia';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  a:=public.claim_beta_credit('welcome');
  IF a IS DISTINCT FROM public.claim_beta_credit('welcome') OR (a->>'balance_after')::bigint IS DISTINCT FROM 1600000000
    THEN RAISE EXCEPTION 'Bienvenida no idempotente'; END IF;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET enabled=false;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'Acreditó con la campaña en pausa';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET enabled=true;
INSERT INTO public.table_seats(user_id,room_id) VALUES('72000000-0000-4000-8000-000000000001','beta');
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'Recargó sentado';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DELETE FROM public.table_seats WHERE user_id='72000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ DECLARE a jsonb; BEGIN
  a:=public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000001');
  IF a IS DISTINCT FROM public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000001')
    OR (a->>'balance_after')::bigint IS DISTINCT FROM 3200000000 THEN RAISE EXCEPTION 'Recarga no idempotente'; END IF;
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'Segunda recarga';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL request.jwt.claims='{"sub":"72000000-0000-4000-8000-000000000006","role":"authenticated"}';
SELECT public.sync_my_auth_profile(true);
SELECT public.sync_my_auth_profile(true);
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE type='demo_welcome') <> 2
     OR (SELECT count(*) FROM public.ledger WHERE type='demo_recharge') <> 1
     OR (SELECT sum(balance_cents) FROM public.wallets) <> 4800000000 THEN
    RAISE EXCEPTION 'Saldo final o abono automático incorrecto'; END IF;
END $$;
-- Una escritura de billetera que no se confirma debe revertir el asiento.
CREATE FUNCTION pg_temp.reject_wallet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RETURN NULL; END $$;
CREATE TRIGGER failed_wallet BEFORE UPDATE ON public.wallets FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_wallet();
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Recarga sin billetera';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $$;
RESET ROLE;
DROP TRIGGER failed_wallet ON public.wallets;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger)<>3 THEN RAISE EXCEPTION 'Quedó un asiento parcial'; END IF;
END $$;

-- Probar el contrato del motor sobre la economía ya restringida.
INSERT INTO public.tables(id,name,game_type,table_category,max_players,sort_order)
  VALUES ('75000000-0000-4000-8000-000000000001','Prueba','primera','custom',3,9999);
INSERT INTO public.games(id,table_id,status) VALUES('76000000-0000-4000-8000-000000000001',
  '75000000-0000-4000-8000-000000000001','in_progress');
SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid := '72000000-0000-4000-8000-000000000006';
  g uuid := '76000000-0000-4000-8000-000000000001';
  r jsonb; retry jsonb;
BEGIN
  r:=public.process_ledger_entry(u,1600000001,'bet','debit',g,NULL,NULL,'sin-saldo');
  IF r->>'error' IS DISTINCT FROM 'Saldo insuficiente' THEN RAISE EXCEPTION 'Débito sin saldo'; END IF;
  r:=public.process_ledger_entry(u,500000,'bet','debit',g,NULL,NULL,'pique-demo');
  retry:=public.process_ledger_entry(u,500000,'bet','debit',g,NULL,NULL,'pique-demo');
  IF r->>'success' IS DISTINCT FROM 'true' OR retry->>'idempotent' IS DISTINCT FROM 'true'
     OR retry->>'ledger_id' IS DISTINCT FROM r->>'ledger_id' THEN RAISE EXCEPTION 'Pique duplicado'; END IF;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET ends_at=now()-interval '1 minute';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000002');
    RAISE EXCEPTION 'Acreditó fuera de plazo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.claim_beta_credit('welcome')->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'No recuperó el recibo tras el cierre'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
DO $$ DECLARE
  u uuid := '72000000-0000-4000-8000-000000000006';
  g uuid := '76000000-0000-4000-8000-000000000001';
  r jsonb;
BEGIN
  IF public.beta_campaign_active('local') THEN RAISE EXCEPTION 'Campaña vencida'; END IF;
  UPDATE public.games SET status='in_progress' WHERE id=g;
  r:=public.award_pot(u,475000::integer,25000::integer,g,NULL,'{"operation_id":"premio-demo"}'::jsonb);
  IF (r->>'balance_after')::bigint IS DISTINCT FROM 1599975000 THEN
    RAISE EXCEPTION 'No terminó la liquidación con comisión'; END IF;
  UPDATE public.games SET status='finished' WHERE id=g;
  BEGIN
    UPDATE public.games SET status='in_progress' WHERE id=g;
    RAISE EXCEPTION 'Reabrió una mano cerrada';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.games(id,table_id,status) VALUES(gen_random_uuid(),
      '75000000-0000-4000-8000-000000000001','in_progress');
    RAISE EXCEPTION 'Abrió una mano fuera de plazo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.beta_campaign SET ends_at=now()+interval '45 days';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  IF (public.claim_beta_credit('recharge','74000000-0000-4000-8000-000000000002')->>'balance_after')::bigint
    IS DISTINCT FROM 3199975000 THEN RAISE EXCEPTION 'El fallo anterior consumió el cupo'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"sub":"72000000-0000-4000-8000-000000000001","role":"authenticated"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.claim_beta_credit('recharge',gen_random_uuid());
    RAISE EXCEPTION 'La ampliación renovó el cupo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger WHERE type='demo_recharge') <> 2 OR EXISTS (
    SELECT FROM public.wallets w WHERE balance_cents IS DISTINCT FROM
      (SELECT coalesce(sum(CASE direction WHEN 'credit' THEN amount_cents ELSE -amount_cents END),0)
         FROM public.ledger WHERE user_id=w.user_id)
  ) THEN RAISE EXCEPTION 'Descuadre al finalizar'; END IF;
END $$;
ROLLBACK;
