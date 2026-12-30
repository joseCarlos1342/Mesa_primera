-- Dos revisores sobre el mismo aviso. Solo para el clon local de rehearse.py.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_reviews_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Se requiere el clon aislado de revisiones';
  END IF;
  IF has_function_privilege('anon','public.admin_review_collusion(uuid,text)','execute')
    OR has_function_privilege('service_role','public.admin_review_collusion(uuid,text)','execute')
    OR has_table_privilege('authenticated','public.server_alerts','update') THEN
    RAISE EXCEPTION 'Permisos excesivos de revisión';
  END IF;
END $$;

SET statement_timeout='30s';
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
CREATE SCHEMA qa;
GRANT USAGE ON SCHEMA qa,auth TO authenticated;
CREATE FUNCTION qa.uid(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('86000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid
$$;
INSERT INTO auth.users(id) SELECT qa.uid(i) FROM generate_series(1,5) i;
INSERT INTO public.profiles(id,username,role)
SELECT qa.uid(i),'qa_revisor_'||i,(CASE WHEN i<=2 THEN 'admin' ELSE 'player' END)::public.user_role
FROM generate_series(1,5) i;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '1 day');
INSERT INTO public.tables(id,name,game_type) VALUES(qa.uid(6),'Revisiones locales','Mesa');
INSERT INTO public.games(id,table_id,status) VALUES(qa.uid(7),qa.uid(6),'in_progress');

INSERT INTO public.server_alerts(id,category,title,severity,metadata,created_at,game_id,room_id)
SELECT qa.uid(i),CASE WHEN i=19 THEN 'system' ELSE 'collusion' END,'Alerta de prueba',
  CASE WHEN i=10 THEN 'critical' ELSE 'warning' END,
  jsonb_build_object('player_1',qa.uid(3),'player_2',CASE WHEN i=15 THEN qa.uid(3) ELSE qa.uid(4) END,
    'device_overlap',i=10,'games_together',10,'frequent',true,'full_table_games',CASE WHEN i=10 THEN 0 ELSE 10 END,
    'dato_privado','no-devolver') ||
    CASE WHEN i=10 THEN jsonb_build_object('player_3',qa.uid(5),'one_way_wins',3,'transfers',1) ELSE '{}'::jsonb END,
  CASE WHEN i=18 THEN now()-interval '31 days' ELSE now() END,
  CASE WHEN i=16 THEN qa.uid(7) END,CASE WHEN i=17 THEN 'sala-sin-historial' END
FROM generate_series(10,19) i;
CREATE FUNCTION qa.session(i int,level text) RETURNS text LANGUAGE sql AS $$
  SELECT format('SET ROLE authenticated; SET request.jwt.claim.sub=%L; SET request.jwt.claims=%L',
    qa.uid(i),jsonb_build_object('sub',qa.uid(i),'aal',level))
$$;

SET ROLE authenticated;
DO $$ DECLARE who int;
BEGIN
  FOR who IN 1..3 LOOP
    EXECUTE qa.session(who,CASE WHEN who<3 THEN 'aal1' ELSE 'aal2' END);
    BEGIN
      PERFORM public.admin_review_collusion(qa.uid(10),'investigation');
      RAISE EXCEPTION 'Un actor sin permiso resolvió la alerta';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  EXECUTE qa.session(1,'aal2');
  BEGIN
    PERFORM public.admin_review_collusion(qa.uid(10),'sanction');
    RAISE EXCEPTION 'Se aceptó una acción ajena a la revisión';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  FOREACH who IN ARRAY ARRAY[15,16,17,19,20] LOOP
    BEGIN
      PERFORM public.admin_review_collusion(qa.uid(who),'investigation');
      RAISE EXCEPTION 'Se aceptó una cuenta duplicada, partida activa, sala sin historial o aviso inválido %',who;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
END $$;
RESET ROLE;

-- Un fallo al auditar debe revertir también el expediente y su evento de apertura.
CREATE FUNCTION qa.fail() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Auditoría indisponible' USING ERRCODE='P4001'; END $$;
CREATE TRIGGER qa_fail BEFORE INSERT ON public.admin_audit_log FOR EACH ROW
  WHEN (NEW.action='alert_resolved') EXECUTE FUNCTION qa.fail();
SET ROLE authenticated;
DO $$ BEGIN
  EXECUTE qa.session(1,'aal2');
  BEGIN
    PERFORM public.admin_review_collusion(qa.uid(10),'investigation');
    RAISE EXCEPTION 'Se cerró sin auditoría';
  EXCEPTION WHEN SQLSTATE 'P4001' THEN NULL;
  END;
END $$;
RESET ROLE;
DROP TRIGGER qa_fail ON public.admin_audit_log;
DO $$ BEGIN
  IF EXISTS(SELECT FROM public.server_alerts WHERE resolved)
    OR EXISTS(SELECT FROM public.admin_dispute_cases) OR EXISTS(SELECT FROM public.admin_dispute_case_events) THEN
    RAISE EXCEPTION 'Hubo efectos parciales';
  END IF;
END $$;

DO $$
DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
    current_setting('port'),current_database());
  sql text:=format('SELECT public.admin_review_collusion(%L,%L)',qa.uid(10),'investigation');
  first_pid int;
  second_pid int;
  deadline timestamptz;
  receipt jsonb;
  retry jsonb;
  ref uuid;
