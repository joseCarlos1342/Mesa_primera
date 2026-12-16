-- Beta 1. Los identificadores de negocio y las claves del ledger siguen intactos.
BEGIN;
-- Evitar un corte silencioso a mitad de una campaña ya operativa.
DO $$ BEGIN
  IF EXISTS(SELECT FROM public.beta_campaign WHERE enabled) THEN
    RAISE EXCEPTION 'Aplicar las referencias antes de habilitar la campaña Beta 1';
  END IF;
END $$;

CREATE TABLE public.tracking_references (
  kind text NOT NULL,
  source_id text NOT NULL,
  display_reference text NOT NULL UNIQUE,
  owner_id uuid,
  recipient_id uuid,
  debit_id uuid UNIQUE,
  credit_id uuid UNIQUE,
  game_id uuid,
  table_id uuid,
  movement_count bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind,source_id)
);
CREATE INDEX tracking_incident_game ON public.tracking_references(game_id) WHERE kind='incident';
ALTER TABLE public.tracking_references ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracking_references FROM PUBLIC,anon,authenticated,service_role;

DO $$
DECLARE prefix text;
BEGIN
  FOREACH prefix IN ARRAY ARRAY['j','m','sal','man','bie','rec','trf','cas','inv','inc','ale','san','aud','dif'] LOOP
    EXECUTE format('CREATE SEQUENCE public.tracking_%s_seq AS bigint',prefix);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.tracking_%s_seq FROM PUBLIC,anon,authenticated,service_role',prefix);
  END LOOP;
END $$;

CREATE FUNCTION public.tracking_next(prefix text) RETURNS text
LANGUAGE sql VOLATILE SET search_path='' AS $$
  SELECT prefix||'-'||nextval(('public.tracking_'||lower(prefix)||'_seq')::regclass)
$$;
REVOKE ALL ON FUNCTION public.tracking_next(text) FROM PUBLIC,anon,authenticated,service_role;

-- La primera apertura fija el orden de las mesas del catálogo. Las pausas,
-- ampliaciones y el historial anterior no vuelven a consumir números.
CREATE FUNCTION public.tracking_start() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid;
BEGIN
  INSERT INTO public.tracking_references(kind,source_id,display_reference)
    VALUES('campaign',NEW.campaign,'BETA1') ON CONFLICT(kind,source_id) DO NOTHING;
  IF FOUND THEN
    FOR t IN SELECT id FROM public.tables WHERE is_active
      ORDER BY lobby_slot NULLS LAST,sort_order,created_at,id LOOP
      INSERT INTO public.tracking_references(kind,source_id,display_reference)
        VALUES ('table',t,public.tracking_next('M')) ON CONFLICT(kind,source_id) DO NOTHING;
    END LOOP;
    -- Una mano anterior aún abierta necesita su código para recuperar la sala.
    INSERT INTO public.tracking_references(kind,source_id,display_reference,game_id,table_id)
      SELECT 'game',g.id,public.tracking_next('MAN'),g.id,g.table_id
      FROM public.games g WHERE g.status='in_progress' ORDER BY g.id
      ON CONFLICT(kind,source_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_start() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER tracking_start AFTER INSERT OR UPDATE OF enabled ON public.beta_campaign
  FOR EACH ROW WHEN (NEW.enabled) EXECUTE FUNCTION public.tracking_start();

CREATE FUNCTION public.tracking_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=TG_ARGV[0]; prefix text:=TG_ARGV[1]; source text; owner uuid; game uuid; catalog uuid;
BEGIN
  IF NOT EXISTS(SELECT FROM public.tracking_references WHERE kind='campaign') THEN RETURN NULL; END IF;
  IF k='transfer' THEN
    INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id,recipient_id,debit_id,credit_id)
      VALUES(k,NEW.operation_id,public.tracking_next('TRF'),NEW.sender_id,NEW.recipient_id,NEW.debit_ledger_id,NEW.credit_ledger_id);
    RETURN NULL;
  END IF;
  source:=NEW.id::text;
  IF k='ledger' THEN
    owner:=NEW.user_id;
    IF NEW.type='demo_welcome' THEN
      INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id)
        VALUES('player',owner,public.tracking_next('J'),owner);
      prefix:='BIE';
    ELSE prefix:='REC'; END IF;
  ELSIF k IN ('ticket','issue','help') THEN owner:=NEW.user_id;
  ELSIF k='game' THEN game:=NEW.id; catalog:=NEW.table_id;
  ELSIF k='incident' THEN game:=NEW.game_id;
  END IF;
  IF EXISTS(SELECT FROM public.tracking_references WHERE kind=k AND source_id=source) THEN RETURN NULL; END IF;
  INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id,game_id,table_id)
    VALUES(k,source,public.tracking_next(prefix),owner,game,catalog)
    ON CONFLICT(kind,source_id) DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_record() FROM PUBLIC,anon,authenticated,service_role;

