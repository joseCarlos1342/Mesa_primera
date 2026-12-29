-- Dinero real. Los códigos se resuelven por separado de la referencia bancaria
-- y de la clave de idempotencia de cada RPC. El ledger sigue siendo de solo inserción.
BEGIN;
CREATE TABLE public.tracking_references (
  kind text NOT NULL,
  source_id text NOT NULL,
  display_reference text NOT NULL UNIQUE,
  owner_id uuid,
  recipient_id uuid,
  payment_id uuid UNIQUE,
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
  FOREACH prefix IN ARRAY ARRAY['j','m','sal','man','dep','ret','bon','aju','comp','ree','trf','cas','inv','inc','ale','san','aud','dif'] LOOP
    EXECUTE format('CREATE SEQUENCE public.tracking_%s_seq AS bigint',prefix);
    EXECUTE format('REVOKE ALL ON SEQUENCE public.tracking_%s_seq FROM PUBLIC,anon,authenticated,service_role',prefix);
  END LOOP;
END $$;

CREATE FUNCTION public.tracking_next(prefix text) RETURNS text
LANGUAGE sql VOLATILE SET search_path='' AS $$
  SELECT prefix||'-'||nextval(('public.tracking_'||lower(prefix)||'_seq')::regclass)
$$;
REVOKE ALL ON FUNCTION public.tracking_next(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.tracking_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text:=TG_ARGV[0]; prefix text:=TG_ARGV[1]; source text; owner uuid; game uuid; catalog uuid;
BEGIN
  IF k='transfer' THEN
    INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id,recipient_id,debit_id,credit_id)
      VALUES(k,NEW.operation_id,public.tracking_next('TRF'),NEW.sender_id,NEW.recipient_id,NEW.debit_ledger_id,NEW.credit_ledger_id);
    RETURN NULL;
  END IF;
  source:=NEW.id::text;
  IF k='player' THEN owner:=NEW.id;
  ELSIF k IN ('deposit','withdrawal','ticket','issue','help') THEN owner:=NEW.user_id;
  ELSIF k='game' THEN game:=NEW.id; catalog:=NEW.table_id;
  ELSIF k='incident' THEN game:=NEW.game_id;
  END IF;
  IF EXISTS(SELECT FROM public.tracking_references WHERE kind=k AND source_id=source) THEN RETURN NULL; END IF;
  INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id,game_id,table_id)
    VALUES(k,source,public.tracking_next(prefix),owner,game,catalog);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_record() FROM PUBLIC,anon,authenticated,service_role;

CREATE TRIGGER tracking_table AFTER INSERT OR UPDATE OF is_active ON public.tables
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION public.tracking_record('table','M');
CREATE TRIGGER tracking_game AFTER INSERT OR UPDATE OF status ON public.games
  FOR EACH ROW WHEN (NEW.status='in_progress') EXECUTE FUNCTION public.tracking_record('game','MAN');
CREATE TRIGGER tracking_player AFTER INSERT OR UPDATE OF role ON public.profiles
  FOR EACH ROW WHEN (NEW.role='player') EXECUTE FUNCTION public.tracking_record('player','J');
CREATE TRIGGER tracking_transfer AFTER INSERT ON public.player_transfers
  FOR EACH ROW EXECUTE FUNCTION public.tracking_record('transfer');
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('deposit_requests','deposit','DEP'),('withdrawal_requests','withdrawal','RET'),
    ('support_tickets','ticket','CAS'),('issue_tickets','issue','CAS'),('table_help_requests','help','CAS'),
    ('admin_dispute_cases','dispute','INV'),('game_recovery_incidents','incident','INC'),
    ('server_alerts','alert','ALE'),('user_sanctions','sanction','SAN'),
    ('admin_audit_log','audit','AUD'),('broadcast_messages','broadcast','DIF')
  ) AS x(tab,kind,prefix) LOOP
    EXECUTE format('CREATE TRIGGER tracking_record AFTER INSERT ON public.%I FOR EACH ROW
      EXECUTE FUNCTION public.tracking_record(%L,%L)',r.tab,r.kind,r.prefix);
  END LOOP;
END $$;

-- Los triggers de alta ya están instalados. Numerar el catálogo, los jugadores,
-- las manos abiertas y las solicitudes pendientes, sin modificar registros históricos ni saldos.
INSERT INTO public.tracking_references(kind,source_id,display_reference)
  SELECT 'table',id,public.tracking_next('M') FROM public.tables WHERE is_active
    ORDER BY lobby_slot NULLS LAST,sort_order,created_at,id;
INSERT INTO public.tracking_references(kind,source_id,display_reference,game_id,table_id)
  SELECT 'game',id,public.tracking_next('MAN'),id,table_id FROM public.games
    WHERE status='in_progress' ORDER BY id;
INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id)
  SELECT 'player',id,public.tracking_next('J'),id FROM public.profiles WHERE role='player' ORDER BY created_at,id;
INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id)
  SELECT 'deposit',id,public.tracking_next('DEP'),user_id FROM public.deposit_requests
    WHERE status='pending' ORDER BY created_at,id;
INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id)
  SELECT 'withdrawal',id,public.tracking_next('RET'),user_id FROM public.withdrawal_requests
    WHERE status='pending' ORDER BY created_at,id;

-- process_admin_transaction pasa el UUID de la solicitud como reference_id.
-- Un ingreso directo sin solicitud también tiene número, sin apropiarse del de otro jugador.
CREATE FUNCTION public.tracking_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE prefix text;
BEGIN
  IF NEW.type IN ('deposit','withdrawal') AND NEW.reference_id IS NOT NULL THEN
    UPDATE public.tracking_references SET payment_id=NEW.id
      WHERE kind=NEW.type AND source_id=NEW.reference_id AND owner_id=NEW.user_id AND payment_id IS NULL
        AND ((NEW.type='deposit' AND NEW.direction='credit' AND EXISTS (
          SELECT FROM public.deposit_requests d WHERE d.id=source_id::uuid AND d.user_id=NEW.user_id
            AND d.amount_cents=NEW.amount_cents AND d.status='pending'))
        OR (NEW.type='withdrawal' AND NEW.direction='debit' AND EXISTS (
          SELECT FROM public.withdrawal_requests w WHERE w.id=source_id::uuid AND w.user_id=NEW.user_id
            AND w.amount_cents=NEW.amount_cents AND w.status='pending')));
    IF FOUND THEN RETURN NULL; END IF;
  END IF;
  prefix:=CASE NEW.type
    WHEN 'deposit' THEN 'DEP' WHEN 'withdrawal' THEN 'RET'
    WHEN 'bonus' THEN 'BON' WHEN 'refund' THEN 'REE'
    ELSE CASE WHEN NEW.metadata->>'operation_kind'='admin_investigation_compensation'
      THEN 'COMP' ELSE 'AJU' END END;
  INSERT INTO public.tracking_references(kind,source_id,display_reference,owner_id)
    VALUES('ledger',NEW.id,public.tracking_next(prefix),NEW.user_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_payment() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER tracking_payment AFTER INSERT ON public.ledger FOR EACH ROW
  WHEN (NEW.game_id IS NULL AND NEW.type IN ('deposit','withdrawal','bonus','adjustment','admin_adjustment','refund'))
  EXECUTE FUNCTION public.tracking_payment();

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
    INSERT INTO public.tracking_references(kind,source_id,display_reference,game_id,owner_id)
      VALUES('ledger',NEW.id,code,NEW.game_id,CASE WHEN NEW.type='refund' THEN NEW.user_id END);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.tracking_movement() FROM PUBLIC,anon,authenticated,service_role;
CREATE CONSTRAINT TRIGGER tracking_movement AFTER INSERT ON public.ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.game_id IS NOT NULL)
  EXECUTE FUNCTION public.tracking_movement();

