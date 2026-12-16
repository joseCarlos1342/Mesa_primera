-- El servidor valida un TOTP nuevo antes de sustituir el lote del administrador autenticado.
BEGIN;
DO $$ BEGIN
  IF to_regclass('public.beta_campaign') IS NOT NULL THEN
    RAISE EXCEPTION 'El esquema no corresponde a esta edición del panel';
  END IF;
END $$;

-- La sesión con segundo factor autoriza el lote. Solo el servidor puede aplicarlo.
CREATE TABLE public.admin_recovery_proofs (
  admin_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL,
  fingerprint bytea NOT NULL,
  verified_at timestamptz NOT NULL,
  consumed_at timestamptz
);
ALTER TABLE public.admin_recovery_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_recovery_proofs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.admin_mfa_recovery_codes FROM service_role;

CREATE FUNCTION public.admin_approve_recovery_batch(p_batch uuid, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := auth.uid();
  verified timestamptz;
BEGIN
  IF actor IS NULL OR public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  SELECT max(to_timestamp((item->>'timestamp')::double precision)) INTO verified
    FROM jsonb_array_elements(auth.jwt()->'amr') AS item
    WHERE item->>'method' IN ('totp','mfa/totp') AND item->>'timestamp' ~ '^[0-9]{1,11}$';
  IF verified IS NULL OR verified < clock_timestamp()-interval '2 minutes'
     OR verified > clock_timestamp()+interval '5 seconds' THEN
    RAISE EXCEPTION 'Se requiere un TOTP reciente' USING ERRCODE='42501';
  END IF;
  IF p_batch IS NULL OR cardinality(p_hashes) IS DISTINCT FROM 8
     OR (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$')<>8 THEN
    RAISE EXCEPTION 'Lote no válido' USING ERRCODE='22023';
  END IF;
  -- Conservar la última verificación consumida impide reutilizar el mismo JWT.
  INSERT INTO public.admin_recovery_proofs AS prior(admin_id,batch_id,fingerprint,verified_at)
    VALUES(actor,p_batch,sha256(convert_to(to_jsonb(p_hashes)::text,'UTF8')),verified)
    ON CONFLICT (admin_id) DO UPDATE SET
      batch_id=excluded.batch_id, fingerprint=excluded.fingerprint,
      verified_at=excluded.verified_at, consumed_at=NULL
    WHERE prior.verified_at < excluded.verified_at;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Se requiere una nueva verificación' USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.admin_approve_recovery_batch(uuid,text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_approve_recovery_batch(uuid,text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_rotate_recovery_codes_verified(p_admin_id uuid, p_batch uuid, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.profiles WHERE id=p_admin_id AND role='admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrador no válido' USING ERRCODE='42501';
  END IF;
  IF p_batch IS NULL OR cardinality(p_hashes) IS DISTINCT FROM 8
    OR (SELECT count(DISTINCT h) FROM unnest(p_hashes) h WHERE h ~ '^[0-9a-f]{64}$')<>8 THEN
    RAISE EXCEPTION 'Lote no válido' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('recovery:'||p_admin_id::text));
  UPDATE public.admin_recovery_proofs SET consumed_at=clock_timestamp()
    WHERE admin_id=p_admin_id AND batch_id=p_batch AND consumed_at IS NULL
      AND verified_at >= clock_timestamp()-interval '2 minutes'
      AND fingerprint=sha256(convert_to(to_jsonb(p_hashes)::text,'UTF8'));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Falta la autorización del lote' USING ERRCODE='42501';
  END IF;
  DELETE FROM public.admin_mfa_recovery_codes WHERE admin_id=p_admin_id;
  INSERT INTO public.admin_mfa_recovery_codes(admin_id,batch_id,code_hash)
    SELECT p_admin_id,p_batch,h FROM unnest(p_hashes) h;
  INSERT INTO public.admin_audit_log(admin_id,actor_kind,action,context,target_type,target_id,details)
    VALUES(p_admin_id,'admin','admin_mfa_recovery_codes_rotated','security','admin_security',
      p_admin_id::text,jsonb_build_object('batch_id',p_batch,'count',8));
END $$;
REVOKE ALL ON FUNCTION public.admin_rotate_recovery_codes_verified(uuid,uuid,text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_rotate_recovery_codes_verified(uuid,uuid,text[]) TO service_role;
COMMIT;