CREATE TRIGGER tracking_table AFTER INSERT OR UPDATE OF is_active ON public.tables
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION public.tracking_record('table','M');
CREATE TRIGGER tracking_game AFTER INSERT OR UPDATE OF status ON public.games
  FOR EACH ROW WHEN (NEW.status='in_progress') EXECUTE FUNCTION public.tracking_record('game','MAN');
CREATE TRIGGER tracking_credit AFTER INSERT ON public.ledger
  FOR EACH ROW WHEN (NEW.type IN ('demo_welcome','demo_recharge')) EXECUTE FUNCTION public.tracking_record('ledger');
CREATE TRIGGER tracking_transfer AFTER INSERT ON public.player_transfers
  FOR EACH ROW EXECUTE FUNCTION public.tracking_record('transfer');
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('support_tickets','ticket','CAS'),('issue_tickets','issue','CAS'),('table_help_requests','help','CAS'),
    ('admin_dispute_cases','dispute','INV'),('game_recovery_incidents','incident','INC'),
    ('server_alerts','alert','ALE'),('user_sanctions','sanction','SAN'),
    ('admin_audit_log','audit','AUD'),('broadcast_messages','broadcast','DIF')
  ) AS x(tab,kind,prefix) LOOP
    EXECUTE format('CREATE TRIGGER tracking_record AFTER INSERT ON public.%I FOR EACH ROW
      EXECUTE FUNCTION public.tracking_record(%L,%L)',r.tab,r.kind,r.prefix);
  END LOOP;
END $$;

-- Se reserva al confirmar, una vez terminados los bloqueos financieros.
-- El contador por mano evita recalcular posiciones al filtrar o cobrar una deuda tardía.
CREATE FUNCTION public.tracking_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE code text;
BEGIN
  UPDATE public.tracking_references SET movement_count=movement_count+1
    WHERE kind='game' AND source_id=NEW.game_id::text
    RETURNING display_reference||'/'||movement_count INTO code;
  IF FOUND THEN
    INSERT INTO public.tracking_references(kind,source_id,display_reference,game_id)
      VALUES('ledger',NEW.id,code,NEW.game_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_movement() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER tracking_movement AFTER INSERT ON public.ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.game_id IS NOT NULL)
  EXECUTE FUNCTION public.tracking_movement();

CREATE FUNCTION public.tracking_room(p_room text,p_table uuid,p_game uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE catalog text; sala text; hand text;
BEGIN
  SELECT display_reference INTO catalog FROM public.tracking_references WHERE kind='table' AND source_id=p_table::text;
  IF catalog IS NULL OR coalesce(length(p_room),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Mesa sin referencia'; END IF;
  IF p_game IS NOT NULL THEN
    SELECT display_reference INTO hand FROM public.tracking_references
      WHERE kind='game' AND source_id=p_game::text AND table_id=p_table;
    IF NOT FOUND THEN RAISE EXCEPTION 'Partida sin referencia para esta mesa' USING ERRCODE='P0002'; END IF;
  END IF;
  IF NOT EXISTS (SELECT FROM public.tracking_references WHERE kind='room' AND source_id=p_room) THEN
    INSERT INTO public.tracking_references(kind,source_id,display_reference,table_id)
      VALUES ('room',p_room,public.tracking_next('SAL'),p_table) ON CONFLICT(kind,source_id) DO NOTHING;
  END IF;
  SELECT display_reference INTO sala FROM public.tracking_references
    WHERE kind='room' AND source_id=p_room AND table_id=p_table;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sala vinculada a otra mesa' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('room',sala,'table',catalog,'game',hand);
END $$;
REVOKE ALL ON FUNCTION public.tracking_room(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tracking_room(text,uuid,uuid) TO service_role;

-- Cada solicitante recibe solo los códigos de los objetos que ya puede consultar.
CREATE FUNCTION public.tracking_labels(p_kind text,p_ids text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE caller uuid:=auth.uid(); admin boolean:=public.is_admin() IS TRUE;
BEGIN
  IF caller IS NULL OR (admin AND auth.jwt()->>'aal' IS DISTINCT FROM 'aal2')
     OR cardinality(p_ids)>500 THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  RETURN (SELECT coalesce(jsonb_object_agg(key_id,r.display_reference),'{}'::jsonb)
    FROM (SELECT key_id,CASE WHEN key_id ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      THEN key_id::uuid END AS entry_id FROM unnest(p_ids) keys(key_id)) requested
    JOIN public.tracking_references r ON (r.kind=p_kind AND r.source_id=key_id)
      OR (p_kind='incident_game' AND r.kind='incident' AND r.game_id=entry_id)
      OR (p_kind='ledger' AND r.kind='transfer' AND (r.debit_id=entry_id OR r.credit_id=entry_id))
    WHERE r.kind<>'campaign' AND CASE
      WHEN r.kind='transfer' AND p_kind='ledger' THEN admin OR (entry_id=r.debit_id AND caller=r.owner_id)
        OR (entry_id=r.credit_id AND caller=r.recipient_id)
      WHEN r.kind='incident' THEN admin AND EXISTS(SELECT FROM public.game_recovery_incidents i
        JOIN public.games g ON g.id=i.game_id AND g.status='finished'
        WHERE i.id=r.source_id::uuid AND i.status IN ('cancelled_crash','manual_review','closed'))
      -- Los participantes ven la mano terminada. El desglose contable se reserva a auditoría.
      WHEN r.kind='game' OR (r.kind='ledger' AND r.game_id IS NOT NULL) THEN
        EXISTS(SELECT FROM public.games g WHERE g.id=r.game_id AND g.status='finished')
        AND (admin OR (r.kind='game' AND EXISTS(SELECT FROM public.game_replays gr WHERE gr.game_id=r.game_id
          AND gr.players @> jsonb_build_array(jsonb_build_object('userId',caller::text)))))
      WHEN r.kind='room' THEN admin OR EXISTS(SELECT FROM public.game_replays gr
        JOIN public.games g ON g.id=gr.game_id AND g.status='finished'
        WHERE gr.room_id=r.source_id AND gr.players @> jsonb_build_array(jsonb_build_object('userId',caller::text)))
      WHEN r.kind='table' THEN admin OR EXISTS(SELECT FROM public.tables t WHERE t.id=r.source_id::uuid AND t.is_active)
      ELSE admin OR caller IN (r.owner_id,r.recipient_id) END);
END $$;
REVOKE ALL ON FUNCTION public.tracking_labels(text,text[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tracking_labels(text,text[]) TO authenticated;

-- Resolución exacta y acotada. Nunca se devuelve el estado de una mano activa.
CREATE FUNCTION public.admin_tracking_find(p_reference text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.tracking_references; destination text; replay uuid;
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
    THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
  SELECT * INTO r FROM public.tracking_references WHERE display_reference=p_reference AND kind<>'campaign';
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.game_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.games WHERE id=r.game_id AND status='finished')
    THEN RETURN NULL; END IF;
  CASE r.kind
    WHEN 'incident' THEN
      IF NOT EXISTS(SELECT FROM public.game_recovery_incidents WHERE id=r.source_id::uuid
         AND status IN ('cancelled_crash','manual_review','closed')) THEN RETURN NULL; END IF;
      destination:=r.game_id::text;
    WHEN 'game' THEN
      SELECT id INTO replay FROM public.game_replays WHERE game_id=r.game_id LIMIT 1;
    WHEN 'sanction' THEN
      SELECT user_id INTO destination FROM public.user_sanctions WHERE id=r.source_id::uuid;
    WHEN 'room' THEN destination:=r.table_id::text;
    ELSE NULL;
  END CASE;
  RETURN jsonb_build_object('kind',r.kind,'id',r.source_id,'target',destination,'replay',replay,
    'created_at',r.created_at,'entries',CASE WHEN r.kind='transfer' THEN ARRAY[r.debit_id,r.credit_id]
      WHEN r.kind='ledger' THEN ARRAY[r.source_id::uuid] ELSE ARRAY[]::uuid[] END);
END $$;
REVOKE ALL ON FUNCTION public.admin_tracking_find(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_tracking_find(text) TO authenticated;

-- Ampliar el recibo tras validar la operación original, incluidos sus reintentos.
ALTER FUNCTION public.claim_beta_credit(text,uuid) RENAME TO tracking_claim_credit_internal;
REVOKE ALL ON FUNCTION public.tracking_claim_credit_internal(text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.claim_beta_credit(p_kind text,p_operation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt jsonb;
BEGIN
  receipt:=public.tracking_claim_credit_internal(p_kind,p_operation_id);
  RETURN receipt||jsonb_strip_nulls(jsonb_build_object('display_reference',(SELECT display_reference FROM public.tracking_references
    WHERE kind='ledger' AND source_id=receipt->>'ledger_id' AND owner_id=auth.uid())));
END $$;
REVOKE ALL ON FUNCTION public.claim_beta_credit(text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_beta_credit(text,uuid) TO authenticated;

ALTER FUNCTION public.beta_transfer_internal(uuid,uuid,uuid,bigint,text,text,uuid,uuid,bigint,text,text)
  RENAME TO tracking_transfer_internal;
CREATE FUNCTION public.beta_transfer_internal(
  op uuid, sender uuid, recipient uuid, amount bigint, origin_channel text,
  room text, sender_lease uuid, recipient_lease uuid, minimum bigint, target_env text, recipient_alias text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt jsonb;
BEGIN
  receipt:=public.tracking_transfer_internal(op,sender,recipient,amount,origin_channel,
    room,sender_lease,recipient_lease,minimum,target_env,recipient_alias);
  RETURN receipt||jsonb_strip_nulls(jsonb_build_object('display_reference',(SELECT display_reference FROM public.tracking_references
    WHERE kind='transfer' AND source_id=receipt->>'operation_id' AND owner_id=sender)));
END $$;
REVOKE ALL ON FUNCTION public.beta_transfer_internal(uuid,uuid,uuid,bigint,text,text,uuid,uuid,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.create_support_ticket(uuid,text) RENAME TO tracking_ticket_internal;
REVOKE ALL ON FUNCTION public.tracking_ticket_internal(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.create_support_ticket(p_ticket_id uuid,p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt jsonb;
BEGIN
  receipt:=public.tracking_ticket_internal(p_ticket_id,p_message);
  RETURN receipt||jsonb_strip_nulls(jsonb_build_object('display_reference',(SELECT display_reference FROM public.tracking_references
    WHERE kind='ticket' AND source_id=receipt->>'ticket_id' AND owner_id=auth.uid())));
END $$;
REVOKE ALL ON FUNCTION public.create_support_ticket(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_support_ticket(uuid,text) TO authenticated;
CREATE FUNCTION public.admin_broadcast_by_id(p_id uuid)
RETURNS TABLE(id uuid,type text,title text,body text,created_at timestamptz,audience_count integer,
  read_count bigint,push_sent_count bigint,push_failed_count bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF public.is_admin() IS NOT TRUE OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'Se requiere administrador con MFA' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
    SELECT b.id,b.type::text,b.title,b.body,b.created_at,b.audience_count::integer,
      count(n.read_at),count(d.push_sent_at),count(d.push_failed_at)
    FROM (SELECT m.* FROM public.broadcast_messages m WHERE m.id=p_id) b
    LEFT JOIN public.broadcast_deliveries d ON d.broadcast_id=b.id
    LEFT JOIN public.notifications n ON n.id=d.notification_id AND n.user_id=d.user_id AND n.broadcast_id=b.id
    GROUP BY b.id,b.type,b.title,b.body,b.created_at,b.audience_count
    ORDER BY b.created_at DESC,b.id DESC;
END $$;
REVOKE ALL ON FUNCTION public.admin_broadcast_by_id(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_broadcast_by_id(uuid) TO authenticated;

COMMIT;
