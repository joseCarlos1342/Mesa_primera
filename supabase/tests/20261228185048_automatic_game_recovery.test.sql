-- E-008. Clon efímero de PostgreSQL, sin credenciales ni datos reales.
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE role_name text; sig text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.game_recovery_authority'::regclass)
    THEN RAISE EXCEPTION 'Sello sin RLS'; END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF has_table_privilege(role_name,'public.game_recovery_authority','SELECT,INSERT,UPDATE,DELETE')
      THEN RAISE EXCEPTION 'Acceso directo al sello'; END IF;
    FOREACH sig IN ARRAY ARRAY[
      'public.validate_game_recovery_claim(uuid,bigint,text,uuid,bigint)',
      'public.check_game_recovery(uuid,bigint,text)', 'public.reopen_expired_recovered_games()',
      'public.resume_verified_game(uuid,text,uuid,bigint,bigint,text,text,jsonb,uuid[])',
      'public.write_recovered_game(uuid,text,uuid,bigint,text,jsonb)', 'public.expire_verified_game(uuid,bigint,text)'
    ] LOOP
      IF has_function_privilege(role_name,sig,'EXECUTE') IS DISTINCT FROM (role_name='service_role')
        THEN RAISE EXCEPTION 'Permiso incorrecto para %',sig; END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE TEMP TABLE ids AS SELECT gen_random_uuid() a,gen_random_uuid() b,gen_random_uuid() admin,
  gen_random_uuid() outsider,gen_random_uuid() t,gen_random_uuid() g,gen_random_uuid() owner_id;
GRANT SELECT ON ids TO authenticated,service_role;
DO $$
DECLARE i record; u uuid;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.a,i.b,i.admin,i.outsider] LOOP
    INSERT INTO auth.users(id,email) VALUES(u,u::text||'@test.invalid');
    INSERT INTO public.profiles(id,username,role) VALUES(u,left(u::text,10),'player');
    PERFORM public.process_ledger_entry(u,100000,'deposit','credit');
  END LOOP;
  UPDATE public.profiles SET role='admin' WHERE id=i.admin;
  INSERT INTO public.tables(id,name,game_type,table_category,max_players) VALUES(i.t,'Local','primera','custom',3);
  INSERT INTO public.games(id,table_id,status) VALUES(i.g,i.t,'in_progress');
  PERFORM public.process_ledger_entry(i.a,10000,'bet','debit',i.g);
  PERFORM public.process_ledger_entry(i.b,20000,'bet','debit',i.g);
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE i record; s jsonb; h text:=repeat('a',64); claim jsonb; opened jsonb; again jsonb; response jsonb;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  s:=jsonb_build_object('recoveryProtocol',2,'version',1,'currentGameId',i.g,'rosterUserIds',ARRAY[i.a,i.b],
    'gameState',jsonb_build_object('phase','DESCARTE','pot',30000,'piquePot',0),
    'runtime',jsonb_build_object('piqueContributions','[]'::jsonb),
    'players',jsonb_build_array(
      jsonb_build_object('sessionId','a','serverState',jsonb_build_object('supabaseUserId',i.a,'totalMainBet',10000),
        'publicState',jsonb_build_object('chips',90000)),
      jsonb_build_object('sessionId','b','serverState',jsonb_build_object('supabaseUserId',i.b,'totalMainBet',20000),
        'publicState',jsonb_build_object('chips',80000))));
  PERFORM public.save_game_recovery_checkpoint(i.g,'origen',1,h,s,ARRAY[i.a,i.b]);
  opened:=public.open_game_recovery_incident(i.g,'origen',now(),'process_restart');
  again:=public.open_game_recovery_incident(i.g,'origen',now()+interval '1 day','process_restart');
  IF opened->>'recovery_deadline_at' IS NULL OR opened->>'recovery_deadline_at' IS DISTINCT FROM again->>'recovery_deadline_at'
    THEN RAISE EXCEPTION 'El plazo no es estable'; END IF;
  IF public.check_game_recovery(i.g,1,h) IS DISTINCT FROM 'verified' OR public.check_game_recovery(i.g,2,h) IS DISTINCT FROM 'stale'
      OR public.check_game_recovery(i.g,1,repeat('b',64)) IS DISTINCT FROM 'stale'
      OR public.expire_verified_game(i.g,1,h) IS DISTINCT FROM 'recovery_pending' THEN RAISE EXCEPTION 'Versión o plazo inválido'; END IF;
  claim:=public.claim_game_recovery_incident(i.g,i.owner_id);
  IF claim->>'claimed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Reserva fallida'; END IF;
  PERFORM public.save_game_recovery_room_mapping(i.g,'origen','destino',i.owner_id,(claim->>'fence')::bigint);
  response:=public.write_recovered_game(i.g,'destino',i.owner_id,1,'finish','{}');
  IF response->>'error' IS DISTINCT FROM 'recovery_fenced' THEN RAISE EXCEPTION 'Cierre sin roster'; END IF;
