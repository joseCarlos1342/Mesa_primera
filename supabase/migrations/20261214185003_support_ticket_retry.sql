-- Las fechas pueden empatar y la vista previa cambia con cada respuesta.
-- No inferir el mensaje inicial de conversaciones históricas sin referencia.
ALTER TABLE public.support_tickets ADD COLUMN first_message_id uuid;

CREATE OR REPLACE FUNCTION public.create_support_ticket(p_ticket_id uuid, p_message text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  caller uuid := auth.uid();
  body text := btrim(p_message, E' \t\n\r\f\013');
  msg uuid := gen_random_uuid();
BEGIN
  IF caller IS NULL OR public.is_admin() THEN
    RAISE EXCEPTION 'Solo jugadores' USING ERRCODE='42501';
  END IF;
  IF p_ticket_id IS NULL OR body IS NULL OR length(body) NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Ticket o mensaje inválido' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.support_tickets(id,user_id,last_message_preview,message_count,first_message_id)
    VALUES (p_ticket_id,caller,left(body,100),1,msg)
    ON CONFLICT (id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.support_messages(id,ticket_id,user_id,message,from_admin,is_resolved)
      VALUES (msg,p_ticket_id,caller,body,false,false) RETURNING id INTO STRICT msg;
  ELSE
    -- Sentencia separada: en READ COMMITTED ve el alta que ganó la carrera.
    SELECT m.id INTO msg
    FROM public.support_tickets t
    JOIN public.support_messages m ON m.id=t.first_message_id AND m.ticket_id=t.id
    WHERE t.id=p_ticket_id AND t.user_id=caller AND m.user_id=caller
      AND NOT m.from_admin AND m.message=body;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Ticket no disponible' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN jsonb_build_object('success',true,'ticket_id',p_ticket_id,'message_id',msg);
END $$;

REVOKE ALL ON FUNCTION public.create_support_ticket(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_support_ticket(uuid,text) TO authenticated;
