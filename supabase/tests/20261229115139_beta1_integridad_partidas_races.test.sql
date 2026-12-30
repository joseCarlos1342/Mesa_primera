-- Solo para el clon desechable que crea rehearse.py.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'beta_integrity' OR current_setting('listen_addresses') <> '' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado beta_integrity';
  END IF;
END $$;
CREATE SCHEMA qa;
CREATE TABLE qa.people(n int PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO qa.people(n) SELECT generate_series(1,21);
CREATE FUNCTION qa.uid(i int) RETURNS uuid LANGUAGE sql AS $$
 SELECT id FROM qa.people WHERE n=i
$$;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS phone_confirmed_at timestamptz;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS encrypted_password text;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TRIGGER signup AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '30 days');
INSERT INTO auth.users(id,phone,phone_confirmed_at,encrypted_password)
  SELECT id,'573001234'||lpad(n::text,2,'0'),now(),'prueba' FROM qa.people;
GRANT USAGE ON SCHEMA qa TO authenticated,service_role;
GRANT SELECT ON qa.people TO authenticated,service_role;
SET ROLE authenticated;
DO $$ DECLARE u uuid; BEGIN
  FOR u IN SELECT id FROM qa.people LOOP
    PERFORM set_config('request.jwt.claims',json_build_object('sub',u,'role','authenticated')::text,true);
    PERFORM public.sync_my_auth_profile(true);
  END LOOP;
END $$;
RESET ROLE;
UPDATE public.profiles p SET username='Jugador'||u.n FROM qa.people u WHERE u.id=p.id;
INSERT INTO public.tables(id,name,game_type) VALUES(qa.uid(1),'Pruebas de integridad','Mesa');

CREATE FUNCTION qa.hand(a int,b int,w int,stake int DEFAULT 10000,closed_at timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  g uuid := gen_random_uuid();
  p int;
BEGIN
  INSERT INTO public.games(id,table_id,status) VALUES(g,qa.uid(1),'in_progress');
  IF w IS NOT NULL THEN
    FOREACH p IN ARRAY ARRAY[a,b] LOOP
      IF public.process_ledger_entry(qa.uid(p),stake,'bet','debit',g,NULL,NULL,'bet-'||g||'-'||p)->>'success'
          IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta fallida'; END IF;
    END LOOP;
    IF public.award_pot(qa.uid(w),stake*2-stake/20,stake/20,g,NULL,jsonb_build_object('operation_id','qa-'||g))->>'success'
         IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Premio fallido'; END IF;
  ELSE
    INSERT INTO public.game_participants(game_id,user_id) VALUES(g,qa.uid(a)),(g,qa.uid(b));
  END IF;
  UPDATE public.games SET status='finished',finished_at=closed_at WHERE id=g;
END $$;
BEGIN;
DO $$ DECLARE i int; BEGIN
  -- Al cerrar, el disparador de Beta 1 puede asignar la hora real del cierre.
  -- Consultar en otra sentencia para que el corte incluya todas las manos.
  FOR i IN 1..10 LOOP PERFORM qa.hand(1,2,1+i%2); END LOOP;
  FOR i IN 1..3 LOOP PERFORM qa.hand(3,4,3,50000); END LOOP;
  PERFORM qa.hand(5,6,6);
  -- Exactamente 80 % de coincidencia. Ni una mano activa ni una antigua deben incrementarlo.
  FOR i IN 1..12 LOOP PERFORM qa.hand(7,8,NULL); END LOOP;
  FOR i IN 1..3 LOOP PERFORM qa.hand(7,9,NULL); PERFORM qa.hand(8,10,NULL); END LOOP;
  INSERT INTO public.games(id,table_id,status,finished_at) VALUES
    (qa.uid(7),qa.uid(1),'in_progress',now()),(qa.uid(8),qa.uid(1),'finished',now()-interval '8 days');
  INSERT INTO public.game_participants(game_id,user_id) SELECT qa.uid(a),qa.uid(b)
    FROM generate_series(7,8) a CROSS JOIN generate_series(7,8) b;
  -- Incluir una mano ya acreditada por el libro mayor en la otra fuente.
  INSERT INTO public.game_participants(game_id,user_id)
    SELECT game_id,user_id FROM public.ledger WHERE type='bet' AND user_id=qa.uid(1) LIMIT 1;
  -- Una partida fechada en el futuro tampoco pertenece al intervalo.
  PERFORM qa.hand(7,8,NULL,10000,now()+interval '1 hour');
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.detect_potential_collusion(10)) IS DISTINCT FROM 1 OR
     NOT EXISTS (SELECT FROM public.detect_potential_collusion(10)
       WHERE games_together=10 AND overlap_pct=100 AND player_1=least(qa.uid(1),qa.uid(2))) THEN
    RAISE EXCEPTION 'La detección no coincide con las manos cerradas por el motor';
  END IF;
