-- Carga sintética opcional. El ensayo crea una base independiente sin datos de usuarios.
DO $$ BEGIN
  IF current_database()<>'replay_benchmark' OR current_setting('listen_addresses')<>''
     OR EXISTS (SELECT FROM auth.users) OR EXISTS (SELECT FROM public.ledger) THEN
    RAISE EXCEPTION 'Se requiere el clon vacío de rendimiento';
  END IF;
END $$;
CREATE SCHEMA bench;
CREATE TABLE bench.people(n int PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO bench.people(n) SELECT generate_series(0,2000);
INSERT INTO auth.users(id,email) SELECT id,'qa'||n||'@example.invalid' FROM bench.people;
INSERT INTO public.profiles(id,username,role)
  SELECT id,'qa_rp_'||n,(CASE WHEN n=0 THEN 'admin' ELSE 'player' END)::public.user_role
  FROM bench.people;
INSERT INTO public.tables(id,name,game_type) SELECT id,'QA Resumen','Mesa' FROM bench.people WHERE n=0;
CREATE TABLE bench.hands(n int PRIMARY KEY, id uuid DEFAULT gen_random_uuid(), roster uuid[]);
INSERT INTO bench.hands(n,roster)
  SELECT i,array_agg(a.id ORDER BY j) FROM generate_series(1,25000) i
  CROSS JOIN generate_series(1,7) j JOIN bench.people a ON a.n=(i*7+j-1)%2000+1 GROUP BY i;
INSERT INTO public.games(id,table_id,status)
  SELECT h.id,a.id,'in_progress' FROM bench.hands h JOIN bench.people a ON a.n=0;

-- Lotes acotados para liberar los bloqueos de las RPC entre grupos de manos.
CREATE PROCEDURE bench.play() LANGUAGE plpgsql AS $$
DECLARE
  p uuid;
  h record;
  operation jsonb;
  deposit_id uuid;
  withdrawal_id uuid;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object(
    'sub',(SELECT id FROM bench.people WHERE n=0),'role','authenticated','aal','aal2')::text,true);
  FOR p IN SELECT id FROM bench.people WHERE n>0 LOOP
    -- El saldo disponible para el juego sigue siendo 25.000.000 de centavos.
    INSERT INTO public.deposit_requests(user_id,amount_cents) VALUES(p,26000000) RETURNING id INTO deposit_id;
    IF public.process_admin_transaction(deposit_id,'completed')->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'Recarga de prueba rechazada'; END IF;
    INSERT INTO public.withdrawal_requests(user_id,amount_cents) VALUES(p,1000000) RETURNING id INTO withdrawal_id;
    IF public.process_admin_transaction(withdrawal_id,'completed')->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'Retiro de prueba rechazado'; END IF;
  END LOOP;
  COMMIT;
  FOR h IN SELECT * FROM bench.hands ORDER BY n LOOP
    FOREACH p IN ARRAY h.roster LOOP
      IF public.process_ledger_entry(p,10000,'bet','debit',h.id,NULL,NULL,'qa-bet-'||h.id||'-'||p)
        ->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Apuesta rechazada'; END IF;
    END LOOP;
    operation:=jsonb_build_object('operation_id','qa-win-'||h.id);
    IF public.award_pot(h.roster[1],67000,3000,h.id,NULL,operation)->>'success' IS DISTINCT FROM 'true'
      THEN RAISE EXCEPTION 'Premio rechazado'; END IF;
    IF h.n%500=0 THEN
      -- Simular pérdida del acuse una vez por lote.
      IF public.award_pot(h.roster[1],67000,3000,h.id,NULL,operation)->>'success' IS DISTINCT FROM 'true'
        THEN RAISE EXCEPTION 'Reintento rechazado'; END IF;
      COMMIT;
    END IF;
  END LOOP;
END $$;
CALL bench.play();
INSERT INTO public.game_replays(game_id,players)
  SELECT id,(SELECT jsonb_agg(jsonb_build_object('userId',p)) FROM unnest(roster) p) FROM bench.hands;
UPDATE public.games SET status='finished',finished_at=statement_timestamp();

DO $$ BEGIN
  IF (SELECT count(*) FROM public.deposit_requests WHERE status='approved')<>2000
    OR (SELECT count(*) FROM public.withdrawal_requests WHERE status='approved')<>2000
    OR (SELECT count(*) FROM public.admin_audit_log WHERE action='transaction_approved')<>4000
    OR (SELECT count(*) FROM public.ledger)<>229000 OR EXISTS (
      SELECT FROM public.ledger WHERE reference_id IS NOT NULL GROUP BY user_id,reference_id HAVING count(*)>1
    ) THEN RAISE EXCEPTION 'Cantidad de movimientos o referencias incorrecta'; END IF;
  IF EXISTS (
    SELECT FROM bench.hands h LEFT JOIN public.ledger l ON l.game_id=h.id AND l.status='completed'
    GROUP BY h.id,h.roster HAVING
      count(DISTINCT user_id) FILTER (WHERE type='bet' AND direction='debit' AND amount_cents=10000 AND user_id=ANY(h.roster))<>7
      OR count(*) FILTER (WHERE type='win' AND direction='credit' AND amount_cents=70000 AND user_id=h.roster[1])<>1
      OR count(*) FILTER (WHERE type='rake' AND direction='debit' AND amount_cents=3000 AND user_id=h.roster[1])<>1
  ) THEN RAISE EXCEPTION 'Liquidación incorrecta'; END IF;
