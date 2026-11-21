BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;
SELECT plan(36);

INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES
 ('00000000-0000-0000-0000-00000000b501', 'authenticated', 'authenticated', 'table-admin@example.test', now(), now(), now()),
 ('00000000-0000-0000-0000-00000000b502', 'authenticated', 'authenticated', 'table-player@example.test', now(), now(), now())
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.profiles (id, username, role) VALUES
 ('00000000-0000-0000-0000-00000000b501', 'table_test_admin', 'admin'),
 ('00000000-0000-0000-0000-00000000b502', 'table_test_player', 'player')
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

SELECT ok(has_function_privilege('authenticated', 'public.admin_create_table(text,integer,text,text,bigint,bigint,bigint[],integer)', 'execute'), 'authenticated puede invocar RPC');
SELECT ok(NOT has_function_privilege('anon', 'public.admin_create_table(text,integer,text,text,bigint,bigint,bigint[],integer)', 'execute'), 'anon no puede invocar RPC');
SELECT ok(NOT has_function_privilege('service_role', 'public.admin_create_table(text,integer,text,text,bigint,bigint,bigint[],integer)', 'execute'), 'service_role no puede invocar RPC');
SELECT ok(NOT has_table_privilege('authenticated', 'public.tables', 'insert'), 'inserción directa permanece revocada');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000b501', true);
SELECT set_config('request.jwt.claims', '{"aal":"aal1"}', true);
SELECT throws_ok($$SELECT public.admin_create_table('Mesa sin MFA', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$,
  '42501', 'Se requiere autenticación multifactor', 'Admin sin segundo factor no crea una mesa por RPC directa');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.tables WHERE name='Mesa sin MFA'), 0, 'AAL1 no creó mesa');