CREATE FUNCTION public.tracking_room(p_room text,p_table_name text,p_game uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE catalog text; sala text; hand text; p_table uuid;
BEGIN
  -- El motor de main agrupa por nombre. No escoger una mesa arbitraria si hay homónimos.
  SELECT table_id INTO p_table FROM public.tracking_references WHERE kind='room' AND source_id=p_room;
  IF NOT FOUND THEN
    SELECT (array_agg(id))[1] INTO p_table FROM public.tables WHERE is_active AND name=p_table_name HAVING count(*)=1;
  END IF;
  SELECT display_reference INTO catalog FROM public.tracking_references WHERE kind='table' AND source_id=p_table::text;
  IF coalesce(length(p_room),0) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Mesa sin referencia'; END IF;
  IF p_game IS NOT NULL THEN
    SELECT display_reference INTO STRICT hand FROM public.tracking_references
      WHERE kind='game' AND source_id=p_game::text;
  END IF;
  IF NOT EXISTS (SELECT FROM public.tracking_references WHERE kind='room' AND source_id=p_room) THEN
    INSERT INTO public.tracking_references(kind,source_id,display_reference,table_id)
      VALUES ('room',p_room,public.tracking_next('SAL'),p_table) ON CONFLICT(kind,source_id) DO NOTHING;
  END IF;
  SELECT display_reference INTO STRICT sala FROM public.tracking_references
    WHERE kind='room' AND source_id=p_room AND table_id IS NOT DISTINCT FROM p_table;
  RETURN jsonb_build_object('room',sala,'table',catalog,'game',hand);
END $$;
REVOKE ALL ON FUNCTION public.tracking_room(text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.tracking_room(text,text,uuid) TO service_role;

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
    LEFT JOIN public.bonus_claims b ON p_kind='bonus_claim' AND b.id=entry_id AND (admin OR b.user_id=caller)
    JOIN public.tracking_references r ON (r.kind=p_kind AND r.source_id=key_id)
      OR (p_kind='bonus_claim' AND r.kind='ledger' AND r.source_id=b.ledger_entry_id::text)
      OR (p_kind='ledger' AND r.payment_id=entry_id)
      OR (p_kind='incident_game' AND r.kind='incident' AND r.game_id=entry_id)
      OR (p_kind='ledger' AND r.kind='transfer' AND (r.debit_id=entry_id OR r.credit_id=entry_id))
    WHERE CASE
      WHEN r.kind='transfer' AND p_kind='ledger' THEN admin OR (entry_id=r.debit_id AND caller=r.owner_id)
        OR (entry_id=r.credit_id AND caller=r.recipient_id)
      WHEN r.kind='incident' THEN admin AND EXISTS(SELECT FROM public.game_recovery_incidents i
        JOIN public.games g ON g.id=i.game_id AND g.status='finished'
        WHERE i.id=r.source_id::uuid AND i.status IN ('cancelled_crash','manual_review','closed'))
      WHEN r.kind='game' OR r.kind='ledger' AND r.game_id IS NOT NULL THEN
        EXISTS(SELECT FROM public.games g WHERE g.id=r.game_id AND g.status='finished')
        AND (admin OR caller=r.owner_id OR r.kind='game' AND EXISTS(SELECT FROM public.game_replays gr WHERE gr.game_id=r.game_id
          AND gr.players @> jsonb_build_array(jsonb_build_object('userId',caller::text))))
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
  SELECT * INTO r FROM public.tracking_references WHERE display_reference=p_reference;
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
      WHEN r.payment_id IS NOT NULL THEN ARRAY[r.payment_id]
      WHEN r.kind='ledger' THEN ARRAY[r.source_id::uuid] ELSE ARRAY[]::uuid[] END);
END $$;
REVOKE ALL ON FUNCTION public.admin_tracking_find(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_tracking_find(text) TO authenticated;


-- Ambos canales continúan pasando por el mismo núcleo privado de autorización,
-- límites, bloqueo e idempotencia. Solo se amplía el recibo confirmado.
ALTER FUNCTION public._transfer_core(uuid,uuid,uuid,bigint,text,text) RENAME TO tracking_transfer_internal;
REVOKE ALL ON FUNCTION public.tracking_transfer_internal(uuid,uuid,uuid,bigint,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public._transfer_core(p_operation_id uuid,p_sender_id uuid,p_recipient_id uuid,
  p_amount_cents bigint,p_origin text,p_room_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt jsonb; code text;
BEGIN
  receipt:=public.tracking_transfer_internal(p_operation_id,p_sender_id,p_recipient_id,p_amount_cents,p_origin,p_room_id);
  IF receipt->>'success'='true' THEN
    SELECT display_reference INTO code FROM public.tracking_references
      WHERE kind='transfer' AND source_id=p_operation_id::text AND owner_id=p_sender_id AND recipient_id=p_recipient_id;
    IF FOUND THEN RETURN receipt||jsonb_build_object('display_reference',code); END IF;
  END IF;
  RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public._transfer_core(uuid,uuid,uuid,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
