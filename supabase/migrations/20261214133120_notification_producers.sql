-- Mantener el acuse al jugador en INSERT y el estado histórico completed.
-- notify_financial_request_event ya cubre al admin y los cambios approved/rejected.
CREATE OR REPLACE TRIGGER on_deposit_request_change
  AFTER INSERT OR UPDATE ON public.deposit_requests FOR EACH ROW
  WHEN (NEW.status <> 'rejected')
  EXECUTE FUNCTION public.handle_deposit_request_notification();
CREATE OR REPLACE TRIGGER on_withdrawal_request_change
  AFTER INSERT OR UPDATE ON public.withdrawal_requests FOR EACH ROW
  WHEN (NEW.status <> 'rejected')
  EXECUTE FUNCTION public.handle_withdrawal_request_notification();

-- La aceptación incluye la referencia que necesita la RPC de clientes antiguos.
CREATE OR REPLACE FUNCTION public.handle_friend_acceptance_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'accepted' THEN
    INSERT INTO public.notifications(user_id,type,title,body,data)
    VALUES (NEW.user_id,'friend_accepted','Solicitud aceptada','Tu solicitud de amistad fue aceptada.',
      jsonb_build_object('friendshipId',NEW.id,'senderId',NEW.friend_id));
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.handle_friend_acceptance_notification() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_social_user(p_user_id uuid, p_type text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  relation_id uuid;
  notification_id uuid;
BEGIN
  IF actor IS NULL OR p_type IS NULL OR p_type NOT IN
    ('friend_request','friend_accepted','direct_message','game_invite') THEN
    RAISE EXCEPTION 'Invalid social notification' USING ERRCODE='42501';
  END IF;
  IF p_type IN ('friend_request','friend_accepted') THEN
    SELECT f.id INTO relation_id FROM public.friendships f WHERE
      (p_type='friend_request' AND f.user_id=actor AND f.friend_id=p_user_id AND f.status='pending')
      OR (p_type='friend_accepted' AND f.user_id=p_user_id AND f.friend_id=actor AND f.status='accepted');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Social notification is not authorized' USING ERRCODE='42501';
    END IF;
    -- Nunca recrear un aviso histórico, eliminado o ya leído.
    SELECT n.id INTO notification_id FROM public.notifications n
      WHERE n.user_id=p_user_id AND n.type=p_type AND n.data->>'friendshipId'=relation_id::text
      ORDER BY n.created_at DESC LIMIT 1;
    RETURN notification_id;
  END IF;

  IF p_type='game_invite' THEN
    PERFORM 1 FROM public.friendships WHERE status='accepted' AND
      ((user_id=actor AND friend_id=p_user_id) OR (friend_id=actor AND user_id=p_user_id));
  ELSE
    PERFORM 1 FROM public.direct_messages WHERE sender_id=actor AND receiver_id=p_user_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Social notification is not authorized' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.notifications(user_id,type,title,body,data)
  VALUES (p_user_id,p_type,
    CASE WHEN p_type='game_invite' THEN 'Invitación a jugar' ELSE 'Mensaje nuevo' END,
    CASE WHEN p_type='game_invite' THEN 'Un amigo te invitó a jugar.' ELSE 'Tienes un mensaje nuevo.' END,
    jsonb_build_object('senderId',actor))
  RETURNING id INTO notification_id;
  RETURN notification_id;
END $$;
REVOKE ALL ON FUNCTION public.notify_social_user(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_social_user(uuid,text) TO authenticated, service_role;