END $$;
COMMIT;

INSERT INTO public.user_devices(user_id,device_id,is_trusted,trusted_until)
VALUES(qa.uid(5),qa.uid(5)::text,true,now()+interval '1 day'),
      (qa.uid(9),qa.uid(9)::text,true,now()-interval '1 day'),
      (qa.uid(8),qa.uid(8)::text,false,now()+interval '1 day');
DO $$ BEGIN
  IF has_function_privilege('authenticated','public.detect_potential_collusion(int)','execute')
    OR has_function_privilege('anon','public.detect_potential_collusion(int)','execute')
    OR has_function_privilege('service_role','public.integrity_pair_metrics()','execute')
    OR has_function_privilege('authenticated','public.scan_game_integrity()','execute')
    OR has_function_privilege('anon','public.scan_game_integrity()','execute')
    OR has_function_privilege('authenticated','public.note_previous_device(uuid,uuid)','execute')
    OR has_function_privilege('anon','public.note_previous_device(uuid,uuid)','execute')
    OR has_table_privilege('authenticated','public.integrity_device_pairs','SELECT')
    OR has_table_privilege('service_role','public.integrity_device_pairs','SELECT')
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.integrity_device_pairs'::regclass)
    THEN RAISE EXCEPTION 'Se expuso el análisis interno'; END IF;
  PERFORM public.note_previous_device(qa.uid(5),qa.uid(5));
  PERFORM public.note_previous_device(qa.uid(7),qa.uid(9));
  PERFORM public.note_previous_device(qa.uid(7),qa.uid(8));
  IF EXISTS (SELECT FROM public.integrity_device_pairs) THEN RAISE EXCEPTION 'Vínculo falso'; END IF;
  PERFORM set_config('request.jwt.claims',json_build_object('sub',qa.uid(5),'role','authenticated')::text,true);
  IF public.transfer_beta_wallet(gen_random_uuid(),qa.uid(6),100000)->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Transferencia de control rechazada';
  END IF;
END $$;

SET ROLE service_role;
SELECT public.note_previous_device(qa.uid(6),qa.uid(5));
SELECT public.note_previous_device(qa.uid(6),qa.uid(5));
RESET ROLE;
INSERT INTO auth.users(id,email) VALUES(gen_random_uuid(),'qa-admin@integrity.invalid');
UPDATE public.profiles SET role='admin' WHERE id NOT IN (SELECT id FROM qa.people);
CREATE TEMP TABLE balances AS SELECT user_id,balance_cents FROM public.wallets;
CREATE TEMP TABLE movements AS SELECT count(*) AS n FROM public.ledger;
-- Una auditoría fallida debe revertir el aviso. El próximo barrido puede reintentarlo.
CREATE FUNCTION qa.reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Fallo de auditoría inyectado' USING ERRCODE='P1234'; END $$;
CREATE TRIGGER qa_fail BEFORE INSERT ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION qa.reject_audit();
DO $$ BEGIN
  BEGIN PERFORM public.scan_game_integrity(); RAISE EXCEPTION 'Faltó auditoría';
  EXCEPTION WHEN SQLSTATE 'P1234' THEN NULL; END;
  IF EXISTS (SELECT FROM public.server_alerts WHERE category='collusion') THEN RAISE EXCEPTION 'Aviso sin registro'; END IF;
