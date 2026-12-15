\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_voice_races' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Solo en el clon local de carreras de voz';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS dblink WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES('84000000-0000-4000-8000-000000000001');
INSERT INTO public.profiles(id,username) SELECT id,'voice_race' FROM auth.users;
SET ROLE authenticated;
SET request.jwt.claims='{"sub":"84000000-0000-4000-8000-000000000001"}';
SELECT public.create_support_issue('beta_bug','Primer texto');
RESET ROLE;
INSERT INTO storage.objects(bucket_id,name,metadata)
  SELECT 'beta-voice','84000000-0000-4000-8000-000000000001/85000000-0000-4000-8000-00000000000'
    ||CASE WHEN n=3 THEN 2 ELSE 1 END||'/86000000-0000-4000-8000-00000000000'||n||'.wav',
    '{"size":24044,"mimetype":"audio/wav"}'::jsonb
  FROM generate_series(1,3) n;

-- Una operación con dos subidas simultáneas. Luego una nota y un texto
-- compiten por el último espacio del mismo jugador.
DO $$ DECLARE
  conn text:=format('host=%s port=%s dbname=%s',current_setting('unix_socket_directories'),
                    current_setting('port'),current_database());
  c text; holder int; waiter int; deadline timestamptz;
  calls text[]; first_issue jsonb; second_issue jsonb;
BEGIN
  SELECT array_agg(format(
    'SELECT public.create_beta_voice_issue(%L,%L,%L,%L,%L,24044)',
    split_part(name,'/',1),split_part(name,'/',2),'[Voz beta · Mesa] Algo falló',name,repeat('a',64)
  ) ORDER BY name) INTO calls FROM storage.objects WHERE bucket_id='beta-voice';
  calls[4]:='SELECT public.create_support_issue(''beta_bug'',''Texto en paralelo'')';
  FOR n IN 1..2 LOOP
    FOREACH c IN ARRAY ARRAY['voice_1','voice_2'] LOOP
      PERFORM extensions.dblink_connect(c,conn);
      PERFORM extensions.dblink_exec(c,'SET statement_timeout = 6000');
      IF n=2 AND c='voice_2' THEN
        PERFORM extensions.dblink_exec(c,'SET ROLE authenticated');
        PERFORM extensions.dblink_exec(c,format('SET request.jwt.claims=%L',current_setting('request.jwt.claims')));
      ELSE
        PERFORM extensions.dblink_exec(c,'SET ROLE service_role');
      END IF;
    END LOOP;
    SELECT pid INTO holder FROM extensions.dblink('voice_1','SELECT pg_backend_pid()') t(pid int);
    SELECT pid INTO waiter FROM extensions.dblink('voice_2','SELECT pg_backend_pid()') t(pid int);
    PERFORM extensions.dblink_exec('voice_1','BEGIN');
    SELECT r INTO STRICT first_issue FROM extensions.dblink('voice_1',calls[n*2-1]) t(r jsonb);
    IF first_issue->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Primera operación rechazada'; END IF;
    PERFORM extensions.dblink_send_query('voice_2',calls[n*2]);
    deadline:=clock_timestamp()+interval '3 seconds';
    WHILE NOT holder=ANY(pg_blocking_pids(waiter)) LOOP
      IF extensions.dblink_is_busy('voice_2')=0 OR clock_timestamp()>deadline THEN
        RAISE EXCEPTION 'Sin contención real en la carrera %',n;
      END IF;
      PERFORM pg_sleep(.005);
    END LOOP;
    PERFORM extensions.dblink_exec('voice_1','COMMIT');
    SELECT r INTO STRICT second_issue FROM extensions.dblink_get_result('voice_2') t(r jsonb);
    PERFORM extensions.dblink_disconnect('voice_1');
    PERFORM extensions.dblink_disconnect('voice_2');
    IF n=1 AND first_issue IS DISTINCT FROM second_issue THEN RAISE EXCEPTION 'El reintento no recibió el mismo objeto'; END IF;
    IF n=2 AND second_issue->>'code' IS DISTINCT FROM 'beta_limit' THEN RAISE EXCEPTION 'El texto rebasó el cupo'; END IF;
    IF (SELECT count(*) FROM public.issue_tickets)<>n+1 OR (SELECT count(*) FROM public.issue_ticket_messages)<>n+1
      OR (SELECT count(*) FROM public.beta_voice_reports)<>n THEN RAISE EXCEPTION 'Referencias duplicadas'; END IF;
  END LOOP;
END $$;
