-- E-008. Solo el titular ve el importe confirmado de su propia devolución.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE ids AS SELECT gen_random_uuid() payer, gen_random_uuid() other,
  gen_random_uuid() staff, gen_random_uuid() outsider, gen_random_uuid() t, gen_random_uuid() g,
  gen_random_uuid() owner_id;
GRANT SELECT ON ids TO authenticated, service_role;

DO $$
DECLARE i record; u uuid; sig text := 'public.read_my_recovery_receipt(text)';
BEGIN
  IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('service_role',sig,'EXECUTE')
    OR NOT has_function_privilege('authenticated',sig,'EXECUTE')
    THEN RAISE EXCEPTION 'Permisos de recibo incorrectos'; END IF;
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.payer,i.other,i.staff,i.outsider] LOOP
    INSERT INTO auth.users(id,email) VALUES(u,u::text||'@test.invalid');
    INSERT INTO public.profiles(id,username,role) VALUES(u,left(u::text,10),'player') ON CONFLICT (id) DO NOTHING;
    PERFORM public.process_ledger_entry(u,100000,'deposit','credit');
  END LOOP;
  INSERT INTO public.tables(id,name,game_type,table_category,max_players) VALUES(i.t,'Recibo','primera','custom',3);
  INSERT INTO public.games(id,table_id,status) VALUES(i.g,i.t,'in_progress');
  PERFORM public.process_ledger_entry(i.payer,10000,'bet','debit',i.g);
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE i record; snap jsonb; claim jsonb;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  SELECT jsonb_build_object('recoveryProtocol',2,'version',1,'currentGameId',i.g,
      'rosterUserIds',ARRAY[i.payer,i.other,i.staff],
      'gameState',jsonb_build_object('phase','DESCARTE','pot',10000,'piquePot',0),
      'runtime',jsonb_build_object('piqueContributions','[]'::jsonb),
      'players',jsonb_agg(jsonb_build_object('sessionId',u,
        'serverState',jsonb_build_object('supabaseUserId',u,'totalMainBet',bet),
        'publicState',jsonb_build_object('chips',100000-bet))))
    INTO snap FROM (VALUES (i.payer,10000),(i.other,0),(i.staff,0)) AS seats(u,bet);
  PERFORM public.save_game_recovery_checkpoint(i.g,'inicio',1,repeat('e',64),snap,ARRAY[i.payer,i.other,i.staff]);
  PERFORM public.open_game_recovery_incident(i.g,'inicio',now(),'process_restart');
  claim:=public.claim_game_recovery_incident(i.g,i.owner_id);
  PERFORM public.save_game_recovery_room_mapping(i.g,'inicio','relevo',i.owner_id,(claim->>'fence')::bigint);
END $$;
RESET ROLE;

UPDATE public.game_recovery_incidents SET detected_at=now()-interval '121 seconds',
  recovery_deadline_at=now()-interval '1 second' WHERE game_id=(SELECT g FROM ids);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',(SELECT payer FROM ids),'role','authenticated')::text,true);
  IF EXISTS (SELECT FROM public.read_my_recovery_receipt('inicio'))
    THEN RAISE EXCEPTION 'El plazo vencido no acredita la cancelación'; END IF;
END $$;
RESET ROLE;

DO $$
BEGIN
  IF public.expire_verified_game((SELECT g FROM ids),1,repeat('e',64)) IS DISTINCT FROM 'cancelled_crash'
    THEN RAISE EXCEPTION 'Falló la devolución automática de la prueba'; END IF;
  -- Incluso un exjugador del reparto pierde acceso al cambiar al rol administrativo.
  UPDATE public.profiles SET role='admin' WHERE id=(SELECT staff FROM ids);
END $$;

-- El mínimo de una entrada nueva no impide volver a un asiento vigente.
INSERT INTO public.table_seats(user_id,room_id,last_seen_at)
  SELECT payer,'actual',now() FROM ids
  UNION ALL SELECT other,'actual',now()-interval '3 minutes' FROM ids
  UNION ALL SELECT staff,'actual',now() FROM ids;
DO $$ DECLARE sig text := 'public.has_my_recent_table_seat(text)';
BEGIN
  IF has_function_privilege('anon',sig,'EXECUTE') OR has_function_privilege('service_role',sig,'EXECUTE')
    OR NOT has_function_privilege('authenticated',sig,'EXECUTE')
    THEN RAISE EXCEPTION 'Permisos de consulta de reserva incorrectos'; END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$