SELECT is((SELECT count(*)::int FROM public.admin_audit_log WHERE action='table_created' AND details->>'name'='Mesa sin MFA'), 0, 'AAL1 no registró auditoría de éxito');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"aal":"aal2"}', true);
SELECT lives_ok($$SELECT public.admin_create_table('  Mesa prueba común  ', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, 'admin crea mesa común');
SELECT lives_ok($$SELECT public.admin_create_table('Mesa prueba VIP', 5, 'primera_28', 'custom', 20000000, 2000000, '{100000}')$$, 'admin crea mesa personalizada');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.tables WHERE name = 'Mesa prueba común' AND created_by = '00000000-0000-0000-0000-00000000b501' AND min_entry_cents = 5000000 AND min_pique_cents = 500000 AND disabled_chips = '{}'), 1, 'configuración común y autor correctos');
SELECT is((SELECT count(*)::int FROM public.tables WHERE name = 'Mesa prueba VIP' AND table_category = 'custom' AND min_entry_cents = 20000000 AND disabled_chips = '{100000}'), 1, 'configuración personalizada correcta');
SELECT is((SELECT count(*)::int FROM public.admin_audit_log a JOIN public.tables t ON a.target_id = t.id::text WHERE t.name IN ('Mesa prueba común', 'Mesa prueba VIP') AND a.admin_id = '00000000-0000-0000-0000-00000000b501' AND a.action = 'table_created' AND a.target_type = 'table' AND a.context = 'tables' AND a.actor_kind = 'admin'), 2, 'RPC directa registra una auditoría por mesa con UUID y actor real');
SELECT is((SELECT count(*)::int FROM public.admin_audit_log a JOIN public.tables t ON a.target_id = t.id::text WHERE t.name = 'Mesa prueba VIP' AND a.details @> '{"name":"Mesa prueba VIP","max_players":5,"table_category":"custom","min_entry_cents":20000000,"min_pique_cents":2000000,"disabled_chips":[100000],"game_type":"primera_28"}'::jsonb), 1, 'auditoría conserva configuración creada');
SELECT set_config('test.table_lobby_slot', (SELECT slot::text FROM generate_series(1, 100000) AS slot WHERE NOT EXISTS (SELECT 1 FROM public.tables WHERE table_category = 'common' AND is_active = true AND lobby_slot = slot) LIMIT 1), true);
SET LOCAL ROLE authenticated;
SELECT lives_ok(format($sql$SELECT public.admin_create_table('Mesa slot ocupada', 7, 'primera_28', 'common', 5000000, 500000, '{}', %s)$sql$, current_setting('test.table_lobby_slot')), 'admin crea mesa con slot libre');
SELECT throws_ok(format($sql$SELECT public.admin_create_table('Mesa slot duplicada', 7, 'primera_28', 'common', 5000000, 500000, '{}', %s)$sql$, current_setting('test.table_lobby_slot')), 'P7501', 'Posición del lobby ocupada', 'rechaza slot común duplicado con código estable');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.tables WHERE name = 'Mesa slot duplicada'), 0, 'conflicto de slot no crea mesa');
SELECT is((SELECT count(*)::int FROM public.admin_audit_log WHERE action = 'table_created' AND details->>'name' = 'Mesa slot duplicada'), 0, 'conflicto de slot no crea auditoría');
CREATE FUNCTION pg_temp.reject_other_unique() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.name = 'Mesa conflicto ajeno' THEN
    RAISE EXCEPTION 'otra restricción' USING ERRCODE = '23505', CONSTRAINT = 'other_unique_constraint';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reject_other_unique BEFORE INSERT ON public.tables FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_other_unique();
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.admin_create_table('Mesa conflicto ajeno', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, '23505', 'otra restricción', 'otras violaciones únicas no se traducen a conflicto de slot');
SELECT throws_ok($$SELECT public.admin_create_table(' ', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, '22023', NULL, 'rechaza nombre vacío');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 2, 'primera_28', 'common', 5000000, 500000, '{}')$$, '22023', NULL, 'rechaza capacidad inválida');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'common', 6000000, 500000, '{}')$$, '22023', NULL, 'impide alterar valores comunes');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 1000000, 1500000, '{}')$$, '22023', NULL, 'rechaza pique superior a entrada');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5000000, 500000, '{100000,200000,500000,1000000,2000000,5000000}')$$, '22023', NULL, 'exige ficha habilitada');
SELECT throws_ok($$SELECT public.admin_create_table(NULL, 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, '22023', NULL, 'rechaza nombre nulo');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, '', 'common', 5000000, 500000, '{}')$$, '22023', NULL, 'rechaza tipo de juego vacío');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'otro', 5000000, 500000, '{}')$$, '22023', NULL, 'rechaza categoría inválida');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5000000, 500000, '{}', 1)$$, '22023', NULL, 'rechaza slot en mesa personalizada');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5050000, 500000, '{}')$$, '22023', NULL, 'rechaza montos fuera del paso');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5000000, 500000, '{42}')$$, '22023', NULL, 'rechaza denominación desconocida');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5000000, 500000, '{100000,100000}')$$, '22023', NULL, 'rechaza fichas duplicadas');
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'custom', 5000000, 500000, '{NULL}')$$, '22023', NULL, 'rechaza ficha nula');
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000b502', true);
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, '42501', NULL, 'jugador no puede crear mesa');
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT throws_ok($$SELECT public.admin_create_table('Mesa', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, '42501', NULL, 'sesión sin usuario no puede crear mesa');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.admin_audit_log WHERE action = 'table_created' AND admin_id = '00000000-0000-0000-0000-00000000b501' AND details->>'name' IN ('Mesa prueba común', 'Mesa prueba VIP', 'Mesa')), 2, 'solicitudes rechazadas no generan auditoría de creación');

CREATE FUNCTION pg_temp.reject_table_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action = 'table_created' AND NEW.details->>'name' = 'Mesa auditoría fallida' THEN
    RAISE EXCEPTION 'auditoría fallida' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER reject_table_audit BEFORE INSERT ON public.admin_audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_table_audit();
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000b501', true);
SELECT throws_ok($$SELECT public.admin_create_table('Mesa auditoría fallida', 7, 'primera_28', 'common', 5000000, 500000, '{}')$$, 'P0001', 'auditoría fallida', 'fallo de auditoría aborta RPC');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM public.tables WHERE name = 'Mesa auditoría fallida'), 0, 'fallo de auditoría revierte creación de mesa');
SELECT * FROM finish();
ROLLBACK;