END $$;
DROP TRIGGER qa_fail ON public.admin_audit_log;
-- Forzar dos cron simultáneos con formatos de fecha distintos. El segundo
-- debe esperar a la confirmación del primero y no volver a auditar el lote.
SET statement_timeout='30s';
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
DO $$
DECLARE
  conn text := format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                      current_setting('port'),current_database());
  first_pid int;
  second_pid int;
  deadline timestamptz;
  result jsonb;
BEGIN
  PERFORM extensions.dblink_connect('first_scan',conn);
  PERFORM extensions.dblink_connect('second_scan',conn);
  PERFORM extensions.dblink_exec('first_scan','SET ROLE service_role; BEGIN');
  PERFORM extensions.dblink_exec('second_scan','SET ROLE service_role; SET DateStyle = German');
  SELECT pid,report INTO STRICT first_pid,result FROM extensions.dblink('first_scan',
    'SELECT pg_backend_pid(),public.scan_game_integrity()') AS t(pid int, report jsonb);
  IF result IS DISTINCT FROM '{"created":3,"critical":1}'::jsonb THEN
    RAISE EXCEPTION 'Volumen o gravedad incorrecta';
  END IF;
  SELECT pid INTO STRICT second_pid FROM extensions.dblink('second_scan',
    'SELECT pg_backend_pid()') AS t(pid int);
  PERFORM extensions.dblink_send_query('second_scan','SELECT public.scan_game_integrity()');
  deadline:=clock_timestamp()+interval '5 seconds';
  WHILE NOT first_pid=ANY(pg_blocking_pids(second_pid)) LOOP
    IF extensions.dblink_is_busy('second_scan')=0 OR clock_timestamp()>=deadline THEN
      RAISE EXCEPTION 'Los motores no compiten por la misma clave de alerta';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('first_scan','COMMIT');
  SELECT report INTO STRICT result FROM extensions.dblink_get_result('second_scan') AS t(report jsonb);
  PERFORM extensions.dblink_disconnect('first_scan');
  PERFORM extensions.dblink_disconnect('second_scan');
  IF result IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN RAISE EXCEPTION 'Duplicado'; END IF;
END $$;
SET ROLE service_role;
DO $$ BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'El barrido no es idempotente';
  END IF;
  IF public.monitor_notification_delivery()->>'critical' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Falta detección crítica';
  END IF;
  IF public.monitor_notification_delivery()->>'critical' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Se repitió la notificación';
  END IF;
  IF (SELECT count(*) FROM public.notifications WHERE type='server_alert')<>1
    OR EXISTS (SELECT FROM public.notifications n JOIN public.profiles p ON p.id=n.user_id
      WHERE n.type='server_alert' AND (p.role<>'admin' OR to_jsonb(n)::text LIKE '%player_1%')) THEN
    RAISE EXCEPTION 'El aviso crítico no llegó exactamente una vez al administrador';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.integrity_device_pairs) <> 1
    OR (SELECT count(*) FROM public.server_alerts WHERE category='collusion') <> 3
    OR (SELECT count(*) FROM public.admin_audit_log WHERE actor_kind='system' AND admin_id IS NULL
          AND action='SYSTEM_ANTI_COLLUSION_ALERT') <> 3
    OR NOT EXISTS (SELECT FROM public.server_alerts WHERE metadata @> '{"games_together":10,"frequent":true}')
    OR NOT EXISTS (SELECT FROM public.server_alerts WHERE metadata @> '{"one_way_wins":3}' AND severity='warning')
    OR NOT EXISTS (SELECT FROM public.server_alerts WHERE metadata @> '{"device_overlap":true,"transfers":1}' AND severity='critical')
    OR EXISTS (SELECT FROM public.server_alerts WHERE category='collusion'
       AND metadata ?| ARRAY['cards','fingerprint','device_id','room_id','game_id','ip_address'])
    OR EXISTS (SELECT FROM public.profiles WHERE is_banned)
    OR EXISTS (SELECT user_id,balance_cents FROM public.wallets EXCEPT SELECT * FROM balances)
    OR (SELECT count(*) FROM public.ledger) IS DISTINCT FROM (SELECT n FROM movements)
    THEN RAISE EXCEPTION 'Señal, auditoría, privacidad o saldo incorrecto'; END IF;
