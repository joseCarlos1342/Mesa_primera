/**
 * E2E local de la recuperación tras una caída. Solo se ejecuta con
 * RECOVERY_E2E=1, mediante `supabase/rehearsal/recovery_e2e.py`, que arranca
 * PostgreSQL aislado con el esquema y las migraciones del repositorio.
 *
 * Reales: PostgreSQL, todas las RPC y tablas del ledger y de recuperación,
 * MesaRoom, RecoveredDiscardRoom, CrashRecoveryService, SupabaseService y los
 * transportes WebSocket de Colyseus de los tres jugadores.
 * Sustituidos: el `fetch` de supabase-js (PostgREST se traduce a psql sobre la
 * misma base), Supabase Auth (`/auth/v1/user` resuelve tokens opacos emitidos
 * por la prueba) y Redis (sustituido por un doble en memoria).
 */
import { describe, it, expect, vi } from 'vitest';
import { boot } from '@colyseus/testing';
import { Room, type Client } from 'colyseus';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { stableJson } from '../../services/RecoveryPolicy';
import { MesaRoom } from '../MesaRoom';
import { handlePlayerAction } from '../commands/PlayerActionCommand';

const enabled = process.env.RECOVERY_E2E === '1';

vi.mock('../../services/redis', () => {
  const { EventEmitter } = require('events');
  return {
    redis: { on: vi.fn(), publish: vi.fn().mockResolvedValue(undefined), setex: vi.fn().mockResolvedValue('OK'), del: vi.fn().mockResolvedValue(1), disconnect: vi.fn() },
    createRedisSubscriber: vi.fn(() => {
      const sub = new EventEmitter();
      (sub as any).subscribe = vi.fn().mockResolvedValue(undefined);
      (sub as any).unsubscribe = vi.fn().mockResolvedValue(undefined);
      (sub as any).disconnect = vi.fn();
      return sub;
    }),
  };
});