END $$;
RESET ROLE;
-- Las capturas previas al protocolo 2 no tienen sello de autoridad.
-- La ausencia de ese sello nunca autoriza a cerrar una mano pendiente.
SAVEPOINT sin_autoridad;
DELETE FROM public.game_recovery_authority WHERE game_id=(SELECT g FROM ids);
DO $$
BEGIN
  BEGIN
    UPDATE public.games SET status='finished' WHERE id=(SELECT g FROM ids);
    RAISE EXCEPTION 'Cierre sin autoridad de recuperación';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM <> 'Cierre sin permiso de recuperación' THEN RAISE; END IF;
  END;
END $$;
ROLLBACK TO sin_autoridad;
SET LOCAL ROLE authenticated;
DO $$
DECLARE i record; u uuid;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.admin,i.outsider,i.a] LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','aal','aal2')::text,true);
    IF EXISTS(SELECT FROM public.resolve_player_recovery_room('origen') WHERE recovered_room_id='destino')
       IS DISTINCT FROM (u=i.a) THEN RAISE EXCEPTION 'Visibilidad incorrecta de sala'; END IF;
    BEGIN
      PERFORM FROM public.game_recovery_authority;
      RAISE EXCEPTION 'Lectura directa autorizada';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    BEGIN
      IF EXISTS(SELECT FROM public.game_recovery_checkpoints) THEN RAISE EXCEPTION 'Captura privada visible'; END IF;
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
END $$;
RESET ROLE;

-- Una avería al registrar el segundo recibo debe revertir también el primero.
UPDATE public.game_recovery_incidents SET detected_at=now()-interval '121 seconds',
  recovery_deadline_at=now()-interval '1 second' WHERE game_id=(SELECT g FROM ids);
CREATE FUNCTION pg_temp.reject_second_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM public.game_recovery_refunds WHERE incident_id=NEW.incident_id) THEN
    RAISE EXCEPTION 'Fallo sintético de recibo' USING ERRCODE='P0080';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reject_second_refund BEFORE INSERT ON public.game_recovery_refunds
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_second_refund();
DO $$
DECLARE i record;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  BEGIN
    PERFORM public.expire_verified_game(i.g,1,repeat('a',64));
    RAISE EXCEPTION 'Se esperaba el fallo del segundo recibo';
  EXCEPTION WHEN SQLSTATE 'P0080' THEN NULL; END;
  IF EXISTS (SELECT FROM public.ledger WHERE game_id=i.g AND type='refund')
    OR EXISTS (SELECT FROM public.game_recovery_refunds)
    OR (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (i.a,i.b))<>170000
    OR (SELECT status FROM public.game_recovery_incidents WHERE game_id=i.g)<>'recovery_pending'
    THEN RAISE EXCEPTION 'Reembolso parcialmente aplicado'; END IF;
END $$;
DROP TRIGGER reject_second_refund ON public.game_recovery_refunds;
DO $$
DECLARE i record; first_result text; repeated_result text;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  first_result:=public.expire_verified_game(i.g,1,repeat('a',64));
  repeated_result:=public.expire_verified_game(i.g,1,repeat('a',64));
  IF first_result IS DISTINCT FROM 'cancelled_crash' OR repeated_result IS DISTINCT FROM 'cancelled_crash'
    OR (SELECT count(*) FROM public.ledger WHERE game_id=i.g AND type='refund')<>2
    OR (SELECT sum(balance_cents) FROM public.wallets WHERE user_id IN (i.a,i.b))<>200000
    THEN RAISE EXCEPTION 'Reintento no idempotente'; END IF;
END $$;
ROLLBACK;
