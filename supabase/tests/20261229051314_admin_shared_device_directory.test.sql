\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database()<>'shared_device_directory_test' OR current_setting('listen_addresses')<>'' THEN
    RAISE EXCEPTION 'Se requiere el clon local del directorio';
  END IF;
END $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE SCHEMA qa;
GRANT USAGE ON SCHEMA qa TO authenticated;
CREATE FUNCTION qa.uid(i int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('89000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid
$$;
INSERT INTO auth.users(id,email) SELECT qa.uid(i),i||'@directory.invalid' FROM generate_series(1,1206) i;
INSERT INTO public.profiles(id,role,username,full_name,phone,created_at)
SELECT qa.uid(i),(CASE WHEN i=1 OR i=1206 THEN 'admin' ELSE 'player' END)::public.user_role,
  'prueba_'||i,CASE i WHEN 2 THEN 'Ana Prueba' END,CASE i WHEN 2 THEN '3000000002' END,
  CASE WHEN i>1203 THEN NULL ELSE '2026-01-01 10:00:00.123456+00'::timestamptz END
FROM generate_series(1,1206) i;
-- Mismo titular con varias credenciales, dispositivo compartido entre cuentas,
-- dato antiguo, confianza revocada y perfiles administrativos.
INSERT INTO public.user_devices(user_id,device_id,is_trusted,trusted_until,fingerprint) VALUES
  (qa.uid(2),qa.uid(2)::text,true,now()+interval '2 days','{"hash":"reservado"}'),
  (qa.uid(2),qa.uid(3)::text,true,now()+interval '2 days','{"hash":"reservado"}'),
  (qa.uid(6),qa.uid(6)::text,false,now()+interval '2 days','{"hash":"reservado"}');
SELECT public.note_previous_device(qa.uid(2),qa.uid(3));
SELECT public.note_previous_device(qa.uid(5),qa.uid(6));
SELECT public.note_previous_device(qa.uid(1),qa.uid(2));
INSERT INTO public.integrity_device_pairs VALUES
  (qa.uid(4),qa.uid(5),statement_timestamp()-interval '30 days'),
  (qa.uid(5),qa.uid(1206),statement_timestamp());
DO $$ BEGIN
  IF has_table_privilege('authenticated','public.integrity_device_pairs','select')
    OR has_function_privilege('anon','public.admin_shared_device_users()','execute')
    OR has_function_privilege('anon','public.admin_shared_device_count()','execute')
    OR has_function_privilege('anon','public.admin_user_directory(text,boolean,timestamptz,uuid)','execute') THEN
    RAISE EXCEPTION 'Permisos excesivos en el directorio';
  END IF;
END $$;
SET ROLE authenticated;
DO $$
DECLARE i int;
BEGIN
  FOR i IN 1..3 LOOP
    PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated',
      'sub',qa.uid(CASE WHEN i=2 THEN 2 ELSE 1 END),'aal',CASE WHEN i=1 THEN 'aal1' ELSE 'aal2' END)::text,true);
    IF i<3 THEN
      BEGIN PERFORM public.admin_shared_device_users(); RAISE EXCEPTION 'Se filtraron cuentas';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      BEGIN PERFORM public.admin_shared_device_count(); RAISE EXCEPTION 'Se filtró el total';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      BEGIN PERFORM public.admin_user_directory(); RAISE EXCEPTION 'Se filtró el directorio';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    ELSIF public.admin_shared_device_count()<>0 OR public.admin_user_directory('',true)
       IS DISTINCT FROM '{"items":[],"more":false}'::jsonb THEN
      RAISE EXCEPTION 'Cuenta repetida, sin confianza, expirada o administrativa';
    END IF;
  END LOOP;
END $$;
RESET ROLE;
SELECT public.note_previous_device(qa.uid(3),qa.uid(2));
SELECT public.note_previous_device(qa.uid(3),qa.uid(3));
SELECT public.note_previous_device(qa.uid(1205),qa.uid(2));
DO $$ BEGIN
  IF public.process_ledger_entry(qa.uid(2),200000,'deposit','credit')->>'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Falta el saldo de prueba'; END IF;
