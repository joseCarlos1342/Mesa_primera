-- Solo base desechable vacía; nunca remoto.
-- Contrato: toda solicitud NUEVA de recarga es >= $10.000 y múltiplo de $1.000
-- (centavos: >= 1.000.000 y múltiplo de 100.000). El historial y las
-- actualizaciones de solicitudes antiguas (aprobar/rechazar) no se bloquean.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
SET LOCAL statement_timeout='20s';
CREATE TABLE public.deposit_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  amount_cents integer NOT NULL, status text NOT NULL DEFAULT 'pending', proof_url text, created_at timestamptz DEFAULT now());
-- Fila histórica anterior a la regla.
INSERT INTO public.deposit_requests(id,user_id,amount_cents) VALUES ('00000000-0000-0000-0000-000000000001',gen_random_uuid(),500000);
\ir ../migrations/20261118020000_deposit_minimum.sql
DO $$
DECLARE v int; rejected boolean;
BEGIN
 FOREACH v IN ARRAY ARRAY[0, 100000, 999999, 900000, 1050000, -1000000] LOOP
   rejected := false;
   BEGIN
     INSERT INTO public.deposit_requests(user_id,amount_cents) VALUES (gen_random_uuid(), v);
   EXCEPTION WHEN check_violation THEN rejected := true; END;
   IF NOT rejected THEN RAISE EXCEPTION 'Recarga de % centavos aceptada', v; END IF;
 END LOOP;
 INSERT INTO public.deposit_requests(user_id,amount_cents) VALUES (gen_random_uuid(), 1000000), (gen_random_uuid(), 2500000);
 -- La solicitud histórica de $5.000 se puede seguir resolviendo.
 UPDATE public.deposit_requests SET status='approved' WHERE id='00000000-0000-0000-0000-000000000001';
 -- Pero no se puede convertir otra fila en una recarga menor por UPDATE.
 rejected := false;
 BEGIN
   UPDATE public.deposit_requests SET amount_cents=100000 WHERE amount_cents=1000000;
 EXCEPTION WHEN check_violation THEN rejected := true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'UPDATE a importe menor aceptado'; END IF;
END $$;
ROLLBACK;
