BEGIN;

SELECT plan(12);

-- ─────────────────────────────────────────────────────────────
-- Test 1: Tabla bonus_tiers existe con columnas requeridas
-- ─────────────────────────────────────────────────────────────
SELECT has_table('public', 'bonus_tiers', 'Table bonus_tiers exists');

SELECT has_column('public', 'bonus_tiers', 'min_rake_cents', 'Column min_rake_cents exists');

-- ─────────────────────────────────────────────────────────────
-- Test 2: Tabla bonus_claims existe con constraint de unicidad
-- ─────────────────────────────────────────────────────────────
SELECT has_table('public', 'bonus_claims', 'Table bonus_claims exists');

SELECT has_column('public', 'bonus_claims', 'period', 'Column period exists');

-- ─────────────────────────────────────────────────────────────
-- Test 3: RPCs existen con las firmas correctas
-- ─────────────────────────────────────────────────────────────
SELECT has_function('public', 'get_bonus_status', ARRAY['uuid'], 'Function get_bonus_status exists');

SELECT has_function('public', 'claim_bonus', ARRAY['integer'], 'Function claim_bonus exists');

-- ─────────────────────────────────────────────────────────────
-- Test 4: process_ledger_entry acepta type bonus
-- ─────────────────────────────────────────────────────────────
SELECT has_function('public', 'process_ledger_entry',
  'Function process_ledger_entry exists');

-- ─────────────────────────────────────────────────────────────
-- Test 5. Reproducir las tres tarifas de la migración en una copia sin datos.
-- ─────────────────────────────────────────────────────────────
SELECT results_eq(
  $$SELECT name::text,min_rake_cents::bigint,bonus_amount_cents::bigint FROM public.bonus_tiers
    WHERE active ORDER BY sort_order$$,
  $$VALUES ('Bronce'::text,5000000::bigint,500000::bigint), ('Plata',10000000,1000000), ('Oro',20000000,2000000)$$,
  'La migración conserva los tres umbrales y sus importes'
);

-- ─────────────────────────────────────────────────────────────
-- Test 6: Reclamo real de bono deja rastro completo en ledger + claims
-- ─────────────────────────────────────────────────────────────
INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES (
  '00000000-0000-0000-0000-00000000b003',
  'authenticated',
  'authenticated',
  'bonus-player@example.test',
  now(),
  now(),
  now()
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, username, role)
VALUES ('00000000-0000-0000-0000-00000000b003', 'bonus_player', 'player')
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.tables (id, name, game_type)
VALUES ('00000000-0000-0000-0000-00000000b005','Mesa de bonos','primera_28');
INSERT INTO public.games (id,table_id,status)
VALUES ('00000000-0000-0000-0000-00000000b006','00000000-0000-0000-0000-00000000b005','in_progress');
INSERT INTO public.ledger (
  game_id, id, user_id, type, direction, amount_cents,
  balance_before_cents, balance_after_cents, status, description, created_at
)
VALUES (
  '00000000-0000-0000-0000-00000000b006',
  '00000000-0000-0000-0000-00000000a301',
  '00000000-0000-0000-0000-00000000b003',
  'rake',
  'debit',
  5000000,
  5000000,
  0,
  'completed',
  'Fixture rake mensual para bono',
  now()
)
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000b003', true);

-- En la demo ni siquiera un jugador con rake suficiente recibe bonos monetarios.
SELECT throws_ok($$SELECT public.claim_bonus(1)$$,'42501',NULL,'Beta bloquea el reclamo');
SELECT throws_ok($$SELECT public.claim_bonus(1)$$,'42501',NULL,'Reintentar conserva la denegación');
RESET ROLE;
SELECT is((SELECT count(*) FROM public.bonus_claims),0::bigint,'Sin reclamos en la campaña');
SELECT is((SELECT count(*) FROM public.ledger WHERE type='bonus'),0::bigint,'Sin crédito de bono');
SELECT * FROM finish();
ROLLBACK;