END $$;

-- Una orden por cada dos jugadores. Cada emisor repite la misma orden tras perder el acuse.
UPDATE public.feature_flags SET enabled=true WHERE key='transfers_enabled';
CREATE TEMP TABLE sends AS
  SELECT gen_random_uuid() AS operation_id,a.id AS sender,b.id AS recipient,
    CASE WHEN a.n%4=1 THEN 'mesa-'||a.n END AS room,
    (1+a.n%5)*100000 AS amount
  FROM bench.people a JOIN bench.people b ON b.n=a.n+1 WHERE a.n%2=1;
INSERT INTO public.table_seats(user_id,room_id)
  SELECT sender,room FROM sends WHERE room IS NOT NULL
  UNION ALL SELECT recipient,room FROM sends WHERE room IS NOT NULL;

DO $$
DECLARE
  op record;
  result jsonb;
  first_balance bigint;
BEGIN
  FOR op IN SELECT * FROM sends LOOP
    FOR attempt IN 1..2 LOOP
      IF op.room IS NULL THEN
        PERFORM set_config('request.jwt.claims',json_build_object('sub',op.sender,'role','authenticated')::text,true);
        SET LOCAL ROLE authenticated;
        result:=public.transfer_from_wallet(op.operation_id,op.recipient,op.amount);
        RESET ROLE;
        PERFORM set_config('request.jwt.claims','',true);
      ELSE
        SET LOCAL ROLE service_role;
        result:=public.transfer_from_table(op.operation_id,op.sender,op.room,op.recipient,op.amount);
        RESET ROLE;
      END IF;
      IF attempt=1 THEN first_balance:=(result->>'sender_balance_after')::bigint; END IF;
      IF result->>'success' IS DISTINCT FROM 'true'
        OR (result->>'idempotent')::boolean IS DISTINCT FROM (attempt=2)
        OR (result->>'operation_id')::uuid IS DISTINCT FROM op.operation_id
        OR (result->>'amount_cents')::bigint IS DISTINCT FROM op.amount
        OR (result->>'recipient_id')::uuid IS DISTINCT FROM op.recipient
        OR first_balance IS NULL
        OR (result->>'sender_balance_after')::bigint IS DISTINCT FROM first_balance
        THEN RAISE EXCEPTION 'Acuse de transferencia incorrecto en intento %',attempt; END IF;
    END LOOP;
  END LOOP;
END $$;

DO $$ BEGIN
  IF (SELECT count(*) FROM public.player_transfers)<>1000
    OR (SELECT count(*) FROM public.ledger)<>231000 OR EXISTS (
      SELECT FROM sends s FULL JOIN public.player_transfers t USING(operation_id)
      LEFT JOIN public.ledger d ON d.id=t.debit_ledger_id
      LEFT JOIN public.ledger c ON c.id=t.credit_ledger_id
      WHERE (t.sender_id,t.recipient_id,t.amount_cents,t.room_id,t.origin,t.shared_table_recently)
         IS DISTINCT FROM (s.sender,s.recipient,s.amount,s.room,
            CASE WHEN s.room IS NULL THEN 'wallet' ELSE 'table' END,s.room IS NOT NULL)
        OR (d.user_id,d.counterpart_id,d.amount_cents,d.direction::text,d.type::text,d.reference_id,d.balance_after_cents)
         IS DISTINCT FROM (s.sender,s.recipient,s.amount,'debit'::text,'transfer'::text,
                           'transfer:'||s.operation_id||':debit',t.sender_balance_after)
        OR (c.user_id,c.counterpart_id,c.amount_cents,c.direction::text,c.type::text,c.reference_id)
         IS DISTINCT FROM (s.recipient,s.sender,s.amount,'credit'::text,'transfer'::text,
                           'transfer:'||s.operation_id||':credit')
    ) THEN RAISE EXCEPTION 'No cuadran las órdenes, sus recibos y los dos asientos de cada envío'; END IF;
  -- Las secuencias son globales. Para cada jugador el saldo de apertura debe ser el cierre anterior.
  IF EXISTS (
    SELECT FROM (
      SELECT *,lag(balance_after_cents,1,0::bigint) OVER (PARTITION BY user_id ORDER BY sequence) AS opening
      FROM public.ledger
    ) l WHERE status IS DISTINCT FROM 'completed' OR opening IS DISTINCT FROM balance_before_cents
      OR balance_after_cents IS DISTINCT FROM opening + CASE WHEN direction='credit' THEN amount_cents ELSE -amount_cents END
      OR balance_after_cents<0
  ) THEN RAISE EXCEPTION 'Discontinuidad en la secuencia de saldos'; END IF;
  IF EXISTS (
    WITH amounts AS (
      SELECT user_id,sum(CASE WHEN direction='credit' THEN amount_cents ELSE -amount_cents END) AS balance
      FROM public.ledger WHERE status='completed' GROUP BY user_id
    )
    SELECT FROM amounts a FULL JOIN public.wallets w USING(user_id)
    WHERE coalesce(a.balance,0) IS DISTINCT FROM w.balance_cents
  ) OR (SELECT sum(balance_cents) FROM public.wallets) IS DISTINCT FROM 49925000000
    THEN RAISE EXCEPTION 'El saldo de prueba no concilia'; END IF;
END $$;
ANALYZE public.game_replays;
ANALYZE public.games;
ANALYZE public.ledger;
ANALYZE public.deposit_requests;
ANALYZE public.withdrawal_requests;