DECLARE i record; u uuid; amount integer; room text;
BEGIN
  SELECT * INTO STRICT i FROM ids;
  FOREACH u IN ARRAY ARRAY[i.staff,i.outsider,i.payer,i.other] LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','aal','aal2')::text,true);
    IF public.has_my_recent_table_seat('actual') IS DISTINCT FROM (u=i.payer)
      OR public.has_my_recent_table_seat('otra') IS DISTINCT FROM false
      THEN RAISE EXCEPTION 'Reserva expirada, de otro titular o de otra sala'; END IF;
    FOREACH room IN ARRAY ARRAY['inicio','relevo'] LOOP
      IF u IN (i.staff,i.outsider) THEN
        IF EXISTS (SELECT FROM public.read_my_recovery_receipt(room))
          THEN RAISE EXCEPTION 'Recibo ajeno expuesto'; END IF;
      ELSE
        SELECT refund_cents INTO STRICT amount FROM public.read_my_recovery_receipt(room);
        IF amount IS DISTINCT FROM (CASE WHEN u=i.payer THEN 10000 END)
          THEN RAISE EXCEPTION 'Importe ajeno o faltante'; END IF;
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM public.read_my_recovery_receipt('otra'))
      THEN RAISE EXCEPTION 'Recibo de otra sala'; END IF;
  END LOOP;
END $$;
RESET ROLE;

-- Medición opcional del recibo anterior entre 25.000 cancelaciones de otras cuentas.
\if :{?benchmark_recovery}
DO $$ BEGIN
  IF current_database()<>'recovery_receipt_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'La medición requiere el clon desechable de recibos';
  END IF;
END $$;
CREATE TEMP TABLE receipt_load AS SELECT gen_random_uuid() g, n FROM generate_series(1,25000) n;
INSERT INTO public.games(id,table_id,status)
  SELECT e.g,i.t,'in_progress' FROM receipt_load e CROSS JOIN ids i;
INSERT INTO public.game_recovery_checkpoints(game_id,room_id,checkpoint_version,state_hash,private_state,roster_user_ids)
  SELECT e.g,'otra-'||e.n,1,repeat('b',64),'{}'::jsonb,ARRAY[i.other,i.outsider] FROM receipt_load e CROSS JOIN ids i;
INSERT INTO public.game_recovery_incidents(game_id,room_id,recovered_room_id,detected_at,
    recovery_deadline_at,cause_code,status,resolution_reason,resolved_at)
  SELECT g,'otra-'||n,'nueva-'||n,now()-interval '120 seconds',now()-interval '1 millisecond',
    'process_restart','cancelled_crash','recovery_deadline_expired',now() FROM receipt_load;
UPDATE public.games SET status='finished' WHERE id IN (SELECT g FROM receipt_load);
ANALYZE public.games;
ANALYZE public.game_recovery_incidents;
ANALYZE public.game_recovery_checkpoints;
SET LOCAL ROLE authenticated;
DO $$
DECLARE target text; started timestamptz; amount integer; samples numeric[]; ms numeric;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',(SELECT payer FROM ids),'role','authenticated')::text,true);
  FOREACH target IN ARRAY ARRAY['inicio','relevo','desconocida'] LOOP
    samples:='{}';
    FOR n IN 0..30 LOOP
      started:=clock_timestamp();
      SELECT refund_cents INTO amount FROM public.read_my_recovery_receipt(target);
      ms:=extract(epoch FROM clock_timestamp()-started)*1000;
      IF (target='desconocida' AND FOUND) OR (target<>'desconocida' AND amount IS DISTINCT FROM 10000) THEN
        RAISE EXCEPTION 'Respuesta incorrecta en la medición de recibos';
      END IF;
      IF n>0 THEN samples:=array_append(samples,ms); END IF;
    END LOOP;
    RAISE NOTICE 'E-008 recibo (%) en ms, p50 y p95 de 30 consultas %', target,
      (SELECT percentile_disc(ARRAY[0.50,0.95]) WITHIN GROUP (ORDER BY value) FROM unnest(samples) AS value);
  END LOOP;
END $$;
RESET ROLE;
\endif

-- El estado del incidente sigue siendo terminal. Un enlace a la apuesta en
-- lugar del abono nunca debe tomarse como prueba de un crédito.
UPDATE public.game_recovery_refunds SET ledger_id = (
  SELECT id FROM public.ledger WHERE game_id=(SELECT g FROM ids) AND type='bet'
) WHERE user_id=(SELECT payer FROM ids);
SET LOCAL ROLE authenticated;
DO $$
DECLARE amount integer;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',(SELECT payer FROM ids),'role','authenticated')::text,true);
  SELECT refund_cents INTO STRICT amount FROM public.read_my_recovery_receipt('relevo');
  IF amount IS NOT NULL THEN RAISE EXCEPTION 'Importe sin acreditar'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