BEGIN
  PERFORM extensions.dblink_connect('first',conn);
  PERFORM extensions.dblink_connect('second',conn);
  PERFORM extensions.dblink_exec('first',qa.session(1,'aal2')||'; BEGIN');
  PERFORM extensions.dblink_exec('second',qa.session(2,'aal2'));
  SELECT pid INTO STRICT first_pid FROM extensions.dblink('first','SELECT pg_backend_pid()') AS t(pid int);
  SELECT pid INTO STRICT second_pid FROM extensions.dblink('second','SELECT pg_backend_pid()') AS t(pid int);
  SELECT result INTO STRICT receipt FROM extensions.dblink('first',sql) AS t(result jsonb);
  PERFORM extensions.dblink_send_query('second',sql);
  deadline:=clock_timestamp()+interval '5 seconds';
  WHILE NOT first_pid=ANY(pg_blocking_pids(second_pid)) LOOP
    IF extensions.dblink_is_busy('second')=0 OR clock_timestamp()>=deadline THEN
      RAISE EXCEPTION 'No hubo espera real por la misma alerta';
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  PERFORM extensions.dblink_exec('first','COMMIT');
  SELECT result INTO STRICT retry FROM extensions.dblink_get_result('second') AS t(result jsonb);
  PERFORM extensions.dblink_disconnect('first');
  PERFORM extensions.dblink_disconnect('second');
  ref:=(receipt->>'case_id')::uuid;
  IF receipt IS DISTINCT FROM retry OR ref IS NULL OR receipt->>'outcome' IS DISTINCT FROM 'investigation'
    OR (SELECT count(*) FROM public.admin_dispute_cases)<>1
    OR NOT EXISTS(SELECT FROM public.admin_dispute_cases WHERE id=ref AND opened_by=qa.uid(1) AND source='server_alert'
      AND status='open' AND priority='critical' AND investigation_type='collusion'
      AND cardinality(subject_user_ids)=3 AND subject_user_ids @> ARRAY[qa.uid(3),qa.uid(4),qa.uid(5)]
      AND evidence_snapshot->0->>'entity_id'=qa.uid(10)::text AND evidence_snapshot->0->>'entity'='alert'
      AND evidence_snapshot::text NOT LIKE '%no-devolver%')
    OR (SELECT count(*) FROM public.admin_dispute_case_events WHERE case_id=ref AND event_type='opened')<>1
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='alert_resolved' AND target_id=qa.uid(10)::text)<>1
    OR NOT EXISTS(SELECT FROM public.admin_audit_log WHERE action='alert_resolved' AND target_id=qa.uid(10)::text
       AND admin_id=qa.uid(1) AND details->>'case_id'=ref::text AND details->>'outcome'='investigation')
    OR NOT EXISTS(SELECT FROM public.server_alerts WHERE id=qa.uid(10) AND resolved_by=qa.uid(1)
      AND resolved AND review_case_id=ref AND resolved_at=(receipt->>'resolved_at')::timestamptz) THEN
    RAISE EXCEPTION 'Expediente, identidad o recibo incorrecto';
  END IF;
END $$;

SET ROLE authenticated;
DO $$ DECLARE page jsonb; summary jsonb; row jsonb; receipt jsonb;
BEGIN
  EXECUTE qa.session(2,'aal2');
  BEGIN
    PERFORM public.admin_review_collusion(qa.uid(10),'no_evidence');
    RAISE EXCEPTION 'El segundo operador sustituyó la decisión';
  EXCEPTION WHEN SQLSTATE 'P0409' THEN NULL;
  END;
  receipt:=public.admin_review_collusion(qa.uid(11),'no_evidence');
  IF receipt IS DISTINCT FROM public.admin_review_collusion(qa.uid(11),'no_evidence') THEN
    RAISE EXCEPTION 'El reintento cambió el cierre';
  END IF;
  PERFORM public.admin_review_collusion(qa.uid(12),'insufficient');
  PERFORM public.admin_resolve_server_alert(qa.uid(13));
  PERFORM public.admin_review_collusion(qa.uid(18),'no_evidence');
  page:=public.admin_alert_feed(p_category=>'collusion');
  summary:=page->'review_summary';
  IF summary->'all' IS DISTINCT FROM '{"pending":4,"unclassified":1,"investigation":1,"no_evidence":1,"insufficient":1}'::jsonb
    OR (summary->'full_table'->>'pending')::int IS DISTINCT FROM 4
    OR (summary->'full_table'->>'investigation')::int IS DISTINCT FROM 0
    OR (summary->'device'->>'investigation')::int IS DISTINCT FROM 1
    OR (summary->'frequent'->>'no_evidence')::int IS DISTINCT FROM 1
    OR (summary->'one_way'->>'investigation')::int IS DISTINCT FROM 1
    OR (summary->'direct'->>'investigation')::int IS DISTINCT FROM 1
    OR (summary->'indirect'->>'investigation')::int IS DISTINCT FROM 1
    OR jsonb_array_length(page->'items') IS DISTINCT FROM 4 OR page::text LIKE '%no-devolver%' THEN
    RAISE EXCEPTION 'El resumen mezcló señales, periodos o decisiones';
  END IF;
  page:=public.admin_alert_feed(p_query=>qa.uid(10)::text,p_resolved=>true);
  row:=page->'items'->0;
  IF row->>'review_outcome' IS DISTINCT FROM 'investigation' OR row->>'review_case_id' IS NULL
     OR page ? 'review_summary' OR page::text LIKE '%no-devolver%' THEN
    RAISE EXCEPTION 'Detalle incorrecto';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.admin_dispute_cases)<>1 OR EXISTS(SELECT FROM public.user_sanctions)
    OR EXISTS(SELECT FROM public.ledger) OR (SELECT count(*) FROM public.admin_audit_log WHERE action='alert_resolved')<>5 THEN
    RAISE EXCEPTION 'Efectos inesperados de la clasificación';
  END IF;
END $$;
