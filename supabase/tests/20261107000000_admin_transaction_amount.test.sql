BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;

SELECT plan(18);

INSERT INTO auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at)
VALUES
  ('00000000-0000-4000-8000-000000007101', 'authenticated', 'authenticated', 'amount-admin@example.test', now(), now(), now()),
  ('00000000-0000-4000-8000-000000007102', 'authenticated', 'authenticated', 'amount-player@example.test', now(), now(), now());

INSERT INTO public.profiles (id, username, role)
VALUES
  ('00000000-0000-4000-8000-000000007101', 'amount_admin', 'admin'),
  ('00000000-0000-4000-8000-000000007102', 'amount_player', 'player')
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;

-- Comprobar el tipo real sin reescribir columnas protegidas por triggers.
SELECT col_type_is('public', 'deposit_requests', 'amount_cents', 'bigint', 'Los depósitos conservan precisión bigint');
SELECT col_type_is('public', 'withdrawal_requests', 'amount_cents', 'bigint', 'Los retiros conservan precisión bigint');
INSERT INTO public.deposit_requests (id, user_id, amount_cents, status)
VALUES
  ('00000000-0000-4000-8000-000000007103', '00000000-0000-4000-8000-000000007102', 5000000, 'pending'),
  ('00000000-0000-4000-8000-000000007104', '00000000-0000-4000-8000-000000007102', 2147500000, 'pending'),
  ('00000000-0000-4000-8000-000000007105', '00000000-0000-4000-8000-000000007102', 1000000, 'pending');
INSERT INTO public.withdrawal_requests (id, user_id, amount_cents, status)
VALUES
  ('00000000-0000-4000-8000-000000007106', '00000000-0000-4000-8000-000000007102', 1000000, 'pending'),
  ('00000000-0000-4000-8000-000000007107', '00000000-0000-4000-8000-000000007102', 10000000, 'pending');

SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000007101', true);
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000007101","role":"authenticated","aal":"aal2"}', true);

SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007103', 'completed')->>'success', 'true', 'Aprueba un depósito bigint válido');
SELECT is((SELECT status FROM public.deposit_requests WHERE id = '00000000-0000-4000-8000-000000007103'), 'approved', 'La solicitud queda aprobada');
SELECT is((SELECT count(*) FROM public.ledger WHERE reference_id = '00000000-0000-4000-8000-000000007103'), 1::bigint, 'Registra un solo movimiento');
SELECT is((SELECT balance_cents FROM public.wallets WHERE user_id = '00000000-0000-4000-8000-000000007102')::bigint, 5000000::bigint, 'Actualiza el saldo');
SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007103', 'completed')->>'error', 'La solicitud ya fue procesada', 'Un reintento no duplica el pago');
SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007104', 'completed')->>'error', 'El monto excede el límite permitido', 'Rechaza montos fuera del rango del ledger');
SELECT is((SELECT status FROM public.deposit_requests WHERE id = '00000000-0000-4000-8000-000000007104'), 'pending', 'Un monto fuera de rango permanece pendiente');
SELECT is((SELECT count(*) FROM public.ledger WHERE reference_id = '00000000-0000-4000-8000-000000007104'), 0::bigint, 'No registra movimientos fuera de rango');
SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007106', 'completed')->>'success', 'true', 'Aprueba un retiro bigint válido');
SELECT is((SELECT balance_cents FROM public.wallets WHERE user_id = '00000000-0000-4000-8000-000000007102')::bigint, 4000000::bigint, 'El retiro descuenta el saldo');
SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007107', 'completed')->>'error', 'Saldo insuficiente', 'Rechaza un retiro sin fondos');
SELECT is((SELECT status FROM public.withdrawal_requests WHERE id = '00000000-0000-4000-8000-000000007107'), 'pending', 'El retiro sin fondos permanece pendiente');
SELECT is(public.process_admin_transaction('00000000-0000-4000-8000-000000007105', NULL)->>'error', 'Estado inválido', 'No acepta estado nulo');
SELECT is((SELECT status FROM public.deposit_requests WHERE id = '00000000-0000-4000-8000-000000007105'), 'pending', 'El estado nulo no rechaza la solicitud');
SELECT ok(NOT has_function_privilege('anon', 'public.process_admin_transaction(uuid,text)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.process_admin_transaction(uuid,text)', 'EXECUTE'), 'Solo authenticated puede invocar el wrapper');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000007101","role":"authenticated","aal":"aal1"}', true);
SELECT throws_ok($$SELECT public.process_admin_transaction('00000000-0000-4000-8000-000000007105', 'completed')$$, '42501', 'Se requiere administrador con MFA', 'Exige MFA para aprobar');

SELECT * FROM finish();
ROLLBACK;