END $$;

-- La relación de 30 días vence aunque las cuentas hayan compartido partidas.
BEGIN;
INSERT INTO public.integrity_device_pairs(player_1,player_2,last_seen_at)
  VALUES(least(qa.uid(7),qa.uid(9)),greatest(qa.uid(7),qa.uid(9)),now()-interval '30 days');
DO $$ BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Un dispositivo caducado provocó un aviso';
  END IF;
  IF (SELECT count(*) FROM public.integrity_device_pairs)<>1 THEN
    RAISE EXCEPTION 'La caducidad no conservó únicamente la relación vigente';
  END IF;
END $$;
ROLLBACK;

-- El perfil administrativo conserva sus permisos del panel con segundo factor,
-- pero no puede consultar vínculos privados ni ejecutar el detector.
BEGIN;
SELECT set_config('request.jwt.claims',json_build_object(
  'sub',(SELECT id FROM public.profiles WHERE role='admin' LIMIT 1),'role','authenticated','aal','aal2'
)::text,true) IS NOT NULL;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM public.integrity_device_pairs;
    RAISE EXCEPTION 'El panel pudo leer el registro privado';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.scan_game_integrity();
    RAISE EXCEPTION 'El panel pudo ejecutar el análisis del servidor';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

-- Dos envíos después de las tres victorias. Ambos quedan en la misma
-- transacción para comprobar que se usa el orden de los asientos y no el UUID.
CREATE FUNCTION qa.send(a int,b int,cents int DEFAULT 100000) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  op uuid := gen_random_uuid();
  receipt jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('sub',qa.uid(a),'role','authenticated')::text,true);
  FOR attempt IN 1..2 LOOP
    receipt:=public.transfer_beta_wallet(op,qa.uid(b),cents);
    IF receipt->>'success' IS DISTINCT FROM 'true' OR (receipt->>'idempotent')::boolean IS DISTINCT FROM (attempt=2)
      THEN RAISE EXCEPTION 'Envío de control fallido'; END IF;
  END LOOP;
END $$;
BEGIN;
DO $$
DECLARE
  report jsonb;
  alert public.server_alerts;
  n bigint;
  balances_before jsonb;
BEGIN
  -- La campaña admite un envío por cuenta. El primer paso aislado no basta.
  PERFORM qa.send(3,10);
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Un envío aislado se interpretó como un retorno';
  END IF;
  PERFORM qa.send(10,4);
  SELECT count(*) INTO n FROM public.ledger;
  SELECT jsonb_object_agg(user_id,balance_cents) INTO balances_before FROM public.wallets;
  report:=public.scan_game_integrity();
  IF report IS DISTINCT FROM '{"created":1,"critical":1}'::jsonb THEN
    RAISE EXCEPTION 'Falta el aviso por dos transferencias consecutivas tras tres victorias. Resultado %',report;
  END IF;
  SELECT * INTO STRICT alert FROM public.server_alerts WHERE category='collusion' AND metadata ? 'player_3';
  IF alert.metadata->>'player_1' IS DISTINCT FROM least(qa.uid(3),qa.uid(4))::text
    OR alert.metadata->>'player_2' IS DISTINCT FROM greatest(qa.uid(3),qa.uid(4))::text
    OR alert.metadata->>'player_3' IS DISTINCT FROM qa.uid(10)::text
    OR alert.metadata->>'transfers' IS DISTINCT FROM '0'
    OR alert.metadata ?| ARRAY['operation_id','amount_cents','cards','room_id','game_id']
    OR alert.message NOT LIKE '%cuenta 3%'
    OR (SELECT count(*) FROM public.admin_audit_log WHERE details->>'alert_id'=alert.id::text
       AND details->>'player_3'=qa.uid(10)::text AND action='SYSTEM_ANTI_COLLUSION_ALERT')<>1
    OR public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb
    OR (SELECT count(*) FROM public.ledger)<>n
    OR (SELECT jsonb_object_agg(user_id,balance_cents) FROM public.wallets) IS DISTINCT FROM balances_before
    OR EXISTS (SELECT FROM public.profiles WHERE is_banned)
    THEN RAISE EXCEPTION 'Revisión con tres cuentas incorrecta o con efectos secundarios'; END IF;