// ── PostgreSQL por socket privado (PGHOST lo fija el script) ──────────────────
function sql(query: string, vars: Record<string, string> = {}, service = false): string {
  return execFileSync(process.env.PSQL ?? 'psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1',
    ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`])], {
    input: (service ? 'set role service_role;\n' : '') + query, encoding: 'utf8', timeout: 15_000,
  }).trim();
}
const json = (q: string, vars?: Record<string, string>, service?: boolean) => JSON.parse(sql(q, vars, service));

// ── Supabase Auth simulado: tokens opacos → usuario ───────────────────────────
const tokens = new Map<string, string>();
const issueToken = (userId: string) => { const t = `tok-${randomUUID()}`; tokens.set(t, userId); return t; };

// ── PostgREST → psql. Rutas no previstas se registran y hacen fallar la prueba ─
const calls: { name: string; args: Record<string, unknown> }[] = [];
const unexpected: string[] = [];
const signatures = new Map<string, { args: Map<string, string>; set: boolean; void: boolean }>();
function signature(name: string) {
  let s = signatures.get(name);
  if (!s) {
    const rows: { n: string; t: string; set: boolean; v: boolean }[] = json(`select coalesce(jsonb_agg(jsonb_build_object('n',a.n,'t',format_type(a.t,null),'set',p.proretset,'v',p.prorettype='void'::regtype)),'[]')
      from pg_proc p, unnest(coalesce(p.proallargtypes,p.proargtypes::oid[]),p.proargnames,coalesce(p.proargmodes::text[],array_fill('i'::text,array[p.pronargs]))) a(t,n,m)
      where p.pronamespace='public'::regnamespace and p.proname=:'f' and a.m in ('i','b','v')`, { f: name });
    const args = new Map<string, string>();
    for (const r of rows) { assert.ok(!args.has(r.n) || args.get(r.n) === r.t, `tipo ambiguo ${name}.${r.n}`); args.set(r.n, r.t); }
    const flags = json(`select jsonb_build_object('set',bool_or(proretset),'v',bool_and(prorettype='void'::regtype)) from pg_proc where pronamespace='public'::regnamespace and proname=:'f'`, { f: name });
    assert.ok(flags.set !== null, `RPC inexistente ${name}`);
    s = { args, set: flags.set, void: flags.v };
    signatures.set(name, s);
  }
  return s;
}
const pgArray = (v: unknown[]) => '{' + v.map(x => { assert.ok(['string', 'number'].includes(typeof x)); return '"' + String(x).replace(/[\\"]/g, m => '\\' + m) + '"'; }).join(',') + '}';
function invoke(name: string, args: Record<string, unknown>) {
  assert.match(name, /^[a-z0-9_]+$/);
  const { args: types, set, void: none } = signature(name);
  const vars: Record<string, string> = {};
  const params = Object.entries(args).map(([k, v]) => {
    assert.match(k, /^p_[a-z0-9_]+$/);
    const type = types.get(k); assert.ok(type, `parámetro desconocido ${name}.${k}`);
    if (v === null || v === undefined) return `${k} => NULL`;
    vars[k] = type.endsWith('[]') ? pgArray(v as unknown[]) : (typeof v === 'object' || type === 'jsonb' || type === 'json') ? JSON.stringify(v) : String(v);
    return `${k} => :'${k}'`;
  }).join(',');
  if (set) return json(`select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.${name}(${params}) t`, vars, true);
  if (none) { sql(`select public.${name}(${params})`, vars, true); return null; }
  return json(`select coalesce(to_jsonb(public.${name}(${params})),'null')`, vars, true);
}
async function postgrest(req: Request): Promise<Response> {
  const u = new URL(req.url);
  assert.equal(u.origin, 'https://recovery-e2e.invalid');
  const route = `${req.method} ${u.pathname}`;
  if (route === 'GET /auth/v1/user') {
    const id = tokens.get((req.headers.get('authorization') ?? '').replace(/^Bearer /, ''));
    if (!id) return Response.json({ code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }, { status: 401 });
    return Response.json({ id, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date(0).toISOString() });
  }
  if (route.startsWith('POST /rest/v1/rpc/')) {
    const name = u.pathname.slice('/rest/v1/rpc/'.length);
    const args = JSON.parse((await req.text()) || '{}');
    calls.push({ name, args });
    return Response.json(invoke(name, args));
  }
  if (route === 'GET /rest/v1/profiles' && u.searchParams.get('select') === 'role') {
    const id = u.searchParams.get('id') ?? ''; assert.match(id, /^eq\.[0-9a-f-]{36}$/);
    const row = sql(`select to_jsonb(x) from (select role from public.profiles where id=:'id') x`, { id: id.slice(3) }, true);
    return row ? Response.json(JSON.parse(row)) : Response.json({ code: 'PGRST116' }, { status: 406 });
  }
  if (route === 'POST /rest/v1/table_seats' && u.searchParams.get('on_conflict') === 'user_id') {
    sql(`insert into public.table_seats(user_id,room_id,last_seen_at) select user_id,room_id,last_seen_at from jsonb_populate_recordset(null::public.table_seats,:'p'::jsonb)
      on conflict(user_id) do update set room_id=excluded.room_id,last_seen_at=excluded.last_seen_at`, { p: await req.text() }, true);
    return new Response(null, { status: 201 });
  }
  if (route === 'DELETE /rest/v1/table_seats') {
    const room = u.searchParams.get('room_id') ?? ''; assert.ok(room.startsWith('eq.'));
    const users = u.searchParams.get('user_id');
    const ids = users ? users.replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean) : null;
    ids?.forEach(id => assert.match(id, /^[0-9a-f-]{36}$/));
    sql(`delete from public.table_seats where room_id=:'r'${ids ? ` and user_id = any(:'ids'::uuid[])` : ''}`, { r: room.slice(3), ...(ids ? { ids: '{' + ids.join(',') + '}' } : {}) }, true);
    return new Response(null, { status: 204 });
  }
  if (route === 'POST /rest/v1/server_alerts') {
    sql(`insert into public.server_alerts(severity,category,title,message,metadata,room_id,game_id,player_id,dedupe_key)
      select severity,category,title,message,metadata,room_id,game_id,player_id,dedupe_key from jsonb_populate_record(null::public.server_alerts,:'p'::jsonb)
      on conflict(dedupe_key) do nothing`, { p: await req.text() }, true);
    return new Response(null, { status: 201 });
  }
  unexpected.push(`${route}?${u.searchParams}`);
  return Response.json({ message: 'ruta no simulada' }, { status: 501 });
}
vi.mock('@supabase/supabase-js', async importOriginal => {
  const actual = await importOriginal<typeof import('@supabase/supabase-js')>();
  return {
    ...actual,
    createClient: (url: string, key: string, opts = {}) => actual.createClient(url, key, {
      ...opts, global: { fetch: async (target: RequestInfo | URL, init?: RequestInit) => postgrest(new Request(target, init)) },
    }),
  };
});

// ── Datos ────────────────────────────────────────────────────────────────────
const uuid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [a, b, p3, t, g, prior, admin] = [1, 2, 3, 4, 5, 6, 7].map(uuid);
const hash = (s: unknown) => createHash('sha256').update(stableJson(s)).digest('hex');
const rows = (table: string) => json(`select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)),'[]') from public.${table} x`);
const money = () => Object.fromEntries(['wallets', 'ledger', 'pique_banda_debts', 'pique_restart_settlements', 'pique_banda_debt_collections'].map(k => [k, rows(k)]));
const audit = (f: ReturnType<typeof money>) => ({ ledgerRows: f.ledger.length, balances: f.wallets.map((w: { user_id: string; balance_cents: number }) => [w.user_id.slice(-1), w.balance_cents]), sha256: hash(f) });
const recoveryCalls = (names: string[]) => calls.map(c => c.name).filter(n => names.includes(n));

const HAND_A = '01-O,04-O,05-B,07-E', HAND_B = '01-C,04-C,05-E,07-B';
const snapshot = () => ({
  version: 1,
  gameState: { phase: 'APUESTA_4_CARTAS', dealerId: 'old-a', activeManoId: 'old-a', pot: 2_000_000, piquePot: 1_000_000, turnPlayerId: 'old-a', minPlayers: 2, maxPlayers: 7, countdown: -1, lastSeed: '', lastAction: '', showdownTimer: 0, currentMaxBet: 0, highestBetPlayerId: '', isFirstGame: false, bottomCard: '', minPique: 500000, proposedPique: 0, proposedPiqueBy: '', piqueVotesFor: 0, piqueVotesAgainst: 0, piqueVotersTotal: 0 },
  players: [
    { sessionId: 'old-a', publicState: { id: 'old-a', nickname: 'Ana', avatarUrl: '', isFolded: false, hasActed: false, isReady: true, isWaiting: false, isAllIn: false, passedWithJuego: false, chips: 8_300_000, roundBet: 0, turnOrder: 1, cardCount: 4, revealedCards: '' }, serverState: { cards: HAND_A, deviceId: 'd-a', supabaseUserId: a, pendingDiscardCards: [], totalMainBet: 1_000_000, declaredJuego: null, declinedGuerraJuegoBet: false } },
    { sessionId: 'old-b', publicState: { id: 'old-b', nickname: 'Beto', avatarUrl: '', isFolded: false, hasActed: false, isReady: true, isWaiting: false, isAllIn: false, passedWithJuego: false, chips: 8_850_000, roundBet: 0, turnOrder: 2, cardCount: 4, revealedCards: '' }, serverState: { cards: HAND_B, deviceId: 'd-b', supabaseUserId: b, pendingDiscardCards: [], totalMainBet: 1_000_000, declaredJuego: null, declinedGuerraJuegoBet: false } },
    { sessionId: 'old-c', publicState: { id: 'old-c', nickname: 'P3', avatarUrl: '', isFolded: true, hasActed: false, isReady: true, isWaiting: true, isAllIn: false, passedWithJuego: false, chips: 0, roundBet: 0, turnOrder: 3, cardCount: 0, revealedCards: '' }, serverState: { cards: '', deviceId: 'd-c', supabaseUserId: p3, pendingDiscardCards: [], totalMainBet: 0, declaredJuego: null, declinedGuerraJuegoBet: false } },
  ],
  deck: ['03-O'], seatOrder: ['old-a', 'old-b', 'old-c'], currentGameId: g, rosterUserIds: [a, b, p3],
  runtime: {
    apuesta4OriginalManoId: 'old-a', pasoPendienteIds: [], currentTimeline: [], rngCounter: 0,
    juegoCallers: [], pendingPiqueWinnerId: '', pendingPiqueWinnerIds: [], pendingPiqueContestantIds: [],
    pendingPiqueContinuation: 'DESCARTE', pendingPiqueReopenCallers: [], pendingLlevoJuegoPlayerId: '',
    piqueVoters: [], piqueProposerId: '', piquePassPlayerIds: [], piquePreBetPasserIds: [],
    piqueReopenActive: false, piqueReopenPendingIds: [], dealerRotatedThisGame: false, piqueRestartCount: 0,
    piqueFoldCount: [], forcedShowdownRevealWinnerId: '', pendingPasoJuegoPlayerId: '',
    pendingPasoJuegoPhase: '', phaseBeforePiqueReveal: '',
    piqueRoundNo: 2, piqueContributions: [['old-a', 500_000], ['old-b', 500_000]], pendingPiqueSettlement: null,
  },
});

type Inbox = { type: string; data: unknown }[];
const listen = <C extends { onMessage: (type: '*', cb: (type: unknown, data: unknown) => void) => unknown }>(c: C) => {
  const inbox: Inbox = []; c.onMessage('*', (type, data) => inbox.push({ type: String(type), data })); return inbox;
};

describe.skipIf(!enabled)('E2E recuperación tras caída (PostgreSQL real, tres clientes)', () => {
  it('apuestas → checkpoint → caída → incidente → reingreso por identidad → descarte con acuse perdido; dinero idéntico', async () => {
    assert.match(process.env.PGHOST ?? '', /mesa-recovery-e2e-/);
    assert.equal(sql(`select inet_server_addr() is null and current_setting('listen_addresses')=''`), 't');
    const { SupabaseService } = await import('../../services/SupabaseService');
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const { createRecoveredDiscardRoom } = await import('../RecoveredDiscardRoom');

    // 1. Partida con apuestas reales en el ledger.
    sql(`insert into public.tables(id,name,game_type,table_category,max_players) values(:'t','E2E','primera','custom',3);
      insert into public.games(id,table_id,status) values(:'g',:'t','in_progress'),(:'prior',:'t','in_progress')`, { t, g, prior });
    for (const u of [a, b, p3, admin]) {
      sql(`insert into auth.users(id,email) values(:'u',:'u'||'@test.invalid');
        insert into public.profiles(id,username) values(:'u','e2e_'||right(:'u',3)) on conflict(id) do nothing`, { u });
    }
    sql(`update public.profiles set role='admin' where id=:'admin'`, { admin });
    for (const u of [a, b, p3]) expect(json(`select public.process_ledger_entry(:'u',10000000,'deposit','credit')`, { u }, true).success).toBe(true);
    expect(json(`select public.process_ledger_entry(:'p3',9850000,'bet','debit',:'prior')`, { p3, prior }, true).success).toBe(true);
    expect(json(`select public.process_ledger_entry(:'b',500000,'bet','debit',:'prior',null,'Pique','pique:'||:'prior'||':1:bet')`, { b, prior }, true).success).toBe(true);
    const settle = () => json(`select public.settle_pique_restart(:'op',:'prior',1,:'b',500000,:'payers','{}')`, { op: uuid(8), prior, b, payers: JSON.stringify([{ user_id: a, owed_cents: 200000, charged_cents: 200000 }, { user_id: p3, owed_cents: 200000, charged_cents: 150000 }]) }, true);
    settle(); expect(settle()).toMatchObject({ success: true, idempotent: true, pending_total_cents: 50000 });
    for (const u of [a, b]) expect(json(`select public.process_ledger_entry(:'u',1500000,'bet','debit',:'g')`, { u, g }, true).success).toBe(true);

    // 2. Checkpoint 7 por el cliente real de SupabaseService.
    const s = snapshot();
    expect(await SupabaseService.saveRecoveryCheckpoint({ gameId: g, roomId: 'original', checkpointVersion: 7, stateHash: hash(s), privateState: s, rosterUserIds: [a, b, p3] })).toEqual({ success: true });
    const [base] = rows('game_recovery_checkpoints');
    expect(base).toMatchObject({ checkpoint_version: 7, private_state: s, state_hash: hash(s) });
    const before = money();
    expect(before.ledger).toHaveLength(11);
    expect(before.pique_banda_debts[0]).toMatchObject({ payer_id: p3, creditor_id: b, pending_cents: 50000 });
    expect(json(`select jsonb_agg(balance_cents order by user_id) from public.wallets where user_id in (:'a',:'b',:'c')`, { a, b, c: p3 })).toEqual([8_300_000, 8_850_000, 0]);
    console.log('ANTES', JSON.stringify(audit(before)));
    // Copia del estado justo tras la caída del proceso original, para la sonda del arranque de producción.
    sql(`create database recovery_gate_probe template postgres`);

    // 3. Caída del proceso original: no queda sala; solo el checkpoint durable.
    // 4. Incidente: las mismas RPC que usa el ciclo de reemplazo (sin el gate financiero).
    const owner = randomUUID();
    const opened = await SupabaseService.createRecoveryIncident({ gameId: g, roomId: 'original', detectedAt: new Date(), causeCode: 'process_restart' });
    expect(opened.success).toBe(true);
    const claim = await SupabaseService.claimRecoveryIncident({ gameId: g, ownerId: owner });
    expect(claim).toMatchObject({ claimed: true });
    const fence = claim.fence!;

    let expectedAfterPaso: ReturnType<MesaRoom['createRecoverySnapshot']>;
    let expectedAfterDiscard: typeof expectedAfterPaso;
    const cards = ['07-E', '01-O'];
    const kept = HAND_A.split(',').filter(c => !cards.includes(c));
    const serverB = await boot({ initializeGameServer: srv => { srv.define('mesa', MesaRoom); } }, 25691);
    let roomId = '';
    try {
      const room = await serverB.createRoom<MesaRoom>('mesa', { recovery: base.private_state, recoveryContext: { ownerId: owner, fence, checkpointVersion: 7 } });
      roomId = room.roomId;
      expect(await SupabaseService.saveRecoveredRoomMapping({ gameId: g, originalRoomId: 'original', recoveredRoomId: roomId, ownerId: owner, fence })).toEqual({ success: true });
      expect(room.recoveryLocked).toBe(true);
      expect(room.financialReviewLocked).toBe(false);

      // 5. Reingreso de los tres jugadores por identidad (token verificado + userId del roster).
      const tokA = issueToken(a), tokB = issueToken(b), tokC = issueToken(p3);
      await expect(serverB.connectTo(room, { userId: a, accessToken: tokB })).rejects.toThrow();
      await expect(serverB.connectTo(room, { userId: admin, accessToken: issueToken(admin) })).rejects.toThrow();
      const A = await serverB.connectTo(room, { userId: a, accessToken: tokA }); const inA = listen(A);
      const B = await serverB.connectTo(room, { userId: b, accessToken: tokB }); const inB = listen(B);
      expect(room.recoveryLocked).toBe(true);
      const C = await serverB.connectTo(room, { userId: p3, accessToken: tokC }); const inC = listen(C);
      await vi.waitFor(() => expect(room.recoveryLocked).toBe(false));
      const [r] = rows('game_recovery_roster_checkpoints');
      expect(r).toMatchObject({ game_id: g, room_id: roomId, owner_id: owner, fence, checkpoint_version: 8, base_version: 7, base_state_hash: base.state_hash });
      expect(hash(r.private_state)).toBe(r.state_hash);
      expect(r.private_state.players.map((p: { sessionId: string }) => p.sessionId)).toEqual([A.sessionId, B.sessionId, C.sessionId]);
      expect(rows('game_recovery_incidents')[0]).toMatchObject({ status: 'resumed', resolution_reason: 'roster_rejoined' });
      // Los mensajes de onJoin llegan antes de registrar oyentes: el cliente pide resincronización.
      for (const c of [A, B, C]) c.send('request-resync');
      await vi.waitFor(() => {
        expect(inA).toContainEqual({ type: 'private-cards', data: HAND_A.split(',') });
        expect(inB).toContainEqual({ type: 'private-cards', data: HAND_B.split(',') });
      });
      // P3 está retirado sin cartas: no recibe mano propia ni ajena.
      expect(inC.filter(m => m.type === 'private-cards' && (m.data as string[]).length > 0)).toEqual([]);
      for (const [inbox, own] of [[inA, HAND_A], [inB, HAND_B], [inC, '']] as const) {
        const foreign = [...HAND_A.split(','), ...HAND_B.split(',')].filter(c => !own.split(',').includes(c));
        for (const card of foreign) expect(JSON.stringify(inbox)).not.toContain(card);
      }

      // Turno durable 9: P1 dice paso por su transporte.
      expect(room.state.turnPlayerId).toBe(A.sessionId);
      A.send('action', { action: 'paso' });
      await vi.waitFor(() => expect(rows('game_recovery_turn_checkpoints')).toHaveLength(1));
      const [n] = rows('game_recovery_turn_checkpoints');
      expect(n).toMatchObject({ game_id: g, room_id: roomId, owner_id: owner, fence, base_version: 8, checkpoint_version: 9, base_state_hash: r.state_hash, roster_user_ids: [a, b, p3] });
      expect(n.state_hash).toBe(hash(n.private_state));
      expect(n.private_state).toEqual(JSON.parse(JSON.stringify(room['createRecoverySnapshot']())));
      expect(n.private_state.gameState).toMatchObject({ turnPlayerId: B.sessionId, phase: 'APUESTA_4_CARTAS', pot: 2_000_000, piquePot: 1_000_000 });
      expect(recoveryCalls(['verify_game_recovery_financials', 'record_recovery_roster_checkpoint', 'resolve_game_recovery_incident', 'renew_resumed_game_lease', 'record_recovery_next_turn']))
        .toEqual(['verify_game_recovery_financials', 'record_recovery_roster_checkpoint', 'resolve_game_recovery_incident', 'renew_resumed_game_lease', 'record_recovery_next_turn']);
      expect(money()).toEqual(before);

      // Oráculo: MesaRoom aplica paso de P2 y el descarte de P1 sin persistir nada.
      const controlOnly = vi.spyOn(room, 'recordCompletedRecoveryTurn').mockResolvedValue(undefined);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1700000000123);
      try {
        await handlePlayerAction(room, { sessionId: B.sessionId, send: () => {} } as never, { action: 'paso' });
        expectedAfterPaso = JSON.parse(JSON.stringify(room['createRecoverySnapshot']()));
        await handlePlayerAction(room, { sessionId: A.sessionId, send: () => {} } as never, { action: 'discard', droppedCards: cards });
        expectedAfterDiscard = JSON.parse(JSON.stringify(room['createRecoverySnapshot']()));
      } finally { clock.mockRestore(); controlOnly.mockRestore(); }
      room.clearTurnTimer();
      expect(rows('game_recovery_turn_checkpoints')).toEqual([n]);
    } finally {
      // 6. Caída del proceso que alojaba la sala reanudada.
      await serverB.cleanup();
    }
    expect(money()).toEqual(before);
    const turn9 = rows('game_recovery_turn_checkpoints')[0];

    // Sucesor: la revisión del lease vencido y la elección de un único proceso.
    sql(`update public.game_recovery_incidents set recovery_claim_expires_at=now(), recovered_room_lease_expires_at=now() where game_id=:'g'`, { g });
    expect(json(`select public.reserve_expired_resumed_reviews(:'id')`, { id: randomUUID() }, true)).toBe(1);
    const tickets = new Map([['ticket-a', a], ['ticket-b', b], ['ticket-c', p3]]);
    class WitnessRoom extends Room {
      currentGameId = g; clientMap = new Map<string, Client>(); seats = new Map<string, { connected: boolean; supabaseUserId: string }>();
      onCreate() { this.autoDispose = false; }
      onAuth(_client: Client, opts: { ticket: string }) { const u = tickets.get(opts.ticket); if (!u) throw new Error('No registrado'); tickets.delete(opts.ticket); return u; }
      onJoin(client: Client, _opts: unknown, auth: string) { this.clientMap.set(client.sessionId, client); this.seats.set(client.sessionId, { connected: true, supabaseUserId: auth }); }
      onLeave(client: Client) { this.clientMap.delete(client.sessionId); this.seats.delete(client.sessionId); }
    }
    const serverC = await boot({ initializeGameServer: srv => { srv.define('witness', WitnessRoom); } }, 25692);
    const services: InstanceType<typeof CrashRecoveryService>[] = [];
    const service = () => { const x = new CrashRecoveryService(); services.push(x); return x; };
    try {
      const lobby = await serverC.createRoom<WitnessRoom>('witness');
      const sockets = [];
      for (const ticket of ['ticket-a', 'ticket-b', 'ticket-c']) sockets.push(await serverC.connectTo(lobby, { ticket }));
      const connection = { roomId: lobby.roomId, currentGameId: g, clients: lobby.clients, clientMap: lobby.clientMap, state: { players: lobby.seats } };
      const actorClient = lobby.clientMap.get(sockets[1].sessionId)!;
      const first = service(), second = service();
      const request = { gameId: g, checkpointVersion: 9, sourceFence: fence, roomId: lobby.roomId };
      const ack = await first.prepareRecoverySuccessor(request);
      expect(ack).toMatchObject({ fence: fence + 1, checkpointVersion: 9, stateHash: turn9.state_hash, privateState: turn9.private_state });
      expect(await second.prepareRecoverySuccessor({ ...request, roomId: 'sucesor-b' })).toBeNull();
      if (!ack) throw new Error('Sin sucesor');
      const opCheck = randomUUID();
      expect(await first.acceptConnectedSuccessorCheck(ack, connection, actorClient, opCheck)).toBe(true);
      expect(rows('game_recovery_successor_checks')).toHaveLength(1);
      first.stop();
      await serverC.cleanup();

      // Arranque tras otra caída: materializa la captura 10 (P1 al descarte).
      const expire = () => sql(`update public.game_recovery_successors set expires_at=clock_timestamp() where game_id=:'g'`, { g });
      expire();
      const reboot = service();
      expect(await reboot.start()).toEqual({});
      const capture = await reboot.loadSuccessorDiscard({ ...request, roomId: 'reboot-1' });
      if (!capture) throw new Error('Sin captura 10');
      expect(capture).toMatchObject({ checkpointVersion: 10, operationId: opCheck, baseStateHash: ack.stateHash });
      const ms = Number(sql(`select floor(extract(epoch FROM accepted_at)*1000) from public.game_recovery_successor_checks where game_id=:'g'`, { g }));
      for (const e of expectedAfterPaso!.runtime.currentTimeline.slice(-2)) (e as { time: number }).time = ms;
      expect(capture.privateState).toEqual(expectedAfterPaso!);
      reboot.stop(); expire();
      expect(money()).toEqual(before);

      // 7. Primer descarte recuperado con tres transportes, acuse perdido y reintento.
      const actorService = service(), nextService = service();
      const release = Promise.withResolvers<void>(), durable = Promise.withResolvers<void>();
      const apply = actorService.applyRecoveredDiscard.bind(actorService);
      let hold = true;
      vi.spyOn(actorService, 'applyRecoveredDiscard').mockImplementation(async cmd => {
        const accepted = await apply(cmd);
        if (accepted && hold) { hold = false; durable.resolve(); await release.promise; }
        return accepted;
      });
      const serverD = await boot({ initializeGameServer: srv => {
        srv.define('private-discard', createRecoveredDiscardRoom(actorService, request));
        srv.define('private-reboot', createRecoveredDiscardRoom(nextService, request));
      } }, 25693);
      try {
        const rr = await serverD.createRoom('private-discard');
        const enter = async (room: typeof rr, id: string) => { const c = await serverD.connectTo(room, { accessToken: issueToken(id), userId: id }); return { c, inbox: listen(c) }; };
        await expect(serverD.connectTo(rr, { accessToken: issueToken(admin), userId: admin })).rejects.toThrow();
        await expect(serverD.connectTo(rr, { accessToken: issueToken(b), userId: a })).rejects.toThrow();
        const A = await enter(rr, a), B = await enter(rr, b), C = await enter(rr, p3);
        const op = randomUUID(), cmd = { operationId: op, cards };
        B.c.send('discard', cmd);
        await vi.waitFor(() => expect(B.inbox).toContainEqual({ type: 'discard-result', data: { accepted: false } }));
        A.c.send('discard', cmd); await durable.promise;
        expect(rows('game_recovery_discard_actions')).toHaveLength(1);
        // El COMMIT ya ocurrió; el cliente pierde el acuse y el proceso cae.
        await A.c.leave(); release.resolve(); actorService.stop(); expire();
        expect(A.inbox.some(m => m.type === 'discard-result')).toBe(false);

        const rr2 = await serverD.createRoom('private-reboot');
        const X = await enter(rr2, a), Y = await enter(rr2, b), Z = await enter(rr2, p3);
        expect(X.c.sessionId).not.toBe(A.c.sessionId);
        for (const [client, hand] of [[X, kept], [Y, HAND_B.split(',')], [Z, []]] as const) {
          client.c.send('request-resync');
          await vi.waitFor(() => expect(client.inbox).toContainEqual({ type: 'private-cards', data: hand }));
        }
        X.c.send('discard', cmd);
        await vi.waitFor(() => expect(X.inbox).toContainEqual({ type: 'discard-result', data: { accepted: true, operationId: op } }));
        expect(rows('game_recovery_discard_actions')).toHaveLength(1);
        const post = await nextService.loadSuccessorDiscard({ ...request, roomId: rr2.roomId });
        expect(post).toMatchObject({ checkpointVersion: 11, discardOperationId: op });
        for (const e of expectedAfterDiscard!.runtime.currentTimeline.slice(-3, -1)) (e as { time: number }).time = ms;
        (expectedAfterDiscard!.runtime.currentTimeline.at(-1) as { time: number }).time = Number(sql(`select floor(extract(epoch from accepted_at)*1000) from public.game_recovery_discard_actions`));
        expect(post?.privateState).toEqual(expectedAfterDiscard!);
        for (const other of [B, C, Y, Z]) expect(JSON.stringify(other.inbox)).not.toMatch(/04-O|05-B|07-E|01-O/);
      } finally { release.resolve(); await serverD.cleanup(); }
    } finally { for (const x of services) x.stop(); }

    // 8. Finanzas idénticas antes y después.
    const after = money();
    expect(after).toEqual(before);
    expect(rows('game_recovery_checkpoints')).toEqual([base]);
    // Admin Blindness: un admin autenticado no lee el estado privado.
    for (const table of ['game_recovery_checkpoints', 'game_recovery_roster_checkpoints', 'game_recovery_turn_checkpoints', 'game_recovery_discards']) {
      let seen: string;
      try {
        seen = sql(`set role authenticated; select set_config('request.jwt.claims',:'c',false) is null; select count(*) from public.${table}`, { c: JSON.stringify({ sub: admin, role: 'authenticated' }) }).split('\n').at(-1)!;
      } catch (error) {
        seen = /permission denied/.test(String((error as { stderr?: unknown }).stderr)) ? 'denegado' : String(error);
      }
      expect(['0', 'denegado'], table).toContain(seen);
    }
    console.log('DESPUÉS', JSON.stringify(audit(after)));

    // Sonda: el arranque de producción sobre el estado tras la caída abre el
    // incidente y cierra en revisión manual (financialStateAllowsRecovery sigue deshabilitado).
    process.env.PGDATABASE = 'recovery_gate_probe';
    try {
      const probeBefore = money();
      const prod = new CrashRecoveryService();
      try { expect(await prod.start()).toEqual({}); } finally { prod.stop(); }
      await vi.waitFor(() => expect(rows('game_recovery_incidents')).toEqual([expect.objectContaining({ game_id: g, cause_code: 'process_restart', status: 'manual_review' })]));
      expect(money()).toEqual(probeBefore);
      expect(rows('game_recovery_roster_checkpoints')).toEqual([]);
    } finally { process.env.PGDATABASE = 'postgres'; }
    expect(unexpected).toEqual([]);
    console.log('VERIFICADO: caída, incidente, reingreso por identidad, descarte con acuse perdido y reintento único; ledger y wallets idénticos');
  }, 120_000);
});
