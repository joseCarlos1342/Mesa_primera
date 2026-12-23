BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;

SELECT plan(9);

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

-- La campaña solo admite fichas de demostración. Ni AAL2 permite operar saldos reales.
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.process_admin_transaction('00000000-0000-4000-8000-000000007103','completed')$$,
  '42501',NULL,'Se deniega el depósito');
SELECT throws_ok($$SELECT public.process_admin_transaction('00000000-0000-4000-8000-000000007104','completed')$$,
  '42501',NULL,'Se deniega también un importe superior al rango de INT');
SELECT throws_ok($$SELECT public.process_admin_transaction('00000000-0000-4000-8000-000000007106','completed')$$,
  '42501',NULL,'Se deniega el retiro');
SELECT throws_ok($$SELECT public.process_admin_transaction('00000000-0000-4000-8000-000000007103','completed')$$,
  '42501',NULL,'Reintentar tampoco mueve dinero');
RESET ROLE;
SELECT is((SELECT count(*) FROM public.deposit_requests WHERE status='pending'),3::bigint,'Los depósitos no cambiaron');
SELECT is((SELECT count(*) FROM public.withdrawal_requests WHERE status='pending'),2::bigint,'Los retiros no cambiaron');
SELECT is((SELECT count(*) FROM public.ledger),0::bigint,'Sin asientos');
SELECT * FROM finish();
ROLLBACK;
