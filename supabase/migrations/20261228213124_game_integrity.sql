-- Revisión de actividad comercial cerrada. Las señales no modifican saldos ni permisos.
CREATE TABLE public.integrity_device_pairs (
  player_1 uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  player_2 uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (player_1,player_2),
  CHECK (player_1 < player_2)
);
ALTER TABLE public.integrity_device_pairs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.integrity_device_pairs FROM PUBLIC, anon, authenticated, service_role;

-- El dispositivo de confianza rota en cada alta. Comprobar el anterior después
-- de verificar la cuenta nueva. No copiar la cookie, huella, dirección ni teléfono.
CREATE FUNCTION public.note_previous_device(p_user_id uuid, p_previous_device uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.integrity_device_pairs(player_1,player_2)
    SELECT least(d.user_id,p_user_id),greatest(d.user_id,p_user_id)
    FROM public.user_devices d
    JOIN public.profiles a ON a.id=d.user_id AND a.role='player'
    JOIN public.profiles b ON b.id=p_user_id AND b.role='player'
    WHERE d.device_id=p_previous_device::text AND d.user_id<>p_user_id AND d.is_trusted
      AND d.trusted_until>statement_timestamp()
    ORDER BY d.user_id
    ON CONFLICT (player_1,player_2) DO UPDATE
      SET last_seen_at=greatest(public.integrity_device_pairs.last_seen_at,excluded.last_seen_at);
$$;
CREATE INDEX integrity_trusted_device ON public.user_devices(device_id) WHERE is_trusted;
CREATE INDEX integrity_finished_games ON public.games((coalesce(finished_at,created_at))) WHERE status='finished';

-- Historial de siete días. El motor puede cerrar sin finished_at ni game_participants.
-- La unión por partida y usuario evita contar dos veces los asientos con varios débitos.
CREATE FUNCTION public.integrity_pair_metrics()
RETURNS TABLE (player_1 uuid, player_2 uuid, games_together bigint, total_games_p1 bigint,
  total_games_p2 bigint, overlap_pct numeric, one_way_wins bigint, full_table_games bigint, last_game_at timestamptz,
  winner uuid, net_won numeric, last_payout timestamptz, last_sequence bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH closed AS MATERIALIZED (
    SELECT g.id,coalesce(g.finished_at,g.created_at) AS ended
    FROM public.games g
    WHERE g.status='finished'
      AND coalesce(g.finished_at,g.created_at) > statement_timestamp()-interval '7 days'
      AND coalesce(g.finished_at,g.created_at) <= statement_timestamp()
      AND NOT EXISTS (SELECT FROM public.game_hand_cancellations c WHERE c.game_id=g.id)
      -- Una caída también puede marcar la partida como terminada sin haber
      -- reanudado el juego. El cierre administrativo no acredita un resultado.
      AND NOT EXISTS (SELECT FROM public.game_recovery_incidents i WHERE i.game_id=g.id AND i.status<>'resumed')
  ), seats AS (
    SELECT g.id,g.ended,l.user_id,l.sequence,
      CASE WHEN l.type='win' AND l.direction='credit' THEN greatest(l.created_at,g.ended) END AS paid_at,
      CASE WHEN l.direction='credit' THEN l.amount_cents ELSE -l.amount_cents END AS amount
    FROM closed g JOIN public.ledger l ON l.game_id=g.id
    WHERE l.status='completed' AND l.type IN ('bet','win','rake','refund') AND l.user_id IS NOT NULL
    UNION ALL
    SELECT g.id,g.ended,p.user_id,NULL,NULL,0 FROM closed g JOIN public.game_participants p ON p.game_id=g.id
  ), players AS MATERIALIZED (
    SELECT id,ended,user_id,sum(amount) AS net,count(*) OVER (PARTITION BY id) AS seats,
      max(paid_at) AS paid_at,max(sequence) AS last_entry
    FROM seats GROUP BY id,ended,user_id
  ), totals AS (
    SELECT user_id,count(*) AS hands FROM players GROUP BY user_id
  ), results AS (
    SELECT a.user_id AS p1,b.user_id AS p2,a.ended,a.seats,
      CASE WHEN a.seats=2 AND a.net+b.net<=0 THEN
        CASE WHEN a.net>0 AND b.net<0 THEN 1 WHEN b.net>0 AND a.net<0 THEN 2 END
      END AS won,
      greatest(a.net,b.net) AS gain, greatest(a.last_entry,b.last_entry) AS last_entry,
      CASE WHEN a.net>b.net THEN a.paid_at ELSE b.paid_at END AS paid_at
    FROM players a JOIN players b ON a.id=b.id AND a.user_id<b.user_id
  ), pairs AS (
    SELECT p1,p2,count(*) AS games,max(ended) AS latest,count(*) FILTER (WHERE seats=7) AS full_games,
      count(*) FILTER (WHERE won=1) AS wins1,count(*) FILTER (WHERE won=2) AS wins2,
      sum(gain) FILTER (WHERE won IS NOT NULL AND paid_at IS NOT NULL) AS net_won,
      max(paid_at) FILTER (WHERE won IS NOT NULL) AS last_payout,
      max(last_entry) FILTER (WHERE won IS NOT NULL) AS last_sequence,
      count(paid_at) FILTER (WHERE won IS NOT NULL) AS payouts
    FROM results GROUP BY p1,p2
  )
  SELECT p.p1,p.p2,p.games,a.hands,b.hands,
    round(100.0*p.games/least(a.hands,b.hands),1),
    CASE WHEN least(p.wins1,p.wins2)=0 THEN greatest(p.wins1,p.wins2) ELSE 0 END,p.full_games,p.latest,
    CASE WHEN p.payouts>=3 AND least(p.wins1,p.wins2)=0 THEN
      CASE WHEN p.wins1>0 THEN p.p1 ELSE p.p2 END
    END,p.net_won,p.last_payout,p.last_sequence
  FROM pairs p JOIN totals a ON a.user_id=p.p1 JOIN totals b ON b.user_id=p.p2;
$$;

-- Mantener la firma para el motor anterior. Comparar antes de redondear.
CREATE OR REPLACE FUNCTION public.detect_potential_collusion(threshold int DEFAULT 10)
RETURNS TABLE (player_1 uuid,player_2 uuid,games_together bigint,total_games_p1 bigint,
  total_games_p2 bigint,overlap_pct numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.player_1,m.player_2,m.games_together,m.total_games_p1,m.total_games_p2,m.overlap_pct
  FROM public.integrity_pair_metrics() m
  WHERE m.games_together>=threshold AND m.games_together*5>least(m.total_games_p1,m.total_games_p2)*4
  ORDER BY m.overlap_pct DESC,m.games_together DESC;
$$;

-- El barrido escribe la alerta y su auditoría en una transacción. Dos motores
-- pueden ejecutar el cron a la vez. Solo el que inserta el aviso registra el hecho.
CREATE FUNCTION public.scan_game_integrity()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  report jsonb;
BEGIN
  DELETE FROM public.integrity_device_pairs WHERE last_seen_at<=statement_timestamp()-interval '30 days';
  -- Solo recibos respaldados por las dos contrapartidas. La secuencia también
  -- permite ordenar dos operaciones con el mismo sello de tiempo.
  WITH confirmed AS MATERIALIZED (
    SELECT t.sender_id,t.recipient_id,t.created_at,t.amount_cents,d.sequence AS debit_seq,c.sequence AS credit_seq
    FROM public.player_transfers t
    JOIN public.ledger d ON d.id=t.debit_ledger_id AND d.status='completed'
      AND d.type='transfer' AND d.direction='debit' AND d.user_id=t.sender_id
      AND d.counterpart_id=t.recipient_id AND d.amount_cents=t.amount_cents
      AND d.reference_id='transfer:'||t.operation_id||':debit'
    JOIN public.ledger c ON c.id=t.credit_ledger_id AND c.status='completed'
      AND c.type='transfer' AND c.direction='credit' AND c.user_id=t.recipient_id
      AND c.counterpart_id=t.sender_id AND c.amount_cents=t.amount_cents
      AND c.reference_id='transfer:'||t.operation_id||':credit' AND c.sequence>d.sequence
    WHERE t.created_at>statement_timestamp()-interval '7 days' AND t.created_at<=statement_timestamp()
  ), transfers AS (
    SELECT least(sender_id,recipient_id) AS p1,greatest(sender_id,recipient_id) AS p2,count(*) AS n
    FROM confirmed GROUP BY 1,2
  ), metrics AS MATERIALIZED (
    SELECT * FROM public.integrity_pair_metrics()
  ), indirect AS (
    -- Conservar la primera secuencia completa por pareja. El intermediario
    -- no necesita haber jugado y no se infiere la procedencia del dinero.
    SELECT DISTINCT ON (m.player_1,m.player_2) m.player_1,m.player_2,a.recipient_id AS player_3
    FROM metrics m
    JOIN confirmed a ON a.sender_id=m.winner AND a.amount_cents<=m.net_won
      AND a.debit_seq>m.last_sequence AND a.created_at>=m.last_payout
    JOIN confirmed b ON b.sender_id=a.recipient_id AND b.amount_cents=a.amount_cents
      AND b.recipient_id=CASE WHEN m.winner=m.player_1 THEN m.player_2 ELSE m.player_1 END
      AND b.debit_seq>a.credit_seq AND b.created_at>=a.created_at
      AND b.created_at<=m.last_payout+interval '1 hour'
    WHERE m.winner IS NOT NULL
    ORDER BY m.player_1,m.player_2,b.credit_seq,a.credit_seq
  ), signals AS (
    SELECT m.player_1,m.player_2,m.games_together,m.overlap_pct,m.one_way_wins,m.full_table_games,m.last_game_at,
      i.player_3,CASE WHEN i.player_3 IS NOT NULL THEN CASE WHEN m.winner=m.player_1 THEN 1 ELSE 2 END END AS sender,
      m.games_together>=10 AND m.games_together*5>least(m.total_games_p1,m.total_games_p2)*4 AS frequent,
      d.player_1 IS NOT NULL AS device_overlap,coalesce(t.n,0) AS transfers
    FROM metrics m
    LEFT JOIN indirect i ON i.player_1=m.player_1 AND i.player_2=m.player_2
    LEFT JOIN public.integrity_device_pairs d ON d.player_1=m.player_1 AND d.player_2=m.player_2
    LEFT JOIN transfers t ON t.p1=m.player_1 AND t.p2=m.player_2
  ), flags AS (
    SELECT s.*,array_remove(ARRAY[
      CASE WHEN frequent THEN 'alta coincidencia' END,
      CASE WHEN device_overlap THEN 'dispositivo compartido' END,
      CASE WHEN one_way_wins>=3 THEN 'ganancias en una sola dirección' END,
      CASE WHEN transfers>0 THEN 'transferencias entre ambos' END,
      CASE WHEN player_3 IS NOT NULL THEN 'dos envíos del mismo importe' END
    ],NULL) AS reasons
    FROM signals s WHERE frequent OR device_overlap OR one_way_wins>=3
  ), inserted AS (
    INSERT INTO public.server_alerts(severity,category,title,message,metadata,dedupe_key)
    SELECT CASE WHEN cardinality(reasons)>1 THEN 'critical' ELSE 'warning' END,
      'collusion',CASE WHEN player_3 IS NULL THEN 'Revisar actividad entre dos cuentas'
                       ELSE 'Revisar envíos entre tres cuentas' END,
      format('En 7 días las cuentas 1 y 2 compartieron %s partidas.%s Revisar por %s.%s',games_together,
        CASE WHEN frequent AND full_table_games=games_together THEN
          format(' Las %s partidas tuvieron siete participantes cada una.',games_together) ELSE '' END,
        array_to_string(reasons,', '),
        CASE WHEN player_3 IS NOT NULL THEN
          format(' En la hora posterior al último premio, la cuenta %s envió dinero a la cuenta 3 y esta envió el mismo importe a la cuenta %s.',sender,3-sender)
        ELSE '' END),
      jsonb_strip_nulls(to_jsonb(f)-'last_game_at'-'sender'),
      concat_ws(':','integrity',player_1,player_2,to_char(last_game_at AT TIME ZONE 'UTC','YYYY-MM-DD'),
        frequent::int,device_overlap::int,(one_way_wins>=3)::int,(transfers>0)::int,player_3)
    FROM flags f ORDER BY player_1,player_2
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id,metadata,severity
  ), audited AS (
    INSERT INTO public.admin_audit_log(admin_id,actor_kind,actor_label,action,details)
    SELECT NULL,'system','integridad','SYSTEM_ANTI_COLLUSION_ALERT',
      metadata||jsonb_build_object('alert_id',id,'severity',severity)
    FROM inserted
    RETURNING details
  )
  SELECT jsonb_build_object('created',count(*),'critical',count(*) FILTER (WHERE details->>'severity'='critical'))
    INTO report FROM audited;
  RETURN report;
END $$;

REVOKE ALL ON FUNCTION public.integrity_pair_metrics(), public.note_previous_device(uuid,uuid),
  public.scan_game_integrity(),public.detect_potential_collusion(int) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.note_previous_device(uuid,uuid), public.scan_game_integrity(),
  public.detect_potential_collusion(int) TO service_role;

-- La mesa abierta desde la sala necesita una referencia contable estable.
-- El nombre de una mesa del catálogo, incluso desactivada, nunca se reutiliza aquí.
CREATE UNIQUE INDEX tables_temporary_name_idx ON public.tables(name)
  WHERE game_type='primera_temporal';
ALTER TABLE public.tables ADD CONSTRAINT tables_temporary_hidden CHECK (
  game_type<>'primera_temporal' OR
  (created_by IS NULL AND is_active IS FALSE AND table_category='custom' AND lobby_slot IS NULL)
);

CREATE FUNCTION public.reserve_temporary_game_table(p_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  table_id uuid;
BEGIN
  IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 80 OR p_name<>btrim(p_name) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('temporary-table:'||p_name,0));
  IF EXISTS (SELECT FROM public.tables WHERE name=p_name AND game_type<>'primera_temporal') THEN
    RETURN NULL;
  END IF;
  SELECT id INTO table_id FROM public.tables WHERE name=p_name AND game_type='primera_temporal';
  IF table_id IS NULL THEN
    INSERT INTO public.tables(name,game_type,is_active,table_category)
      VALUES (p_name,'primera_temporal',false,'custom') RETURNING id INTO table_id;
  END IF;
  RETURN table_id;
END $$;
REVOKE ALL ON FUNCTION public.reserve_temporary_game_table(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_temporary_game_table(text) TO service_role;
