-- Solo estable. La migración 20260915000000 perdió el tipo que usa claim_bonus.
-- Conservar intactos los bloqueos, las comprobaciones de referencia y los permisos.
BEGIN;
DO $migration$
DECLARE
  target regprocedure := 'public.process_ledger_entry(uuid,integer,text,text,uuid,uuid,text,text,uuid,uuid,jsonb)'::regprocedure;
  original text := pg_get_functiondef(target);
  previous text := $old$IF p_type NOT IN ('deposit', 'withdrawal', 'bet', 'win', 'rake', 'refund', 'adjustment', 'transfer') THEN$old$;
  corrected text := $new$IF p_type NOT IN ('deposit', 'withdrawal', 'bet', 'win', 'rake', 'refund', 'adjustment', 'transfer')
     AND NOT (p_type = 'bonus' AND p_direction IS NOT DISTINCT FROM 'credit'
       AND coalesce(p_reference_id, '') ~ '[^[:space:]]') THEN$new$;
BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL
     OR has_function_privilege('anon',target,'EXECUTE')
     OR has_function_privilege('authenticated',target,'EXECUTE') THEN
    RAISE EXCEPTION 'Destino o permisos incompatibles con el ledger de estable';
  END IF;
  IF array_length(string_to_array(original,previous),1) <> 2 THEN
    RAISE EXCEPTION 'Revisar la validación del tipo de asiento antes de migrar';
  END IF;
  EXECUTE replace(original,previous,corrected);
END $migration$;
COMMIT;