END $$;
ROLLBACK;

-- Una victoria posterior al primer envío no borra la secuencia ya completada.
BEGIN;
SELECT qa.send(3,10);
SELECT qa.send(10,4);
SELECT qa.hand(3,4,3,100000);
DO $$ DECLARE result jsonb:=public.scan_game_integrity(); BEGIN
  IF result IS DISTINCT FROM '{"created":1,"critical":1}'::jsonb
    OR NOT EXISTS (SELECT FROM public.server_alerts WHERE metadata->>'player_3'=qa.uid(10)::text) THEN
    RAISE EXCEPTION 'Una victoria posterior ocultó el retorno de fichas %',result;
  END IF;
END $$;
ROLLBACK;

-- El premio posterior tampoco puede financiar retrospectivamente los envíos.
BEGIN;
SELECT qa.send(3,10,200000);
SELECT qa.send(10,4,200000);
SELECT qa.hand(3,4,3,100000);
DO $$ BEGIN
  PERFORM public.scan_game_integrity();
  IF EXISTS (SELECT FROM public.server_alerts WHERE metadata->>'player_3'=qa.uid(10)::text) THEN
    RAISE EXCEPTION 'El retorno usó ganancias posteriores al primer envío';
  END IF;
END $$;
ROLLBACK;

-- Una cuenta solo puede enviar una vez. Probar variantes en transacciones separadas.
BEGIN;
SELECT qa.send(10,4);
SELECT qa.send(3,10);
DO $$ BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'No se respetó el orden de las transferencias';
  END IF;
END $$;
ROLLBACK;
BEGIN;
SELECT qa.send(3,10);
SELECT qa.send(10,4,200000);
DO $$ BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Las transferencias de importes distintos se interpretaron como un retorno';
  END IF;
END $$;
ROLLBACK;

-- Los movimientos de una mano que figura como anulada no acreditan una racha.
BEGIN;
DO $$ DECLARE hands uuid[]; BEGIN
  FOR i IN 1..5 LOOP PERFORM qa.hand(9,10,9,50000); END LOOP;
  SELECT array_agg(game_id ORDER BY sequence) INTO hands FROM public.ledger WHERE user_id=qa.uid(9) AND type='win';
  INSERT INTO public.game_hand_cancellations(game_id,operation_id,reason,refunds)
    VALUES(hands[1],gen_random_uuid(),'control','[]');
  INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code,status)
    VALUES(hands[2],'control',now()+interval '2 minutes','control','cancelled_crash'),
          (hands[3],'control',now()+interval '2 minutes','control','recovery_pending');
  PERFORM qa.send(9,1);
  PERFORM qa.send(1,10);
END $$;
DO $$ BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Se contaron partidas canceladas';
  END IF;
END $$;
ROLLBACK;

-- La pareja 7/8 está exactamente en el 80 %. La caída sin copia de su mano
-- activa no debe convertir la apertura de una incidencia en una alerta de fraude.
BEGIN;
DO $$
DECLARE
  pending uuid := qa.uid(7);
BEGIN
  INSERT INTO public.game_recovery_incidents(game_id,room_id,detected_at,recovery_deadline_at,cause_code)
    VALUES(pending,'control',now()-interval '2 minutes',now()-interval '1 minute','missing_checkpoint');
  IF public.expire_game_recovery_incident(pending,'[]'::jsonb)->>'status' IS DISTINCT FROM 'manual_review' THEN
    RAISE EXCEPTION 'La incidencia de prueba no quedó en revisión manual';
  END IF;
  IF NOT EXISTS (SELECT FROM public.games WHERE id=pending AND status='finished') THEN
    RAISE EXCEPTION 'La caída sin copia no terminó la partida';
  END IF;