END $$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',qa.uid(1),'aal','aal2')::text,false);
DO $$
DECLARE page jsonb; row2 jsonb; term text;
BEGIN
  page:=public.admin_user_directory('',true);
  row2:=page->'items'->1;
  IF public.admin_shared_device_count()<>3 OR jsonb_array_length(page->'items')<>3 OR (page->>'more')::boolean
    OR (row2->>'id')::uuid IS DISTINCT FROM qa.uid(2)
    OR NOT row2 @> '{"display_name":"Ana Prueba","sharesDevice":true,"balance_cents":200000}'
    OR (page->'items'->2->>'id')::uuid IS DISTINCT FROM qa.uid(1205)
    OR page::text ~* 'fingerprint|device_id|reservado|is_trusted|last_seen_at|credential|trusted_until' THEN
    RAISE EXCEPTION 'El filtro omitió cuentas, las duplicó o mostró identificadores privados';
  END IF;
  FOREACH term IN ARRAY ARRAY[' PrUeba_2 ','@Prueba_2','ANA PRUEBA','3000000002',qa.uid(2)::text] LOOP
    IF public.admin_user_directory(term,true) IS DISTINCT FROM jsonb_build_object('items',jsonb_build_array(row2),'more',false)
      THEN RAISE EXCEPTION 'Filtro y búsqueda inconsistentes'; END IF;
  END LOOP;
  IF public.admin_user_directory('%') IS DISTINCT FROM '{"items":[],"more":false}'::jsonb THEN
    RAISE EXCEPTION 'La búsqueda aceptó un comodín'; END IF;
  BEGIN PERFORM public.admin_user_directory(repeat('a',161)); RAISE EXCEPTION 'Búsqueda sin límite';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.admin_user_directory('',false,now()); RAISE EXCEPTION 'Cursor sin identificador';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $$;
RESET ROLE;

-- Más de una página REST y 25 páginas del directorio. Todas las fechas están
-- empatadas, salvo dos jugadores sin fecha y el segundo administrador.
INSERT INTO public.integrity_device_pairs(player_1,player_2)
  SELECT qa.uid(2),qa.uid(i) FROM generate_series(4,1204) i;
SET ROLE authenticated;
DO $$
DECLARE page jsonb; last_row jsonb; seen uuid[]:='{}'; ids uuid[]; pages int:=0;
BEGIN
  LOOP
    page:=public.admin_user_directory('',true,(last_row->>'created_at')::timestamptz,(last_row->>'id')::uuid);
    SELECT array_agg((x->>'id')::uuid) INTO ids FROM jsonb_array_elements(page->'items') x;
    pages:=pages+1;
    IF ids IS NULL OR cardinality(ids)>50 OR pages>25 OR seen && ids OR
       (page->>'more')::boolean AND cardinality(ids)<>50 THEN RAISE EXCEPTION 'Paginación inconsistente'; END IF;
    seen:=seen||ids;
    EXIT WHEN NOT (page->>'more')::boolean;
    last_row:=page->'items'->-1;
  END LOOP;
  IF public.admin_shared_device_count()<>1204 OR cardinality(seen)<>1204 OR pages<>25
    OR (SELECT count(DISTINCT u) FROM unnest(seen) u)<>1204 OR qa.uid(1)=ANY(seen) OR qa.uid(1206)=ANY(seen)
    OR public.admin_user_directory('',true,NULL,qa.uid(1205))->'items'->0->>'id' IS DISTINCT FROM qa.uid(1204)::text THEN
    RAISE EXCEPTION 'Los totales, los empates o las fechas nulas no coinciden'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.ledger)<>1 OR (SELECT balance_cents FROM public.wallets WHERE user_id=qa.uid(2))<>200000
    OR EXISTS(SELECT FROM public.profiles WHERE is_banned) THEN RAISE EXCEPTION 'La señal alteró cuentas'; END IF;
END $$;
