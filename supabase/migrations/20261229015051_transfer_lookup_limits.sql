-- Una ventana por titular para la mesa y la billetera. No se guardan los
-- teléfonos buscados, la dirección de red ni las cuentas de destino.
CREATE TABLE public.transfer_lookup_limits (
  player_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 10)
);
ALTER TABLE public.transfer_lookup_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transfer_lookup_limits FROM PUBLIC, anon, authenticated, service_role;

-- Conservar la resolución de teléfonos existentes y el formato del perfil.
ALTER FUNCTION public.lookup_user_by_phone(text) RENAME TO _lookup_transfer_recipient;
REVOKE ALL ON FUNCTION public._lookup_transfer_recipient(text) FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public._lookup_transfer_recipient(text) SECURITY INVOKER;

CREATE FUNCTION public.lookup_table_recipient(p_sender_id uuid, p_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  started timestamptz := statement_timestamp();
  expired_before timestamptz := started - interval '60 seconds';
  result jsonb;
BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_sender_id AND role='player') THEN
    RAISE EXCEPTION 'Se requiere un jugador' USING ERRCODE='42501';
  END IF;
  IF p_phone IS NULL OR length(p_phone)>20 OR btrim(p_phone) !~ '^[+]?[0-9]{6,15}$' THEN
    RETURN jsonb_build_object('found',false,'error','Número de teléfono inválido');
  END IF;

  -- ON CONFLICT serializa el consumo incluso en conexiones y motores distintos.
  -- Una denegación no modifica el contador ni alarga la ventana.
  INSERT INTO public.transfer_lookup_limits AS w(player_id,started_at,attempts)
    VALUES (p_sender_id,started,1)
    ON CONFLICT (player_id) DO UPDATE SET
      started_at=CASE WHEN w.started_at<=expired_before THEN started ELSE w.started_at END,
      attempts=CASE WHEN w.started_at<=expired_before THEN 1 ELSE w.attempts+1 END
    WHERE w.attempts<10 OR w.started_at<=expired_before;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found',false,'error','Demasiadas búsquedas. Espera un minuto.');
  END IF;

  result:=public._lookup_transfer_recipient(p_phone);
  IF result->>'user_id'=p_sender_id::text THEN
    RETURN jsonb_build_object('found',false,'error','No puedes transferirte a ti mismo');
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.lookup_table_recipient(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lookup_table_recipient(uuid,text) TO service_role;

CREATE FUNCTION public.lookup_user_by_phone(p_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- El motor anterior usa la firma de un parámetro sin sesión. Solo su rol
  -- de servicio conserva esa ruta durante la publicación y una reversión.
  IF current_setting('role',true)='service_role' AND auth.uid() IS NULL THEN
    RETURN public._lookup_transfer_recipient(p_phone);
  END IF;
  RETURN public.lookup_table_recipient(auth.uid(),p_phone);
END $$;
REVOKE ALL ON FUNCTION public.lookup_user_by_phone(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lookup_user_by_phone(text) TO authenticated,service_role;