END $$;
DO $$ DECLARE pending uuid:=qa.uid(7); resumed uuid; BEGIN
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Una mano en revisión manual generó una alerta de colusión';
  END IF;
  -- Simular un cierre histórico. La RPC actual no admite cierres nuevos.
  UPDATE public.game_recovery_incidents SET status='closed',closed_at=now(),
    closed_by=(SELECT id FROM public.profiles WHERE role='admin' LIMIT 1),close_reason='Cierre de control'
    WHERE game_id=pending;
  IF EXISTS (SELECT FROM public.detect_potential_collusion()
    WHERE player_1=least(qa.uid(7),qa.uid(8)) AND player_2=greatest(qa.uid(7),qa.uid(8))) THEN
    RAISE EXCEPTION 'El cierre administrativo se interpretó como una partida jugada';
  END IF;
  -- Una mano sí reanudada y terminada debe cruzar el umbral una sola vez.
  PERFORM qa.hand(7,8,7);
  SELECT game_id INTO STRICT resumed FROM public.ledger WHERE user_id=qa.uid(7) AND type='win';
  INSERT INTO public.game_recovery_incidents(game_id,room_id,recovery_deadline_at,cause_code,status,resolution_reason)
    VALUES(resumed,'control',now()+interval '2 minutes','process_restart','resumed','verified_roster');
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.detect_potential_collusion()
    WHERE player_1=least(qa.uid(7),qa.uid(8)) AND player_2=greatest(qa.uid(7),qa.uid(8))
      AND games_together=13 AND total_games_p1=16 AND total_games_p2=16)
    OR public.scan_game_integrity() IS DISTINCT FROM '{"created":1,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'No se conservó la partida reanudada en el cálculo de frecuencia';
  END IF;
END $$;
ROLLBACK;

-- Controles de contexto. Un grupo habitual de siete produce 21 parejas
-- aunque todos tengan los mismos rivales. Una transferencia sola o una racha
-- con victorias en ambos sentidos no bastan para generar otro aviso.
BEGIN;
WITH hands AS (
  INSERT INTO public.games(table_id,status)
  SELECT qa.uid(1),'finished' FROM generate_series(1,10) RETURNING id
)
INSERT INTO public.game_participants(game_id,user_id)
SELECT h.id,p.id FROM hands h CROSS JOIN qa.people p WHERE p.n BETWEEN 11 AND 17;
DO $$ DECLARE i int; BEGIN
  PERFORM qa.hand(18,19,18);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',qa.uid(18),'role','authenticated')::text,true);
  IF public.transfer_beta_wallet(gen_random_uuid(),qa.uid(19),100000)->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Falló el envío entre los conocidos';
  END IF;
  FOR i IN 1..3 LOOP PERFORM qa.hand(20,21,20); END LOOP;
  PERFORM qa.hand(20,21,21);
END $$;
DO $$ DECLARE report jsonb; receipts bigint; BEGIN
  SELECT count(*) INTO receipts FROM public.ledger;
  report:=public.scan_game_integrity();
  IF report IS DISTINCT FROM '{"created":21,"critical":0}'::jsonb THEN
    RAISE EXCEPTION 'Las alertas de control no corresponden al grupo habitual %',report;
  END IF;
  IF (SELECT count(*) FROM public.server_alerts WHERE category='collusion' AND severity='warning'
      AND metadata @> '{"games_together":10,"full_table_games":10,"one_way_wins":0}'
      AND message LIKE '%Las 10 partidas tuvieron siete participantes cada una.%')<>21 THEN
    RAISE EXCEPTION 'El panel no distingue 21 coincidencias en mesas de siete';
  END IF;
  IF public.scan_game_integrity() IS DISTINCT FROM '{"created":0,"critical":0}'::jsonb
    OR (SELECT count(*) FROM public.ledger)<>receipts OR EXISTS (SELECT FROM public.profiles WHERE is_banned) THEN
    RAISE EXCEPTION 'Avisos repetidos o efectos inesperados al revisar las coincidencias';
  END IF;
END $$;
ROLLBACK;
