-- Clon aislado de rehearse.py. Las alertas de un barrido comparten timestamp.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'beta_alert_feed' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Se requiere beta_alert_feed sin puertos';
  END IF;
  IF to_regprocedure('public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Falta la consulta paginada de alertas de Beta 1';
  END IF;
  IF has_function_privilege('anon','public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid,uuid)','EXECUTE')
     OR has_function_privilege('service_role','public.admin_alert_feed(text,text,text,boolean,timestamptz,uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Permiso de consulta excesivo';
  END IF;
END $$;

GRANT USAGE ON SCHEMA auth TO authenticated;
INSERT INTO auth.users(id) VALUES ('31000000-0000-4000-8000-000000000001'),('31000000-0000-4000-8000-000000000002');
INSERT INTO public.profiles(id,username,role) VALUES
 ('31000000-0000-4000-8000-000000000001','qa_feed_admin','admin'),
 ('31000000-0000-4000-8000-000000000002','qa_feed_player','player')
 ON CONFLICT(id) DO UPDATE SET role=excluded.role;
INSERT INTO public.beta_campaign(target,enabled,starts_at,ends_at)
  VALUES ('local',true,now()-interval '1 hour',now()+interval '1 day');
INSERT INTO public.server_alerts(id,severity,category,title,created_at)
SELECT ('32000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'warning','system','Lote '||i,
       '2026-12-26 14:30:00.123456+00'
FROM generate_series(1,250) i;
INSERT INTO public.server_alerts(id,severity,category,title,message,metadata,created_at) VALUES
 ('33000000-0000-4000-8000-000000000001','critical','collusion','Revisar pareja','Coincidencia de 90%_literal',
  '{"player_1":"34000000-0000-4000-8000-000000000001","player_2":"34000000-0000-4000-8000-000000000002","player_3":"34000000-0000-4000-8000-000000000003","interno":"no-devolver"}',
  '2026-12-25 14:30+00');
INSERT INTO public.server_alerts(severity,category,title,resolved,created_at)
VALUES('info','refund','Reembolso revisado',true,'2026-12-24 14:30+00');

SET ROLE authenticated;
DO $$ DECLARE
  a uuid:='31000000-0000-4000-8000-000000000001';
  p uuid:='31000000-0000-4000-8000-000000000002';
  who uuid;
  result jsonb;
  page_end jsonb;
  seen int:=0;
  i int;
  term text;
BEGIN
  FOREACH who IN ARRAY ARRAY[a,p] LOOP
    PERFORM set_config('request.jwt.claim.sub',who::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',who,'aal',CASE WHEN who=a THEN 'aal1' ELSE 'aal2' END)::text,true);
    BEGIN
      PERFORM public.admin_alert_feed();
      RAISE EXCEPTION 'No denegó la consulta';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  FOR i IN 1..5 LOOP
    result:=public.admin_alert_feed(p_category=>'system',
      p_before_at=>(page_end->>'created_at')::timestamptz,p_before_id=>(page_end->>'id')::uuid);
    IF jsonb_array_length(result->'items') IS DISTINCT FROM 50
       OR (result->>'more')::boolean IS DISTINCT FROM (i<5)
       OR (result->'categories' ? 'collusion') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Paginación o categorías incompletas en página %',i;
    END IF;
    FOR term IN SELECT value->>'title' FROM jsonb_array_elements(result->'items') LOOP
      IF term IS DISTINCT FROM 'Lote '||(250-seen) THEN RAISE EXCEPTION 'Duplicado o hueco en %',seen; END IF;
      seen:=seen+1;
    END LOOP;
    page_end:=result->'items'->-1;
    IF i=1 THEN
      PERFORM public.admin_resolve_server_alert((page_end->>'id')::uuid);
    END IF;
  END LOOP;
  IF seen<>250 THEN RAISE EXCEPTION 'Faltan avisos del lote'; END IF;
  FOREACH term IN ARRAY ARRAY['33000000-0000-4000-8000-000000000001','34000000-0000-4000-8000-000000000001',
    '34000000-0000-4000-8000-000000000002','34000000-0000-4000-8000-000000000003','PAREJA','collusion','%_'] LOOP
    result:=public.admin_alert_feed(p_query=>term,p_severity=>'critical');
    IF jsonb_array_length(result->'items') IS DISTINCT FROM 1
       OR result#>>'{items,0,metadata,player_2}' IS DISTINCT FROM '34000000-0000-4000-8000-000000000002'
       OR result#>>'{items,0,metadata,player_3}' IS DISTINCT FROM '34000000-0000-4000-8000-000000000003'
       OR result::text LIKE '%no-devolver%' THEN RAISE EXCEPTION 'Fallo de búsqueda o proyección'; END IF;
  END LOOP;
  IF public.admin_alert_feed(p_category=>'refund')->'items' IS DISTINCT FROM '[]'::jsonb
     OR jsonb_array_length(public.admin_alert_feed(p_resolved=>true,p_category=>'refund')->'items') IS DISTINCT FROM 1
     OR public.admin_alert_feed(p_category=>'system',p_severity=>'critical')->'items' IS DISTINCT FROM '[]'::jsonb
     OR public.admin_alert_feed(p_query=>'no-devolver')->'items' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'Filtros incorrectos';
  END IF;
  BEGIN
    PERFORM public.admin_alert_feed(p_before_id=>a);
    RAISE EXCEPTION 'Cursor parcial aceptado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_alert_feed(p_query=>repeat('x',161));
    RAISE EXCEPTION 'Consulta sin límite';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;

-- El aviso antiguo no está entre los primeros 200. Debe poder abrirse desde
-- consultas e investigaciones aunque otro aviso repita su ID en el texto.
INSERT INTO public.tables(id,name,game_type,max_players,lobby_slot)
  VALUES ('35000000-0000-4000-8000-000000000001','Mesa de prueba','Mesa',7,1);
INSERT INTO public.games(id,table_id,status)
  SELECT ('36000000-0000-4000-8000-00000000000'||n)::uuid,'35000000-0000-4000-8000-000000000001','in_progress'
  FROM generate_series(1,2) n;
SELECT public.tracking_room('beta-prueba','35000000-0000-4000-8000-000000000001','36000000-0000-4000-8000-000000000001');
UPDATE public.games SET status='finished' WHERE id='36000000-0000-4000-8000-000000000001';
UPDATE public.server_alerts SET game_id='36000000-0000-4000-8000-000000000001',room_id='beta-prueba'
  WHERE id='33000000-0000-4000-8000-000000000001';
INSERT INTO public.server_alerts(category,severity,title,game_id)
  VALUES ('system','info','Enlace 33000000-0000-4000-8000-000000000001','36000000-0000-4000-8000-000000000002');
SET ROLE authenticated;
DO $$
DECLARE
  a uuid:='31000000-0000-4000-8000-000000000001';
  target uuid:='33000000-0000-4000-8000-000000000001';
  result jsonb;
  item jsonb;
  code text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',a::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',a,'aal','aal2')::text,true);
  result:=public.admin_alert_feed(p_focus_id=>target);
  item:=result#>'{items,0}';
  IF jsonb_array_length(result->'items') IS DISTINCT FROM 1 OR item->>'id' IS DISTINCT FROM target::text
    OR (item->>'display_reference' LIKE 'ALE-%') IS NOT TRUE
    OR (item->>'room_reference' LIKE 'SAL-%') IS NOT TRUE
    OR (item->>'game_reference' LIKE 'MAN-%') IS NOT TRUE THEN
    RAISE EXCEPTION 'Se perdió la alerta o su referencia exacta';
  END IF;
  FOREACH code IN ARRAY ARRAY[item->>'display_reference',item->>'room_reference',item->>'game_reference'] LOOP
    result:=public.admin_alert_feed(p_query=>lower(replace(code,'-','')));
    IF jsonb_array_length(result->'items') IS DISTINCT FROM 1
      OR result#>>'{items,0,id}' IS DISTINCT FROM target::text THEN
      RAISE EXCEPTION 'Referencia ausente en el historial';
    END IF;
  END LOOP;
  result:=public.admin_alert_feed(p_query=>'Enlace');
  IF jsonb_array_length(result->'items') IS DISTINCT FROM 1 OR result#>>'{items,0,game_reference}' IS NOT NULL THEN
    RAISE EXCEPTION 'Se reveló la referencia de una mano activa';
  END IF;
  PERFORM public.admin_review_collusion(target,'insufficient');
  IF public.admin_alert_feed(p_focus_id=>target,p_resolved=>true)#>>'{items,0,review_outcome}'
     IS DISTINCT FROM 'insufficient' THEN RAISE EXCEPTION 'Se perdió una revisión ya cerrada'; END IF;
END $$;
RESET ROLE;
