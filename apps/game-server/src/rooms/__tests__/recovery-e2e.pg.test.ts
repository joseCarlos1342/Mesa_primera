/**
 * E2E local de la recuperación tras una caída. Solo se ejecuta con
 * RECOVERY_E2E=1, mediante `supabase/rehearsal/recovery_e2e.py`, que arranca
 * PostgreSQL aislado con el esquema y las migraciones del repositorio.
 *
 * Reales: PostgreSQL, todas las RPC y tablas del ledger y de recuperación,
 * MesaRoom, RecoveredDiscardRoom, CrashRecoveryService, SupabaseService y los
 * transportes WebSocket de Colyseus de hasta siete jugadores.
 * Sustituidos: el `fetch` de supabase-js (PostgREST se traduce a psql sobre la
 * misma base), Supabase Auth (`/auth/v1/user` resuelve tokens opacos emitidos
 * por la prueba) y Redis (sustituido por un doble en memoria).
 */
import { describe, it, expect, vi, onTestFinished, beforeAll, afterAll } from 'vitest';
import { boot } from '@colyseus/testing';
import { Room, type Client } from 'colyseus';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { stableJson } from '../../services/RecoveryPolicy';
import { MesaRoom } from '../MesaRoom';
import { handlePlayerAction } from '../commands/PlayerActionCommand';
import { handleDeclararJuego, handleDismissReveal, handleDismissShowdown, handleJuegoValidationResponse, handleLlevoJuego, handlePasoJuegoResponse, handleShowMuck } from '../commands/ShowdownCommand';
import { createDeck } from '../core/DeckManager';
import { GameState, Player } from '../../schemas/GameState';
import { SupabaseService } from '../../services/SupabaseService';
import { AlertService } from '../../services/AlertService';
import { LiveKitModerationService } from '../../services/LiveKitModerationService';
import { handleConnectionJoin, handleConnectionLeave } from '../core/ConnectionManager';
import { registerDeal } from '../core/DealParticipants';
import { handleAbandon, handleRequestResync } from '../commands/RoomLifecycleCommand';
import { handleAdminBan, handleAdminKick } from '../commands/AdminCommand';
import { handleTransfer } from '../commands/TransferCommand';
import { handleWalletCreditMessage, setWalletCursor, syncAllSeatedWallets, syncPlayerWallet } from '../core/WalletSync';
import { registerTableSeat } from '../core/TableSeats';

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
let loseResumeResponse = false;
let loseFinishResponse = false;
let awardResponse: ((args: Record<string, unknown>, execute: () => Response) => Promise<Response>) | undefined;
let ledgerResponse: typeof awardResponse;
let transferResponse: typeof awardResponse;
let ledgerQueryResponse: ((userId: string, afterSequence: number, execute: () => Response) => Promise<Response>) | undefined;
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
    const execute = () => Response.json(invoke(name, args));
    if (name === 'write_recovered_game' && args.p_operation === 'finish' && loseFinishResponse) {
      loseFinishResponse = false;
      execute();
      throw new TypeError('Sin respuesta del cierre');
    }
    if (name === 'resume_verified_game' && loseResumeResponse) {
      loseResumeResponse = false;
      execute(); // PostgreSQL confirmó el roster, se pierde solo el acuse HTTP.
      throw new TypeError('Sin respuesta de la activación');
    }
    const respond = name === 'award_pot'
      ? awardResponse
      : name === 'process_ledger_entry'
        ? ledgerResponse
        : name === 'transfer_from_table'
          ? transferResponse
          : undefined;
    return respond ? respond(args, execute) : execute();
  }
  if (route === 'PATCH /rest/v1/games') {
    const id = u.searchParams.get('id') ?? '';
    assert.match(id, /^eq\.[0-9a-f-]{36}$/);
    assert.equal(u.searchParams.get('status'), 'in.(in_progress,finished)');
    assert.equal(u.searchParams.get('select'), 'id,status');
    assert.deepEqual(await req.json(), { status: 'finished' });
    const closed = json(`with changed as (
      update public.games set status='finished' where id=:'game' and status in ('in_progress','finished')
      returning id,status
    ) select coalesce(jsonb_agg(to_jsonb(changed)), '[]') from changed`, { game: id.slice(3) }, true);
    return Response.json(req.headers.get('accept')?.includes('object') ? closed[0] : closed);
  }
  if (route === 'GET /rest/v1/player_transfers') {
    assert.equal(u.searchParams.get('select'), 'operation_id');
    const vars: Record<string, string> = {};
    for (const key of ['operation_id','origin','room_id','sender_id','recipient_id','amount_cents']) {
      const filter = u.searchParams.get(key) ?? '';
      assert.ok(filter.startsWith('eq.'));
      vars[key] = filter.slice(3);
    }
    const rows = json(`select coalesce(jsonb_agg(jsonb_build_object('operation_id', operation_id)), '[]')
      from public.player_transfers where operation_id=:'operation_id' and origin=:'origin'
        and room_id=:'room_id' and sender_id=:'sender_id' and recipient_id=:'recipient_id'
        and amount_cents=:'amount_cents'`, vars, true);
    return Response.json(rows);
  }
  if (route === 'GET /rest/v1/ledger') {
    const uid = u.searchParams.get('user_id') ?? ''; assert.match(uid, /^eq\.[0-9a-f-]{36}$/);
    const userId = uid.slice(3);
    const seqParam = u.searchParams.get('sequence');
    const afterSeq = seqParam ? Number(seqParam.replace(/^gt\./, '')) : -1;
    const typeParam = u.searchParams.get('type');
    const types = typeParam ? typeParam.replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean) : null;
    types?.forEach(tName => assert.match(tName, /^[a-z_]+$/));
    const statusParam = u.searchParams.get('status');
    const statusVal = statusParam ? statusParam.replace(/^eq\./, '') : null;
    const desc = (u.searchParams.get('order') ?? '').includes('.desc');
    const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit') ?? 100)));
    const execute = () => {
      const vars: Record<string, string> = { uid: userId };
      const where = [`user_id = :'uid'`];
      if (seqParam) { vars.seq = String(afterSeq); where.push(`sequence > :'seq'::bigint`); }
      if (types) { vars.types = '{' + types.join(',') + '}'; where.push(`type = any(:'types'::text[])`); }
      if (statusVal) { vars.st = statusVal; where.push(`status = :'st'`); }
      const rowsData = json(`select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
        select sequence, type, direction, amount_cents, balance_after_cents
        from public.ledger where ${where.join(' and ')}
        order by sequence ${desc ? 'desc' : 'asc'} limit ${limit}
      ) x`, vars, true);
      if ((req.headers.get('accept') ?? '').includes('vnd.pgrst.object+json')) {
        return rowsData.length === 1 ? Response.json(rowsData[0]) : Response.json({ code: 'PGRST116' }, { status: 406 });
      }
      return Response.json(rowsData);
    };
    return (seqParam && ledgerQueryResponse) ? ledgerQueryResponse(userId, afterSeq, execute) : execute();
  }
  if (route === 'GET /rest/v1/wallets') {
    const uid = u.searchParams.get('user_id') ?? ''; assert.match(uid, /^eq\.[0-9a-f-]{36}$/);
    const row = sql(`select to_jsonb(x) from (select balance_cents from public.wallets where user_id=:'uid') x`, { uid: uid.slice(3) }, true);
    if ((req.headers.get('accept') ?? '').includes('vnd.pgrst.object+json')) {
      return row ? Response.json(JSON.parse(row)) : Response.json({ code: 'PGRST116' }, { status: 406 });
    }
    return Response.json(row ? [JSON.parse(row)] : []);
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

describe.skipIf(!enabled)('QA Lote 8 (sala y PostgreSQL real)', () => {
  beforeAll(() => {
    assert.match(process.env.PGHOST ?? '', /mesa-recovery-e2e-/);
    sql('create database qa_settlement template postgres');
    process.env.PGDATABASE = 'qa_settlement';
  });
  afterAll(() => { process.env.PGDATABASE = 'postgres'; calls.length = 0; });
  const initial = 1_000_000;
  const balance = (user: string): number => Number(sql(`select balance_cents from public.wallets where user_id=:'user'`, { user }));
  const ledger = (game: string) => json(`select coalesce(jsonb_agg(to_jsonb(l) order by id),'[]')
    from public.ledger l where game_id=:'game'`, { game });
  const inventory = (room: MesaRoom) => expect([
    ...room.deck, ...(room.state.bottomCard ? [room.state.bottomCard] : []), ...room.getPlayers().flatMap(p => p.cards.split(',').filter(Boolean)),
  ].sort()).toEqual(createDeck().sort());

  async function setup(main: number[], pique: number[] = [], shortStacks: boolean | number[] = false) {
    assert.match(process.env.PGHOST ?? '', /mesa-recovery-e2e-/);
    assert.equal(sql(`select inet_server_addr() is null and current_setting('listen_addresses')=''`), 't');
    const game = randomUUID(), table = randomUUID();
    const users = main.map(() => randomUUID());
    const userArray = pgArray(users);
    const short = (i: number) => typeof shortStacks === 'boolean' ? shortStacks && i < 2 : shortStacks.includes(i);
    const opening = main.map((amount, i) => short(i) ? amount + (pique[i] ?? 0) : initial);
    sql(`insert into public.tables(id,name,game_type,table_category,max_players) values(:'t','QA25','primera','custom',7);
      insert into public.games(id,table_id,status) values(:'g',:'t','in_progress');
      insert into auth.users(id,email) select u,u::text||'@test.invalid' from unnest(:'users'::uuid[]) u;
      insert into public.profiles(id,username) select u,u::text from unnest(:'users'::uuid[]) u on conflict(id) do nothing`,
    { t: table, g: game, users: userArray });
    const deposits: { success: boolean }[] = json(`select jsonb_agg(public.process_ledger_entry(
      p_user_id => u, p_amount_cents => cents, p_type => 'deposit', p_direction => 'credit'))
      from unnest(:'users'::uuid[], :'amounts'::integer[]) as seed(u,cents)`,
    { users: userArray, amounts: pgArray(opening) }, true);
    expect(deposits.map(d => d.success)).toEqual(users.map(() => true));
    const room = new MesaRoom();
    room.setState(new GameState());
    room.roomId = game;
    room.currentGameId = game;
    room.state.phase = 'GUERRA';
    const hands = ['1-O,5-O,6-O,7-O', '1-C,2-C,3-C,4-C', '1-E,2-E,3-E,4-E', '2-O,3-O,4-B,5-B'];
    const undealt = createDeck().filter(card => !hands.some(hand => hand.split(',').includes(card)));
    while (hands.length < main.length) hands.push(undealt.splice(0, 4).join(','));
    const players: Player[] = [];
    for (const [i, mainBet] of main.entries()) {
      const user = users[i];
      for (const [phase, amount] of [['GUERRA', mainBet], ['PIQUE', pique[i] ?? 0]] as const) {
        if (amount > 0) expect(await SupabaseService.recordBet(user, amount, game, table,
          { phase, operationId: `qa25-${phase}-${game}-${user}` })).toMatchObject({ success: true });
      }
      const p = Object.assign(new Player(), {
        id: `seat-${i}`, nickname: `QA ${i}`, supabaseUserId: user, connected: true, turnOrder: i + 1,
        chips: opening[i] - mainBet - (pique[i] ?? 0), totalMainBet: mainBet,
        isAllIn: short(i),
      });
      players.push(p);
      room.state.players.set(p.id, p);
      room.seatOrder.push(p.id);
      room.setPlayerCards(p.id, hands[i]);
      if (pique[i]) {
        room.piqueStaked.set(p.id, pique[i]);
        room.piqueContributions.set(p.id, pique[i]);
      }
    }
    room.state.dealerId = room.state.activeManoId = room.state.turnPlayerId = players[0].id;
    room.state.pot = main.reduce((a, b) => a + b, 0);
    room.state.piquePot = pique.reduce((a, b) => a + b, 0);
    const dealt = players.flatMap(p => p.cards.split(','));
    room.deck = createDeck().filter(card => !dealt.includes(card));
    // El replay y las estadísticas no son recibos; observamos cuándo se publican.
    const replay = vi.spyOn(SupabaseService, 'saveReplay').mockResolvedValue(undefined);
    const stats = vi.spyOn(SupabaseService, 'updatePlayerStats').mockResolvedValue(undefined);
    vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
    vi.spyOn(room, 'metadata', 'get').mockReturnValue(undefined);
    vi.spyOn(room, 'updateLobbyMetadata').mockImplementation(() => {});
    const dismiss = () => handleDismissShowdown(room, { sessionId: players[0].id } as Client);
    const showMuck = (action: 'show' | 'hide') => handleShowMuck(room, { sessionId: players[0].id } as Client, { action });
    const wallets = (): number[] => json(`select jsonb_agg(w.balance_cents order by roster.pos)
      from unnest(:'users'::uuid[]) with ordinality roster(id,pos)
      left join public.wallets w on w.user_id=roster.id`, { users: userArray });
    const chips = () => players.map(p => p.chips);
    return { room, players, game, opening, replay, stats, dismiss, showMuck, wallets, chips };
  }

  it('E-008 automático publica una única mesa, exige el roster y acepta solo apuestas del dueño vigente', async () => {
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const { matchMaker } = await import('colyseus');
    const db = process.env.PGDATABASE;
    sql('create database automatic_recovery template postgres');
    process.env.PGDATABASE = 'automatic_recovery';
    const { room, players, game, wallets } = await setup([100_000, 100_000, 100_000]);
    const users = players.map(p => p.supabaseUserId);
    room.state.phase = 'GUERRA_JUEGO';
    players.forEach(player => { player.declaredJuego = true; });
    room.recoveryRosterUserIds = users;
    room['recoveryGameSessionReady'] = true;
    const server = await boot({ initializeGameServer: srv => { srv.define('mesa', MesaRoom); } }, 25694);
    const service = new CrashRecoveryService();
    const competitor = new CrashRecoveryService();
    const successor = new CrashRecoveryService();
    try {
      expect(await room.persistRecoveryCheckpoint()).toBe(true);
      expect(rows("game_recovery_authority")).toMatchObject([{financial_digest: expect.any(String)}]);
      const [saved] = await SupabaseService.loadPendingRecoveryCheckpoints();
      expect((await import("../core/RecoverySnapshot")).isRecoverySnapshotV1(saved.privateState)).toBe(true);
      const mapping = await service.start();
      expect(rows("game_recovery_incidents")).toMatchObject([{resolution_reason:null}]);
      expect(mapping[game]).toBeTruthy();
      expect(await competitor.start()).toEqual({});
      const recovered = matchMaker.getLocalRoomById(mapping[game]) as MesaRoom;
      expect(recovered.recoveryLocked).toBe(true);
      await expect(server.connectTo(recovered, { userId: users[0], accessToken: issueToken(users[1]) })).rejects.toThrow();
      const join = (userId: string) => server.connectTo(recovered, { userId, accessToken: issueToken(userId) });
      const first = await join(users[0]);
      const inbox = listen(first);
      const second = await join(users[1]);
      listen(second);
      expect(recovered.recoveryLocked).toBe(true);
      loseResumeResponse = true;
      listen(await join(users[2]));
      await vi.waitFor(() => expect(recovered.recoveryLocked).toBe(false));
      expect(calls.filter(c => c.name === 'resume_verified_game' && c.args.p_game_id === game)).toHaveLength(2);
      expect(rows('game_recovery_roster_checkpoints')).toHaveLength(1);
      expect(await SupabaseService.renewRecoveredRoomMappingLease({
        gameId: game, originalRoomId: game, recoveredRoomId: recovered.roomId,
        ownerId: recovered.recoveryWriter!.ownerId, fence: recovered.recoveryWriter!.fence,
      })).toEqual({ renewed: false, inactive: true });
      expect(recovered.state.turnPlayerId).toBe(first.sessionId);
      first.send('request-resync');
      await vi.waitFor(() => expect(inbox).toContainEqual({type:'private-cards',data:players[0].cards.split(',')}));
      expect(inbox.filter(m => m.type==='private-cards').every(m => stableJson(m.data)===stableJson(players[0].cards.split(',')))).toBe(true);
      expect(await SupabaseService.recordBet(users[0], 20_000, game, undefined, {
        phase: 'GUERRA_JUEGO', operationId: randomUUID(), roomId: game,
      })).toMatchObject({ success: false });
      expect(wallets()).toEqual([900_000,900_000,900_000]);
      await handlePlayerAction(recovered, { sessionId: first.sessionId } as Client, { action: 'voy', amount: 20_000 });
      expect(wallets()).toEqual([880_000,900_000,900_000]);
      expect(recovered.state.pot).toBe(320_000);
      expect(ledger(game)).toHaveLength(4);
      const writer = recovered.recoveryWriter!;
      expect(writer.fence).toBe(1);
      expect(await SupabaseService.expireVerifiedGame(saved)).toBe('resumed');
      expect(await recovered['recoveryCheckpointQueue']).toBe(true);
      expect(rows("game_recovery_authority")).toMatchObject([{financial_digest: expect.any(String)}]);
      // El proceso anterior sigue vivo pero pierde ambos permisos. Desde el
      // último turno guardado, otro proceso recupera el mismo juego.
      service.stop();
      competitor.stop();
      sql(`update public.game_recovery_incidents set recovery_claim_expires_at=now()-interval '1 second',
        recovered_room_lease_expires_at=now()-interval '1 second' where game_id=:'g'`, {g:game});
      const secondMap = await successor.start();
      expect(secondMap[game]).toBeTruthy();
      const next = matchMaker.getLocalRoomById(secondMap[game]) as MesaRoom;
      expect(next.roomId).not.toEqual(recovered.roomId);
      const clients = [];
      for (const userId of users) {
        const c = await server.connectTo(next, { userId, accessToken: issueToken(userId) });
        listen(c);
        clients.push(c);
      }
      await vi.waitFor(() => expect(next.recoveryLocked).toBe(false));
      expect(next.state.turnPlayerId).toBe(clients[1].sessionId);
      expect(next.recoveryWriter?.fence).toBe(2);
      const closingWriter = next.recoveryWriter!;
      loseFinishResponse = true;
      expect(await SupabaseService.recordBet(users[1], 20_000, game, undefined, {
        phase: 'GUERRA_JUEGO', operationId: randomUUID(), recoveryWriter: writer,
      })).toMatchObject({success:false});
      expect(await SupabaseService.finishGameSession(game, writer)).toBe(false);
      expect(ledger(game)).toHaveLength(4);
      for (const c of clients.slice(1)) {
        await handlePlayerAction(next, next.clientMap.get(c.sessionId)!, { action: 'igualar' });
      }
      await vi.waitFor(() => expect(next.state.players.get(clients[0].sessionId)?.chips).toBe(1_228_000));
      handleDismissShowdown(next, next.clientMap.get(clients[0].sessionId)!);
      next.clock.currentTime -= 3_001;
      next.clock.tick();
      await vi.waitFor(() => expect(next.state.phase).toBe('LOBBY'), {timeout:6000});
      expect(wallets()).toEqual([1_228_000,880_000,880_000]);
      expect(rows('games')).toMatchObject([{status:'finished'}]);
      expect(ledger(game).filter((x: {type: string}) => x.type==='win')).toHaveLength(1);
      expect(await SupabaseService.loadPendingRecoveryCheckpoints()).toEqual([]);
      expect(loseFinishResponse).toBe(false);
      expect(await SupabaseService.finishGameSession(game,closingWriter)).toBe(true);
      expect(await SupabaseService.finishGameSession(game,writer)).toBe(false);
      expect(await SupabaseService.finishGameSession(game,{...closingWriter,roomId:'otra'})).toBe(false);
      expect(await SupabaseService.finishGameSession(game,{...closingWriter,ownerId:randomUUID()})).toBe(false);
      expect(await SupabaseService.renewVerifiedGame(game,closingWriter,new AbortController().signal)).toBe(false);
    } finally {
      loseFinishResponse = false;
      loseResumeResponse = false;
      successor.stop();
      service.stop();
      competitor.stop();
      await server.shutdown();
      process.env.PGDATABASE = db;
      vi.restoreAllMocks();
    }
  }, 30_000);

  it('E-008 mesa llena permite volver por identidad tras otra caída durante la espera de siete jugadores', async () => {
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const { matchMaker } = await import('colyseus');
    const db = process.env.PGDATABASE;
    sql('create database full_roster template postgres');
    process.env.PGDATABASE = 'full_roster';
    const { room, players, game, wallets } = await setup(Array(7).fill(100_000));
    const users = players.map(player => player.supabaseUserId);
    room.state.phase = 'GUERRA_JUEGO';
    players.forEach(player => { player.declaredJuego = true; });
    room.recoveryRosterUserIds = users;
    room['recoveryGameSessionReady'] = true;
    const service = new CrashRecoveryService();
    const server = await boot({ initializeGameServer: srv => { srv.define('mesa', MesaRoom, { requireRecoveryClaim: true }); } }, 25697);
    try {
      expect(await room.persistRecoveryCheckpoint()).toBe(true);
      const mapping = await service.start();
      const restored = matchMaker.getLocalRoomById(mapping[game]) as MesaRoom;
      const join = async (userId: string) => {
        const client = await server.connectTo(restored, { userId, accessToken: issueToken(userId), returnOnly: true });
        const inbox = listen(client);
        client.send('request-resync');
        const hand = players[users.indexOf(userId)].cards.split(',');
        await vi.waitFor(() => expect(inbox).toContainEqual({ type: 'private-cards', data: hand }));
        expect(inbox.filter(message => message.type === 'private-cards').every(message => stableJson(message.data) === stableJson(hand))).toBe(true);
        return client;
      };
      const first = await join(users[0]);
      first.reconnection.enabled = false;
      await first.leave(false);
      await vi.waitFor(() => expect(restored.state.players.get(first.sessionId)?.connected).toBe(false));
      const others = await Promise.all(users.slice(1).reverse().map(join));
      expect(restored.state.recoveryLocked).toBe(true);
      expect(ledger(game)).toHaveLength(7);
      expect(rows('game_recovery_roster_checkpoints')).toHaveLength(0);
      const replacement = await join(users[0]);
      await vi.waitFor(() => expect(restored.state.recoveryLocked).toBe(false));
      const clients = [replacement, ...others.reverse()];
      expect(restored.state.players.size).toBe(7);
      expect(restored.clientMap.size).toBe(7);
      expect(restored.state.players.has(first.sessionId)).toBe(false);
      expect(restored.seatOrder).toEqual(clients.map(client => client.sessionId));
      expect(restored.state.turnPlayerId).toBe(replacement.sessionId);
      expect(rows('game_recovery_roster_checkpoints')).toHaveLength(1);
      inventory(restored);
      replacement.send('action', { action: 'voy', amount: 20_000 });
      await vi.waitFor(() => expect(restored.state.turnPlayerId).toBe(clients[1].sessionId));
      expect(restored.state.pot).toBe(720_000);
      expect(wallets()).toEqual([880_000, ...Array(6).fill(900_000)]);
      expect(ledger(game)).toHaveLength(8);
      expect(restored.financialReviewLocked).toBe(false);
    } finally {
      service.stop();
      await server.shutdown();
      process.env.PGDATABASE = db;
      vi.restoreAllMocks();
    }
  }, 30_000);

  it('E-008 automático mantiene la revisión manual con la activación apagada', async () => {
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const db = process.env.PGDATABASE;
    sql('create database recovery_disabled template postgres');
    process.env.PGDATABASE = 'recovery_disabled';
    const { room, players, game } = await setup([100_000,80_000,20_000]);
    room.recoveryRosterUserIds = players.map(player => player.supabaseUserId);
    room['recoveryGameSessionReady'] = true;
    const service = new CrashRecoveryService();
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY', undefined);
    try {
      expect(await room.persistRecoveryCheckpoint()).toBe(true);
      const before = ledger(game);
      expect(await service.start()).toEqual({});
      expect(rows('game_recovery_incidents')).toMatchObject([{status:'manual_review'}]);
      expect(ledger(game)).toEqual(before);
    } finally {
      vi.unstubAllEnvs();
      service.stop();
      process.env.PGDATABASE = db;
      vi.restoreAllMocks();
    }
  });

  it.each([false, true])('E-008 automático al vencer con un ausente, movimiento posterior = %s', async changed => {
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const { stableRecoveryRefundOperationId } = await import('../../services/RecoveryCoordination');
    const db = process.env.PGDATABASE;
    const name = changed ? 'expired_stale' : 'expired_verified';
    sql('create database ' + name + ' template postgres');
    process.env.PGDATABASE = name;
    const { room, players, game, wallets } = await setup([100_000, 80_000, 0], [30_000, 30_000, 30_000]);
    const users = players.map(p => p.supabaseUserId);
    room.recoveryRosterUserIds = users;
    room['recoveryGameSessionReady'] = true;
    const service = new CrashRecoveryService();
    try {
      expect(await room.persistRecoveryCheckpoint()).toBe(true);
      const [checkpoint] = await SupabaseService.loadPendingRecoveryCheckpoints();
      if (changed) {
        // Mismo saldo final pero secuencia distinta. Una comparación solo de
        // importes no detectaría este cambio tras el checkpoint.
        expect(await SupabaseService.recordBet(users[1], 1_000, game, undefined,
          {phase:'GUERRA',operationId:randomUUID()})).toMatchObject({success:true});
        expect(await SupabaseService.refundPlayer(users[1], 1_000, game,
          {operationId:randomUUID()})).toMatchObject({success:true});
      }
      const detectedAt = new Date(Date.now() - 125_000);
      const opened = await SupabaseService.createRecoveryIncident({ gameId:game, roomId:game, detectedAt, causeCode:'process_restart' });
      expect(opened.recoveryDeadlineAt?.getTime()).toEqual(detectedAt.getTime()+120_000);
      const before = ledger(game);
      expect(await service.start()).toEqual({});
      expect(rows('game_recovery_incidents')).toMatchObject([{status: changed ? 'manual_review' : 'cancelled_crash'}]);
      if (changed) {
        expect(ledger(game)).toEqual(before);
        expect(rows('game_recovery_refunds')).toEqual([]);
        return;
      }
      expect(wallets()).toEqual([initial,initial,initial]);
      const after = ledger(game);
      expect(after).toHaveLength(before.length+3);
      const refunds = rows('game_recovery_refunds');
      expect(refunds).toHaveLength(3);
      for (const [index,userId] of users.entries()) {
        expect(refunds).toContainEqual(expect.objectContaining({
          user_id:userId, status:'completed', amount_cents:[130_000,110_000,30_000][index],
          operation_id:stableRecoveryRefundOperationId(game,userId),
        }));
      }
      expect(await SupabaseService.expireVerifiedGame(checkpoint)).toBe('cancelled_crash');
      expect(await service.recoverPendingCheckpoints()).toEqual({});
      expect(ledger(game)).toEqual(after);
      expect(wallets()).toEqual([initial,initial,initial]);
    } finally {
      service.stop();
      process.env.PGDATABASE = db;
      vi.restoreAllMocks();
    }
  });

  it.each(['DESCARTE','DECLARAR_JUEGO','PIQUE','PIQUE_REVEAL','CANTICOS','GUERRA','APUESTA_4_CARTAS'])(
    'E-008 automático conserva el turno de %s y las cartas privadas', async phase => {
      const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
      const { matchMaker } = await import('colyseus');
      const db = process.env.PGDATABASE;
      const name = 'phase_' + phase.toLowerCase();
      sql('create database ' + name + ' template postgres');
      process.env.PGDATABASE = name;
      const noClock = phase === 'DECLARAR_JUEGO';
      const { room, players, game, wallets } = await setup([100_000,100_000,100_000], [], noClock ? [0] : false);
      const users = players.map(p => p.supabaseUserId);
      const before = wallets();
      room.state.phase = phase;
      room.recoveryRosterUserIds = users;
      room['recoveryGameSessionReady'] = true;
      const service = new CrashRecoveryService();
      const server = await boot({ initializeGameServer: srv => { srv.define('mesa', MesaRoom, { requireRecoveryClaim: true }); } }, 25695);
      try {
        expect(await room.persistRecoveryCheckpoint()).toBe(true);
        const mapping = await service.start();
        const next = matchMaker.getLocalRoomById(mapping[game]) as MesaRoom;
        expect(next.state.recoveryLocked).toBe(true);
        const connections = new Map<string, string>();
        for (const userId of [...users].reverse()) {
          const c = await server.connectTo(next, { userId, accessToken:issueToken(userId),returnOnly:true });
          connections.set(userId,c.sessionId);
          const inbox = listen(c);
          c.send('request-resync');
          await vi.waitFor(() => expect(inbox).toContainEqual({
            type:'private-cards', data: players[users.indexOf(userId)].cards.split(','),
          }));
        }
        await vi.waitFor(() => expect(next.state.recoveryLocked).toBe(false));
        expect(next.seatOrder).toEqual(users.map(user => connections.get(user)));
        expect(next.state.turnPlayerId).toBe(next.seatOrder[0]);
        expect(next.state.phase).toBe(phase);
        expect(!!next.turnTimer?.active).toBe(!noClock);
        inventory(next);
        if (phase === 'DESCARTE') {
          const clients = next.seatOrder.map(id => next.clientMap.get(id)!);
          await handlePlayerAction(next,clients[0],{action:'paso'});
          expect(next.state.players.get(clients[0].sessionId)?.isFolded).toBe(true);
          const following = next.state.players.get(clients[2].sessionId)!;
          following.connected = false;
          await handlePlayerAction(next,clients[1],{ action:'discard',droppedCards:['1-C'] });
          const paused = rows('game_recovery_checkpoints')[0].private_state;
          expect(paused.gameState.turnPlayerId).toBe(following.id);
          expect(paused.players[1].serverState.pendingDiscardCards).toEqual(['1-C']);
          expect(paused.players[1].serverState.cards.split(',')).not.toContain('1-C');
          expect(paused.deck).toContain('1-C');
          expect((await import('../core/RecoverySnapshot')).isPlayableRecoverySnapshot(paused)).toBe(true);
          following.connected = true;
          await handlePlayerAction(next,clients[2],{ action:'discard',droppedCards:[] });
          expect(next.state.phase).toBe('COMPLETAR_DESCARTE');
          await vi.waitFor(() => {
            next.clock.currentTime -= 1_001;
            next.clock.tick();
            expect(next.state.phase).toBe('REVELAR_CARTA');
          });
          expect(next.state.bottomCard).toBeTruthy();
          next.clock.currentTime -= 3_001;
          next.clock.tick();
          expect(next.state.phase).toBe('GUERRA');
          await next['recoveryCheckpointQueue'];
          const saved = rows('game_recovery_checkpoints')[0].private_state;
          expect(saved.gameState.phase).toBe('GUERRA');
          expect(saved.deck).toContain('1-C');
          expect((await import('../core/RecoverySnapshot')).isPlayableRecoverySnapshot(saved)).toBe(true);
          inventory(next);
        }
        expect(wallets()).toEqual(before);
      } finally {
        service.stop();
        await server.shutdown();
        process.env.PGDATABASE = db;
        vi.restoreAllMocks();
      }
    }, 20_000);

  it('E-008 automático cancela una mesa con dos de tres jugadores y confirma un solo lote de devoluciones', async () => {
    const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
    const { matchMaker } = await import('colyseus');
    const db = process.env.PGDATABASE;
    sql('create database partial_roster template postgres');
    process.env.PGDATABASE = 'partial_roster';
    const { room, players, game, wallets } = await setup([100_000,80_000,30_000]);
    const users = players.map(p => p.supabaseUserId);
    room.recoveryRosterUserIds = users;
    room['recoveryGameSessionReady'] = true;
    const service = new CrashRecoveryService();
    const server = await boot({ initializeGameServer: srv => { srv.define('mesa', MesaRoom, { requireRecoveryClaim: true }); } }, 25696);
    try {
      expect(await room.persistRecoveryCheckpoint()).toBe(true);
      const [saved] = await SupabaseService.loadPendingRecoveryCheckpoints();
      const mapping = await service.start();
      const locked = matchMaker.getLocalRoomById(mapping[game]) as MesaRoom;
      const [one,two] = await Promise.all(users.slice(0,2).map(userId =>
        server.connectTo(locked, { userId, accessToken:issueToken(userId),returnOnly:true })));
      listen(one);
      listen(two);
      expect(locked.state.recoveryLocked).toBe(true);
      await handlePlayerAction(locked,locked.clientMap.get(one.sessionId)!,{action:'voy',amount:10000});
      expect(wallets()).toEqual([900_000,920_000,970_000]);
      expect(await SupabaseService.expireVerifiedGame(saved)).toBe('recovery_pending');
      sql(`update public.game_recovery_incidents set detected_at=now()-interval '121 seconds',
        recovery_deadline_at=now()-interval '1 second' where game_id=:'g'`, {g:game});
      await service['expireRecovery'](saved);
      await vi.waitFor(() => expect(matchMaker.getLocalRoomById(mapping[game])).toBeUndefined());
      expect(wallets()).toEqual([initial,initial,initial]);
      expect(rows('game_recovery_refunds')).toHaveLength(3);
      expect(rows('games')).toMatchObject([{status:'finished'}]);
      await service['expireRecovery'](saved);
      expect(ledger(game)).toHaveLength(6);
    } finally {
      service.stop();
      await server.shutdown();
      process.env.PGDATABASE = db;
      vi.restoreAllMocks();
    }
  }, 20_000);

  const scenarios = [2, 3, 4, 5, 6, 7].flatMap(count => {
    type Path = { name: string; count: number; main: number[]; gross: number[]; fee: number[]; pique?: number[]; refund?: number[] };
    const pad = (...values: number[]) => [...values, ...Array<number>(count - values.length).fill(0)];
    const principal = { count, main: Array<number>(count).fill(100_000),
      gross: pad(count * 100_000), fee: pad((count - 1) * 5_000) };
    const paths: Path[] = [
      { ...principal, name: 'principal' },
      { ...principal, name: 'show' },
      { ...principal, name: 'hide' },
      { count, name: 'fold', main: pad(130_000, 100_000), gross: pad(200_000), fee: pad(5_000), refund: pad(30_000) },
      { count, name: 'pique diferido', main: pad(0, 100_000),
        pique: count === 2 ? [80_000, 120_000] : pad(80_000, 0, 120_000), gross: pad(200_000, 100_000), fee: pad(6_000) },
    ];
    if (count >= 4) {
      const extra = count - 4;
      paths.push({ count, name: 'laterales', main: [100_000, 200_000, ...Array<number>(count - 2).fill(300_000)],
        pique: pad(100_000, 100_000), gross: pad(600_000 + extra * 100_000, 150_000 + extra * 50_000, 350_000 + extra * 150_000),
        fee: pad(20_000 + extra * 5_000, 2_500 + extra * 2_500, 7_500 + extra * 7_500) });
    }
    return paths;
  });

  it.each(scenarios)('concilia $name por cuenta (N=$count), sin publicar antes del acuse', async ({ name, main, pique, gross, fee, refund = [] }) => {
    const f = await setup(main, pique, name === 'laterales');
    const { room, players, game } = f;
    const touched = () => calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    expect(f.chips()).toEqual(f.wallets());
    inventory(room);
    if (name === 'fold' || name === 'show' || name === 'hide') for (const p of players.slice(1)) p.isFolded = true;
    if (name === 'fold') {
      players[0].roundBet = main[0];
      players[1].roundBet = main[1];
      expect(await room.refundUncalledBet()).toBe(30_000);
    }
    if (name === 'pique diferido') {
      room.state.phase = 'APUESTA_4_CARTAS';
      for (const p of players) p.isFolded = p !== players[1];
      players[0].passedWithJuego = true;
      if (players[2]) players[2].passedWithJuego = true;
      room.resolvePiqueAfterApuesta4();
    }
    if (name === 'laterales') {
      for (const p of players.slice(4)) p.isFolded = true;
      room.resolvePiqueAfterApuesta4();
    }
    const before = f.wallets();
    awardResponse = async (_, execute) => { await gate; return execute(); };
    if (name === 'fold') void room.endHandEarlyAfterFoldOut();
    else if (name === 'pique diferido') f.dismiss();
    else {
      room.startPhase6Showdown();
      if (name === 'show') {
        f.showMuck('show');
        expect(players[0].revealedCards).toBe(players[0].cards);
        f.dismiss();
      } else if (name === 'hide') f.showMuck('hide');
    }
    await vi.waitFor(() => expect(touched().length).toBeGreaterThan(0));
    f.dismiss(); // duplicado mientras el RPC todavía no contestó
    if (name === 'fold') {
      await handlePlayerAction(room, { sessionId: players[0].id, send: vi.fn() } as unknown as Client,
        { action: 'voy', amount: 20_000 });
    }
    expect(room.state.phase).not.toBe('LOBBY');
    expect(f.replay).not.toHaveBeenCalled();
    expect(f.chips()).toEqual(before);
    expect(f.wallets()).toEqual(before);
    if (name === 'hide') expect(players[0].revealedCards).toBe('');
    inventory(room);
    release();

    const expected = gross.map((amount, i) => f.opening[i] - main[i] - (pique?.[i] ?? 0) + (refund[i] ?? 0) + amount - fee[i]);
    await vi.waitFor(() => expect(f.chips()).toEqual(expected), { timeout: 5_000 });
    f.dismiss();
    room.clock.currentTime -= 3_001;
    room.clock.tick();
    await vi.waitFor(() => expect(room.state.phase).toBe('LOBBY'), { timeout: 5_000 });
    expect(f.wallets()).toEqual(expected);
    expect([room.state.pot, room.state.piquePot]).toEqual([0, 0]);
    inventory(room);
    const money = ledger(game) as { user_id: string; type: string; amount_cents: number }[];
    const amounts = (type: string) => players.map(p => money.filter(r => r.user_id === p.supabaseUserId && r.type === type)
      .reduce((sum, r) => sum + r.amount_cents, 0));
    expect(amounts('win')).toEqual(gross);
    expect(amounts('rake')).toEqual(fee);
    expect(amounts('refund')).toEqual(main.map((_, i) => refund[i] ?? 0));
    expect(expected.reduce((a, b) => a + b, 0) + fee.reduce((a, b) => a + b, 0)).toBe(f.opening.reduce((a, b) => a + b, 0));
    f.dismiss();
    expect(touched()).toHaveLength(gross.filter(x => x > 0).length);
    for (const { args } of touched()) expect(invoke('award_pot', args)).toMatchObject({ success: true });
    expect(ledger(game)).toEqual(money);
    expect(f.wallets()).toEqual(expected);
  }, 15_000);

  it.each([
    { failure: 'rechazo', stopsAt: 1 },
    { failure: 'acuse perdido', stopsAt: 1 },
    { failure: 'rechazo', stopsAt: 2 },
    { failure: 'acuse perdido', stopsAt: 2 },
  ])('bloquea un split con $failure en el asiento $stopsAt sin publicar ni redistribuir', async ({ failure, stopsAt }) => {
    const f = await setup([100_000, 200_000, 300_000, 300_000]);
    inventory(f.room);
    const { room, players, game } = f;
    onTestFinished(() => { awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (args, execute) => {
      if (args.p_winner_id !== players[stopsAt].supabaseUserId) return execute();
      if (failure === 'acuse perdido') execute(); // commit real, el motor nunca recibe el acuse
      return Response.json({ message: failure }, { status: 400 });
    };
    const before = f.chips();
    room.startPhase6Showdown();
    f.dismiss();
    await vi.waitFor(() => expect(room.financialReviewLocked).toBe(true));
    expect(f.replay).not.toHaveBeenCalled();
    expect(f.stats).not.toHaveBeenCalled();
    expect(f.chips()).toEqual(before);
    expect(f.wallets()).toEqual([
      1_285_000,
      stopsAt === 2 || failure === 'acuse perdido' ? 947_500 : 800_000,
      stopsAt === 2 && failure === 'acuse perdido' ? 1_042_500 : 700_000,
      700_000,
    ]);
    expect(room.state.pot).toBe(900_000);
    expect(room.state.phase).not.toBe('LOBBY');
    expect(room.pendingShowdownData?.persisted).not.toBe(true);
    const attempts = calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    const ref = (i: number) => (attempts[i].args.p_pot_details as { operation_id: string }).operation_id;
    expect(room.createRecoverySnapshot().runtime.currentTimeline).toContainEqual(expect.objectContaining({
      event: 'closing_awards_unconfirmed', confirmed: attempts.slice(0, stopsAt).map((_, i) => ref(i)), unconfirmed: ref(stopsAt),
      notSent: stopsAt === 1 ? [`showdown-${game}-${players[2].id}`] : [],
    }));
    inventory(room);
    const partial = ledger(game);
    f.dismiss();
    room.startPhase6Showdown();
    room.resetRoomState();
    room.refundAllActiveBets();
    room.onDispose();
    expect(calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game)).toHaveLength(stopsAt + 1);
    expect(ledger(game)).toEqual(partial);
    expect(f.chips()).toEqual(before);
  }, 15_000);

  it('conserva el acuse si se bloquea la mano justo antes de publicarlo', async () => {
    const f = await setup([100_000, 100_000, 100_000]);
    const { room } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    const before = f.chips();
    vi.spyOn(room, 'hasPendingHandCancellation').mockImplementationOnce(() => {
      // Después de la comprobación interna del acuse, antes de reanudar el lote.
      queueMicrotask(() => room.lockForFinancialReview('QA: bloqueo tras el acuse'));
      return false;
    });
    room.startPhase6Showdown();
    await vi.waitFor(() => expect(room.financialReviewLocked && !room.closingAwardsInFlight).toBe(true));
    expect(f.wallets()).toEqual([1_190_000, 900_000, 900_000]);
    expect(f.chips()).toEqual(before);
    expect(room.state.pot).toBe(300_000);
    expect(f.replay).not.toHaveBeenCalled();
    expect(room.pendingShowdownData?.persisted).not.toBe(true);
    expect(room.createRecoverySnapshot().runtime.currentTimeline).toContainEqual(expect.objectContaining({
      event: 'closing_awards_unconfirmed', confirmed: [`showdown-${f.game}-${f.players[0].id}`], unconfirmed: null,
    }));
    inventory(room);
  });

  it.each(['principal', 'solo pique integrado'])('conserva el aporte del perdedor (%s) con el último acuse en vuelo tras el commit', async kind => {
    const f = kind === 'principal' ? await setup([100_000, 100_000, 100_000]) : await setup([0, 0, 0], [100_000, 100_000, 100_000]);
    const { room, players } = f;
    if (kind !== 'principal') room.resolvePiqueAfterApuesta4();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => {
      const committed = execute();
      await gate;
      return committed;
    };
    const before = f.chips();
    room.startPhase6Showdown();
    await vi.waitFor(() => expect(f.wallets()).toEqual([1_190_000, 900_000, 900_000]));
    f.dismiss();
    expect(f.chips()).toEqual(before);
    expect(players.every(p => p.revealedCards === '')).toBe(true);
    expect(f.replay).not.toHaveBeenCalled();
    expect(f.stats).not.toHaveBeenCalled();
    await handleConnectionLeave(room, { sessionId: players[2].id } as Client, 4000);
    release();
    await vi.waitFor(() => expect(room.closingAwardsInFlight).toBe(false));
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.get(players[2].id)).toBe(players[2]);
    expect(f.chips()).toEqual(before);
    expect(room.state.pot).toBe(300_000);
    expect(f.replay).not.toHaveBeenCalled();
    inventory(room);
  });

  it.each(['reset', 'abandono'])('%s no trata el pique integrado de un fold pagado como un aporte pendiente', async close => {
    const f = await setup([100_000, 100_000, 0], [80_000, 120_000, 0]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.resolvePiqueAfterApuesta4();
    for (const p of players.slice(1)) p.isFolded = true;
    await room.endHandEarlyAfterFoldOut();
    const settled = ledger(game);
    expect(f.chips()).toEqual([1_209_000, 780_000, 1_000_000]);
    if (close === 'reset') room.resetRoomState();
    else {
      await handleConnectionLeave(room, { sessionId: players[1].id } as Client, 4000);
      room.clock.currentTime -= 3_001;
      room.clock.tick();
      expect(room.state.players.has(players[1].id)).toBe(false);
      inventory(room);
    }
    expect(room.state.phase).toBe('LOBBY');
    expect(room.financialReviewLocked).toBe(false);
    expect(ledger(game)).toEqual(settled);
    expect(f.wallets()).toEqual(f.chips());
  });

  const counts = [2, 3, 4, 5, 6, 7];
  const padded = (count: number, ...head: number[]) => [...head, ...Array<number>(count - head.length).fill(0)];
  const outcomes = ['confirmado', 'rechazo', 'acuse perdido'] as const;
  const awardFailures = (['directo', 'directo con muestra', 'Llevo Juego', 'Llevo Juego en Guerra', 'principal restante'] as const)
    .flatMap(path => (path === 'Llevo Juego en Guerra' ? [3] : counts)
      .flatMap(count => outcomes.map(result => ({ path, result, count }))));

  it.each(awardFailures)('ID-26 $path N=$count: no aplica el pago antes del acuse ($result)', async ({ path, result, count }) => {
    const solo = path === 'principal restante';
    const war = path === 'Llevo Juego en Guerra';
    const f = solo ? await setup(padded(count, 100_000))
      : await setup(padded(count, 0, war ? 100_000 : 0), padded(count, 80_000, 120_000));
    const { room, players, game } = f;
    const client = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    const attempts = () => calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    if (war) {
      room.state.currentMaxBet = players[1].roundBet = 100_000;
      await handlePlayerAction(room, client, { action: 'paso' });
      handlePasoJuegoResponse(room, client, { llevaJuego: true });
      expect(room.state.phase).toBe('PIQUE_REVEAL');
    } else if (path === 'Llevo Juego') {
      room.state.phase = 'DESCARTE';
      players[0].passedWithJuego = true;
      handleLlevoJuego(room, client);
    } else if (solo) {
      room.state.phase = 'COMPLETAR';
      for (const p of players.slice(1)) p.isFolded = true;
    } else {
      room.state.phase = 'SHOWDOWN_WAIT';
      room.pendingPiqueWinnerId = players[0].id;
      if (path === 'directo con muestra') f.showMuck('show');
    }
    const phase = room.state.phase;
    const dealer = room.state.dealerId;
    const cards = players.map(p => p.cards);
    const revealed = players.map(p => p.revealedCards);
    const before = f.chips();
    const ledgerBefore = ledger(game);
    const net = solo ? 100_000 : 194_000;
    const paid = [before[0] + net, ...before.slice(1)];
    awardResponse = async (_, execute) => {
      const receipt = result === 'rechazo' ? undefined : execute();
      await gate;
      if (result === 'confirmado' && receipt) return receipt;
      if (result === 'rechazo') return Response.json({ error: 'Premio rechazado sin escribir' });
      throw new Error('Acuse del premio perdido después del commit');
    };
    const settle = () => {
      if (solo) void room.afterPiqueResolution();
      else if (war || path === 'Llevo Juego') handleDismissReveal(room, client);
      else if (path === 'directo con muestra') f.dismiss();
      else f.showMuck('hide');
    };
    settle();
    await vi.waitFor(() => expect(attempts()).toHaveLength(1));
    settle();
    expect([room.state.phase, room.state.pot, room.state.piquePot]).toEqual([phase, solo || war ? 100_000 : 0, solo ? 0 : 200_000]);
    expect(room.state.dealerId).toBe(dealer);
    expect(players.map(p => p.cards)).toEqual(cards);
    expect(players.map(p => p.revealedCards)).toEqual(revealed);
    expect(f.chips()).toEqual(before);
    expect(f.wallets()).toEqual(result === 'rechazo' ? before : paid);
    inventory(room);
    release();
    if (result === 'confirmado') {
      await vi.waitFor(() => expect(f.chips()).toEqual(paid));
      room.clock.currentTime -= 3_001;
      room.clock.tick();
      const nextPhase = war ? 'GUERRA' : path === 'Llevo Juego' ? 'DESCARTE' : solo || count === 2 ? 'LOBBY' : 'APUESTA_4_CARTAS';
      expect(room.state.phase).toBe(nextPhase);
      expect([room.state.pot, room.state.piquePot]).toEqual([war ? 100_000 : 0, 0]);
    } else {
      await vi.waitFor(() => expect(room.financialReviewLocked).toBe(true));
      expect(room.state.phase).toBe(phase);
      expect(f.chips()).toEqual(before);
      expect(players.map(p => p.cards)).toEqual(cards);
      expect(f.replay).not.toHaveBeenCalled();
      settle();
    }
    expect(attempts()).toHaveLength(1);
    expect(f.wallets()).toEqual(result === 'rechazo' ? before : paid);
    expect(ledger(game)).toHaveLength(ledgerBefore.length + (result === 'rechazo' ? 0 : solo ? 1 : 2));
    inventory(room);
  }, 15_000);

  it('ID-26 conserva al aportante de pique separado que se va antes del acuse', async () => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    const { room, players, game } = f;
    room.state.phase = 'SHOWDOWN_WAIT';
    room.pendingPiqueWinnerId = players[0].id;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => { const receipt = execute(); await gate; return receipt; };
    const before = f.chips();
    f.showMuck('hide');
    await vi.waitFor(() => expect(f.wallets()[0]).toBe(1_114_000));
    await handleConnectionLeave(room, { sessionId: players[1].id } as Client, 4000);
    release();
    await vi.waitFor(() => expect(room.closingAwardsInFlight).toBe(false));
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.get(players[1].id)).toBe(players[1]);
    expect(room.state.piquePot).toBe(200_000);
    expect(f.chips()).toEqual(before);
    expect(ledger(game)).toHaveLength(4);
    inventory(room);
  });

  it('ID-26 aplica el acuse de pique a la sesión remapeada sin otra RPC', async () => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    const { room, players, game } = f;
    const [winner] = players;
    room.state.phase = 'SHOWDOWN_WAIT';
    room.pendingPiqueWinnerId = winner.id;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => { const receipt = execute(); await gate; return receipt; };
    f.showMuck('hide');
    await vi.waitFor(() => expect(f.wallets()[0]).toBe(1_114_000));
    const rejoined = { sessionId: 'new-seat', send: vi.fn() } as unknown as Client;
    winner.connected = false;
    await handleConnectionJoin(room, rejoined, { userId: winner.supabaseUserId, chips: f.wallets()[0] });
    const seated = room.state.players.get(rejoined.sessionId)!;
    expect(seated.chips).toBe(920_000);
    expect(room.pendingPiqueWinnerId).toBe(seated.id);
    release();
    await vi.waitFor(() => expect(room.closingAwardsInFlight).toBe(false));
    expect(room.financialReviewLocked).toBe(false);
    expect(seated.chips).toBe(1_114_000);
    expect(room.state.phase).toBe('APUESTA_4_CARTAS');
    expect(room.state.piquePot).toBe(0);
    expect(room.state.players.has(winner.id)).toBe(false);
    const attempts = calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].args.p_pot_details).toMatchObject({ operation_id: `pique-${game}-${winner.id}` });
    inventory(room);
  });

  const movementFailures = (['apuesta', 'exceso ordinario', 'exceso de validación'] as const)
    .flatMap(path => counts.flatMap(count => outcomes.map(result => ({ path, result, count }))));

  it.each(movementFailures)('ID-26 $path N=$count: concilia solo con acuse ($result)', async ({ path, result, count }) => {
    const validation = path === 'exceso de validación';
    const bet = path === 'apuesta';
    const f = validation ? await setup(padded(count, 0, 100_000), padded(count, 0, 200_000), [1])
      : await setup(padded(count, ...(bet ? [0, 0] : [130_000, 100_000])));
    const { room, players, game } = f;
    const client = (i: number) => ({ sessionId: players[i].id, send: vi.fn() } as unknown as Client);
    const relevant = (args: Record<string, unknown>) => args.p_game_id === game && args.p_type === (bet ? 'bet' : 'refund');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    const before = f.chips();
    const priorLedger = ledger(game);
    const lastCall = calls.length;
    ledgerResponse = async (args, execute) => {
      if (!relevant(args)) return execute();
      const receipt = result === 'rechazo' ? undefined : execute();
      await gate;
      if (result === 'confirmado' && receipt) return receipt;
      if (result === 'rechazo') return Response.json({ error: 'Movimiento rechazado sin escribir' });
      throw new Error('Respuesta perdida después del commit');
    };
    const next = vi.fn();
    let action: Promise<void> | undefined;
    if (bet) action = handlePlayerAction(room, client(0), { action: 'voy', amount: 40_000 });
    else if (validation) {
      room.state.minPique = 40_000;
      for (const p of players.slice(2)) p.isFolded = true;
      room.startJuegoValidation(players.slice(0, 2), [players[0]]);
      handleJuegoValidationResponse(room, client(0), { action: 'call' });
      handleJuegoValidationResponse(room, client(1), { action: 'pass' });
    } else {
      players[0].roundBet = 130_000;
      players[1].roundBet = 100_000;
      for (const p of players.slice(1)) p.isFolded = true;
      action = room.advanceTurnBetting(undefined, next);
    }
    const attempts = () => calls.slice(lastCall).filter(c => c.name === 'process_ledger_entry' && relevant(c.args));
    await vi.waitFor(() => expect(attempts()).toHaveLength(1));
    const awaiting = [before[0] - (validation ? 40_000 : 0), ...before.slice(1)];
    const applied = [awaiting[0] + (bet ? -40_000 : validation ? 40_000 : 30_000), ...before.slice(1)];
    const heldPots = validation ? [140_000, 200_000] : bet ? [0, 0] : [230_000, 0];
    expect(f.chips()).toEqual(awaiting);
    expect(f.wallets()).toEqual(result === 'rechazo' ? awaiting : applied);
    expect([room.state.pot, room.state.piquePot]).toEqual(heldPots);
    expect(room.state.phase).toBe(validation ? 'APUESTA_4_CARTAS' : 'GUERRA');
    expect(next).not.toHaveBeenCalled();
    inventory(room);
    release();
    await action;

    if (result === 'confirmado') {
      await vi.waitFor(() => expect(f.chips()).toEqual(applied));
      if (validation) {
        await vi.waitFor(() => expect(room.state.phase).toBe('DESCARTE'));
        expect([room.state.pot, room.state.piquePot]).toEqual([300_000, 0]);
      } else {
        expect(room.state.pot).toBe(bet ? 40_000 : 200_000);
        if (!bet) expect(next).toHaveBeenCalledOnce();
      }
    } else {
      if (!(bet && result === 'rechazo')) await vi.waitFor(() => expect(room.financialReviewLocked).toBe(true));
      else expect(room.financialReviewLocked).toBe(false);
      expect(f.chips()).toEqual(awaiting);
      expect([room.state.pot, room.state.piquePot]).toEqual(heldPots);
      expect(room.state.phase).toBe(validation ? 'APUESTA_4_CARTAS' : 'GUERRA');
      expect(next).not.toHaveBeenCalled();
      expect(f.replay).not.toHaveBeenCalled();
    }
    expect(attempts()).toHaveLength(1);
    expect(f.wallets()).toEqual(result === 'rechazo' ? awaiting : applied);
    expect(ledger(game)).toHaveLength(priorLedger.length + Number(validation) + Number(result !== 'rechazo'));
    inventory(room);
  }, 15_000);

  const partialAwards = (['pique diferido', 'guerra lateral H2'] as const).flatMap(path =>
    (['rechazo', 'acuse perdido'] as const).map(result => ({ path, result })));

  it.each(partialAwards)('ID-26 parcial de $path: conserva el primer acuse ($result)', async ({ path, result }) => {
    const lateral = path === 'guerra lateral H2';
    const f = lateral ? await setup([100_000, 300_000, 300_000], [], [0]) : await setup([0, 0, 0], [40_000, 80_000, 80_000]);
    const { room, players, game } = f;
    const client = (i: number) => ({ sessionId: players[i].id, send: vi.fn() } as unknown as Client);
    const attempts = () => calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    const first = lateral ? 0 : 1;
    const second = lateral ? 1 : 2;
    const before = f.chips();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (args, execute) => {
      if (args.p_winner_id !== players[second].supabaseUserId) return execute();
      if (result === 'acuse perdido') execute();
      await gate;
      if (result === 'rechazo') return Response.json({ error: 'Premio rechazado sin escribir' });
      throw new Error('Acuse del premio perdido después del commit');
    };
    let end: Promise<void>;
    if (lateral) {
      const hands = ['1-O,2-O,3-O,4-O', '5-C,6-C,7-C,1-B', '3-C,4-C,2-B,1-E'];
      players.forEach((p, i) => room.setPlayerCards(p.id, hands[i]));
      room.deck = createDeck().filter(card => !hands.some(hand => hand.split(',').includes(card)));
      room.recoveryRosterUserIds = players.map(p => p.supabaseUserId);
      room['recoveryGameSessionReady'] = true;
      room.startPhaseDeclararJuego();
      players.forEach((_, i) => handleDeclararJuego(room, client(i), { tiene: i === 0 }));
      expect(room.state.phase).toBe('GUERRA_LATERAL');
      await handlePlayerAction(room, client(1), { action: 'paso', lateralDecision: room.state.lateralDecision });
      end = handlePlayerAction(room, client(2), { action: 'paso', lateralDecision: room.state.lateralDecision });
    } else {
      room.state.phase = 'APUESTA_4_CARTAS';
      for (const p of players.slice(1)) p.isFolded = p.passedWithJuego = true;
      room.resolvePiqueAfterApuesta4();
      expect(room.pendingPiqueWinnerIds).toEqual(players.slice(1).map(p => p.id));
      end = room.finalizeApuesta4PiqueShowdown();
    }
    await vi.waitFor(() => expect(attempts()).toHaveLength(2));
    const expected = [...before];
    expected[first] += lateral ? 290_000 : 99_000;
    if (result === 'acuse perdido') expected[second] += lateral ? 390_000 : 99_000;
    expect(f.wallets()).toEqual(expected);
    expect(f.chips()).toEqual(before);
    f.dismiss();
    release();
    await end;
    expect(room.financialReviewLocked).toBe(true);
    expect([room.state.phase, room.state.pot, room.state.piquePot])
      .toEqual(lateral ? ['GUERRA_LATERAL', 700_000, 0] : ['SHOWDOWN', 0, 200_000]);
    expect(f.chips()).toEqual(before);
    expect(room.state.lateralAwards).toHaveLength(0);
    expect(f.replay).not.toHaveBeenCalled();
    const refs = attempts().map(({ args }) => (args.p_pot_details as { operation_id: string }).operation_id);
    expect(room.createRecoverySnapshot().runtime.currentTimeline).toContainEqual(expect.objectContaining({
      event: 'closing_awards_unconfirmed', confirmed: refs.slice(0, 1), unconfirmed: refs[1], notSent: [],
    }));
    const partial = ledger(game);
    f.dismiss();
    await room.finalizeApuesta4PiqueShowdown();
    expect(attempts()).toHaveLength(2);
    expect(ledger(game)).toEqual(partial);
    inventory(room);
  }, 15_000);

  it('ID-26 falla el segundo lateral cuando el principal y el primer lateral ya se abonaron íntegros', async () => {
    const f = await setup([100_000, 200_000, 300_000, 300_000]);
    const { room, players, game } = f;
    onTestFinished(() => { awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    // A gana el principal, B todo el primer lateral y C todo el segundo.
    room.setPlayerCards(players[2].id, '5-C,6-C,7-C,1-B');
    room.deck = createDeck().filter(card => players.every(p => !p.cards.split(',').includes(card)));
    awardResponse = async (args, execute) => args.p_winner_id === players[2].supabaseUserId
      ? Response.json({ error: 'Segundo lateral rechazado sin escribir' }) : execute();
    const before = f.chips();
    await room.startPhase6Showdown();
    expect(room.financialReviewLocked).toBe(true);
    expect(room.pendingShowdownData?.potWinners.map(({ winnerId, potAmount, payout, rake }) => [winnerId, potAmount, payout, rake])).toEqual([
      [players[0].id, 400_000, 385_000, 15_000],
      [players[1].id, 300_000, 290_000, 10_000],
      [players[2].id, 200_000, 195_000, 5_000],
    ]);
    expect(f.chips()).toEqual(before);
    expect(f.wallets()).toEqual([1_285_000, 1_090_000, 700_000, 700_000]);
    expect(ledger(game)).toHaveLength(8);
    const refs = players.slice(0, 3).map(p => `showdown-${game}-${p.id}`);
    expect(room.createRecoverySnapshot().runtime.currentTimeline).toContainEqual(expect.objectContaining({
      event: 'closing_awards_unconfirmed', confirmed: refs.slice(0, 2), unconfirmed: refs[2], notSent: [],
    }));
    expect(f.replay).not.toHaveBeenCalled();
    f.dismiss();
    expect(room.state.phase).toBe('SHOWDOWN');
    expect(room.state.pot).toBe(900_000);
    inventory(room);
    room.onDispose();
    await vi.waitFor(() => expect(json(`select coalesce(jsonb_agg(metadata),'[]') from public.server_alerts
      where game_id=:'game' and category='settlement'`, { game })).toEqual([
      { confirmed: refs.slice(0, 2), unconfirmed: refs[2], notSent: [] },
    ]));
  });

  // ── ID-27: una sola liquidación por negocio, reembolsos por origen ─────────
  it.each(['falta la comisión', 'otro ganador'] as const)(
    'ID-27 retiene el pozo y alerta si encuentra un recibo en conflicto (%s)', async conflict => {
      const f = await setup([100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      onTestFinished(() => { awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
      const before = f.chips();
      const reference = `showdown-${game}-${players[0].id}`;
      let seed: unknown;
      let rejection: unknown;
      let attempts = 0;
      awardResponse = async (args, execute) => {
        // Reproducir el recibo previo con las RPC reales y el plan exacto del motor.
        // No simular la respuesta que recibe la sala.
        if (++attempts === 1) {
          seed = conflict === 'otro ganador'
            ? invoke('award_pot', { ...args, p_winner_id: players[1].supabaseUserId })
            : invoke('process_ledger_entry', {
                p_user_id: args.p_winner_id, p_game_id: game, p_amount_cents: 300_000,
                p_type: 'win', p_direction: 'credit', p_description: 'Ganancia bruta de pozo',
                p_reference_id: `pot-win-${reference}`,
                p_metadata: {
                  ...(args.p_pot_details as Record<string, unknown>), settlement_operation_id: reference,
                  payout_gross: 300_000, payout_net: 290_000,
                },
              });
        }
        const result = execute();
        rejection = await result.clone().json();
        return result;
      };
      await room.startPhase6Showdown();
      expect(seed).toMatchObject({ success: true });
      expect(rejection).toMatchObject({ error_code: 'pot_receipt_conflict' });
      expect(room.financialReviewLocked).toBe(true);
      expect(room.handAwardsPublished).toBe(false);
      f.dismiss();
      expect(room.state.pot).toBe(300_000);
      expect(f.chips()).toEqual(before);
      expect(f.wallets()).toEqual(conflict === 'otro ganador'
        ? [900_000, 1_190_000, 900_000] : [1_200_000, 900_000, 900_000]);
      expect(ledger(game)).toHaveLength(conflict === 'otro ganador' ? 5 : 4);
      expect(f.replay).not.toHaveBeenCalled();
      inventory(room);
      await vi.waitFor(() => expect(json(`select coalesce(jsonb_agg(metadata),'[]') from public.server_alerts
        where game_id=:'game' and category='settlement' and severity='critical'`, { game })).toEqual([
        { confirmed: [], unconfirmed: reference, notSent: [] },
      ]));
      expect(attempts).toBe(1);
    },
  );

  it('ID-27 reintenta el mismo identificador y rechaza otro payload con la misma referencia', async () => {
    const f = await setup([100_000, 100_000]);
    inventory(f.room);
    const winner = f.players[0].supabaseUserId;
    const reference = `id27-retry-${f.game}`;
    const initial = balance(winner);
    const entries = ledger(f.game).length;
    const award = () => SupabaseService.awardPot(winner, 95_000, 5_000, f.game, undefined,
      { operationId: reference, requireReceipt: true });
    expect(await award()).toMatchObject({ success: true });
    expect(await award()).toMatchObject({ success: true });
    expect(balance(winner)).toBe(initial + 95_000);
    expect(ledger(f.game)).toHaveLength(entries + 2);
    expect(await SupabaseService.awardPot(winner, 94_000, 5_000, f.game, undefined,
      { operationId: reference, requireReceipt: true })).toMatchObject({ success: false });
    expect(balance(winner)).toBe(initial + 95_000);
    expect(ledger(f.game)).toHaveLength(entries + 2);
  });

  const piqueReturns = [
    { name: 'pasador retirado', folds: [1] },
    { name: 'todos retirados', folds: [0, 1, 2] },
  ] as const;

  it.each(piqueReturns.flatMap(item => (['reembolso masivo', 'reset'] as const).map(path => ({ ...item, path }))))(
    'ID-27 devuelve el pique por aporte individual en $path ($name)', async ({ folds, path }) => {
      const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
      inventory(f.room);
      const { room, game } = f;
      folds.forEach(i => { f.players[i].isFolded = true; });
      const before = f.wallets();
      const entries = ledger(game).length;
      if (path === 'reset') room.resetRoomState();
      else room.refundAllActiveBets();
      await vi.waitFor(() => expect(f.wallets()).toEqual([before[0] + 80_000, before[1] + 120_000, before[2]]));
      expect(f.chips()).toEqual(f.wallets());
      expect(room.state.piquePot).toBe(0);
      expect(ledger(game)).toHaveLength(entries + 2);
    });

  it.each(piqueReturns)('ID-27 devuelve el pique por aporte individual al destruir la sala ($name)', async ({ folds }) => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    inventory(f.room);
    folds.forEach(i => { f.players[i].isFolded = true; });
    const before = f.wallets();
    f.room.onDispose();
    await vi.waitFor(() => expect(f.wallets()).toEqual([before[0] + 80_000, before[1] + 120_000, before[2]]));
    expect(f.chips()).toEqual(f.wallets());
    expect(f.room.state.piquePot).toBe(0);
  });

  it.each(['reembolso masivo', 'dispose'] as const)('ID-27 bloquea un pique no conciliable sin redistribuir (%s)', async path => {
    const f = await setup([100_000, 100_000], [80_000, 120_000]);
    inventory(f.room);
    const { room, game } = f;
    room.piqueContributions.set(f.players[1].id, 110_000); // suma 190.000 ≠ piquePot 200.000
    const wallets = f.wallets();
    const chips = f.chips();
    const entries = ledger(game);
    const refunds = () => calls.filter(c => c.name === 'process_ledger_entry' && c.args.p_game_id === game && c.args.p_type === 'refund');
    if (path === 'reembolso masivo') {
      room.refundAllActiveBets();
      expect(room.financialReviewLocked).toBe(true);
    } else {
      room.onDispose();
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(refunds()).toHaveLength(0);
    expect(f.wallets()).toEqual(wallets);
    expect(f.chips()).toEqual(chips);
    expect(ledger(game)).toEqual(entries);
  });

  it('ID-27 cierra una sola vez cuando el reloj de showdown se adelanta al mensaje', async () => {
    const f = await setup([100_000, 100_000]);
    inventory(f.room);
    const { room, game } = f;
    f.players[1].isFolded = true;
    room.state.phase = 'SHOWDOWN_WAIT';
    room.state.turnPlayerId = f.players[0].id;
    room.startShowdownAutoTimer();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => { const receipt = execute(); await gate; return receipt; };
    const attempts = () => calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    room.clock.currentTime -= 30_001;
    room.clock.tick();
    await vi.waitFor(() => expect(attempts()).toHaveLength(1));
    f.showMuck('hide'); // segundo cierre por mensaje mientras el premio está en vuelo
    expect(attempts()).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(f.chips()).toEqual([1_095_000, 900_000]));
    room.clock.currentTime -= 3_001;
    room.clock.tick();
    await vi.waitFor(() => expect(room.state.phase).toBe('LOBBY'));
    f.showMuck('hide');
    expect(attempts()).toHaveLength(1);
    expect(f.wallets()).toEqual(f.chips());
  });

  it('ID-27 no repite la liquidación con dos mensajes de cierre', async () => {
    const f = await setup([100_000, 100_000, 100_000]);
    inventory(f.room);
    const { room, game } = f;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => { const receipt = execute(); await gate; return receipt; };
    const attempts = () => calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game);
    void room.startPhase6Showdown();
    await vi.waitFor(() => expect(attempts()).toHaveLength(1));
    f.dismiss();
    f.dismiss();
    release();
    await vi.waitFor(() => expect(f.chips()).toEqual([1_190_000, 900_000, 900_000]));
    f.dismiss();
    expect(attempts()).toHaveLength(1);
    expect(f.wallets()).toEqual(f.chips());
  });

  it.each(['dispose', 'reset', 'reembolso masivo'] as const)('ID-27 no devuelve un premio pagado que sigue visible (%s)', async close => {
    const f = await setup([100_000, 100_000, 100_000]);
    inventory(f.room);
    const { room, game } = f;
    await room.startPhase6Showdown();
    expect(room.state.phase).toBe('SHOWDOWN');
    expect(room.handAwardsPublished).toBe(true);
    const wallets = f.wallets();
    const chips = f.chips();
    const entries = ledger(game);
    const refunds = () => calls.filter(c => c.name === 'process_ledger_entry' && c.args.p_game_id === game && c.args.p_type === 'refund');
    if (close === 'dispose') room.onDispose();
    else if (close === 'reset') { room.resetRoomState(); expect(room.state.phase).toBe('LOBBY'); }
    else { room.refundAllActiveBets(); expect(room.state.pot).toBe(300_000); }
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(refunds()).toHaveLength(0);
    expect(f.wallets()).toEqual(wallets);
    expect(f.chips()).toEqual(chips);
    expect(ledger(game)).toEqual(entries);
  });

  it('ID-27 no devuelve apuestas con un premio en vuelo al destruir la sala', async () => {
    const f = await setup([100_000, 100_000, 100_000]);
    inventory(f.room);
    const { room, game } = f;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    onTestFinished(() => { release(); awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (_, execute) => { const receipt = execute(); await gate; return receipt; };
    const chips = f.chips();
    void room.startPhase6Showdown();
    await vi.waitFor(() => expect(calls.filter(c => c.name === 'award_pot' && c.args.p_game_id === game)).toHaveLength(1));
    const entries = ledger(game);
    room.onDispose();
    release();
    await vi.waitFor(() => expect(room.closingAwardsInFlight).toBe(false));
    expect(f.chips()).toEqual(chips); // SQL avanzó; la sala no aplicó fichas sin acuse
    expect(f.wallets()).toEqual([1_190_000, 900_000, 900_000]);
    expect(ledger(game)).toEqual(entries);
    expect(calls.filter(c => c.name === 'process_ledger_entry' && c.args.p_game_id === game && c.args.p_type === 'refund')).toHaveLength(0);
  });

  it('ID-27 no repite el reembolso masivo al reintentarlo', async () => {
    const f = await setup([100_000, 100_000], [80_000, 120_000]);
    inventory(f.room);
    const { room } = f;
    const before = f.wallets();
    room.refundAllActiveBets();
    await vi.waitFor(() => expect(f.wallets()).toEqual([before[0] + 180_000, before[1] + 220_000]));
    const settled = ledger(f.game);
    room.refundAllActiveBets();
    room.onDispose();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(f.wallets()).toEqual([before[0] + 180_000, before[1] + 220_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(f.game)).toEqual(settled);
  });

  it('ID-27 bloquea el pique si un aportante ya no tiene asiento identificable', async () => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    inventory(f.room);
    const { room, game } = f;
    room.state.players.delete(f.players[1].id);
    const wallets = f.wallets();
    const entries = ledger(game);
    room.refundAllActiveBets();
    expect(room.financialReviewLocked).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(f.wallets()).toEqual(wallets);
    expect(ledger(game)).toEqual(entries);
  });

  it('ID-27 conserva el parcial confirmado y no redistribuye al cerrar', async () => {
    const f = await setup([100_000, 200_000, 300_000, 300_000]);
    inventory(f.room);
    const { room, players, game } = f;
    onTestFinished(() => { awardResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    awardResponse = async (args, execute) => args.p_winner_id === players[2].supabaseUserId
      ? Response.json({ error: 'Segundo lateral rechazado sin escribir' }, { status: 400 }) : execute();
    await room.startPhase6Showdown();
    expect(room.financialReviewLocked).toBe(true);
    const wallets = f.wallets();
    const chips = f.chips();
    const entries = ledger(game);
    room.refundAllActiveBets();
    room.resetRoomState();
    room.onDispose();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(f.wallets()).toEqual(wallets);
    expect(f.chips()).toEqual(chips);
    expect(ledger(game)).toEqual(entries);
  });

  const refundClosers = ['reembolso masivo', 'reset', 'dispose'] as const;
  function closeForRefund(room: MesaRoom, path: typeof refundClosers[number]) {
    if (path === 'reembolso masivo') return room.refundAllActiveBets();
    if (path === 'reset') return room.resetRoomState();
    return room.onDispose();
  }

  it.each(refundClosers)('E-008 cierre con devolución en %s no deja una mano resucitable al arrancar', async path => {
    const { room, players, game, opening, wallets, chips } = await setup([0, 0, 0], [500_000, 0, 0]);
    room.state.phase = 'PIQUE';
    room.recoveryRosterUserIds = players.map(p => p.supabaseUserId);
    room['recoveryGameSessionReady'] = true;
    expect(await room.persistRecoveryCheckpoint()).toBe(true);
    const pending = () => sql(`select count(*) from public.load_pending_game_recovery_checkpoints_v2()
      where game_id=:'game'`, { game }, true);
    expect(pending()).toBe('1');
    await closeForRefund(room, path);
    expect(sql("select status from public.games where id=:'game'", { game })).toBe('finished');
    expect(pending()).toBe('0');
    expect(wallets()).toEqual(opening);
    expect(chips()).toEqual(opening);
    expect(ledger(game)).toHaveLength(2);
    await room.onDispose();
    expect(ledger(game)).toHaveLength(2);
    expect(pending()).toBe('0');
  });

  it.each(refundClosers.flatMap(path => (['rechazo', 'acuse perdido'] as const).map(outcome => ({ path, outcome }))))(
    'ID-27 $path conserva la mano si falla el segundo reembolso ($outcome)', async ({ path, outcome }) => {
      const f = await setup([0, 0, 0], [80_000, 120_000, 40_000]);
      const { room, players, game } = f;
      const before = f.chips();
      const priorLedger = ledger(game);
      const notified = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const refunds = vi.spyOn(SupabaseService, 'refundPlayer');
      onTestFinished(() => { gate.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
      ledgerResponse = async (args, execute) => {
        if (args.p_type !== 'refund' || args.p_user_id !== players[1].supabaseUserId) return execute();
        if (outcome === 'acuse perdido') execute();
        notified.resolve();
        await gate.promise;
        if (outcome === 'rechazo') return Response.json({ error: 'Rechazo sin escritura' });
        throw new Error('Respuesta perdida después del commit');
      };

      const close = closeForRefund(room, path);
      await notified.promise;
      const held = { chips: f.chips(), phase: room.state.phase, pique: room.state.piquePot, tracked: room.piqueContributions.size };
      const expectedWallets = [1_000_000, outcome === 'rechazo' ? 880_000 : 1_000_000, 960_000];
      expect(f.wallets().slice(0, 2)).toEqual(expectedWallets.slice(0, 2));
      gate.resolve();
      await close;
      await Promise.allSettled(refunds.mock.results.map(r => r.value));
      expect(held).toEqual({ chips: before, phase: 'GUERRA', pique: 240_000, tracked: 3 });
      expect(f.chips()).toEqual(before);
      expect(f.wallets()).toEqual(expectedWallets);
      expect(room.state.piquePot).toBe(240_000);
      expect(room.financialReviewLocked).toBe(true);
      expect(ledger(game)).toHaveLength(priorLedger.length + (outcome === 'rechazo' ? 1 : 2));
      const refs = players.map(p => `refund-pique-${game}-${p.supabaseUserId}`);
      expect(room.currentTimeline).toContainEqual(expect.objectContaining({
        event: 'closing_awards_unconfirmed', confirmed: [refs[0]], unconfirmed: refs[1], notSent: [refs[2]],
      }));
      await closeForRefund(room, path);
      expect(refunds).toHaveBeenCalledTimes(2);
      inventory(room);
    });

  it.each(refundClosers)('ID-27 %s no devuelve parcialmente un principal con pique integrado', async path => {
    const f = await setup([100_000, 100_000], [80_000, 120_000]);
    const { room, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.resolvePiqueAfterApuesta4();
    expect([room.state.pot, room.state.piquePot]).toEqual([400_000, 0]);
    const before = f.wallets(), entries = ledger(game);
    const refunds = vi.spyOn(SupabaseService, 'refundPlayer');
    await closeForRefund(room, path);
    await Promise.allSettled(refunds.mock.results.map(r => r.value));
    expect(f.wallets()).toEqual(before);
    expect(f.chips()).toEqual(before);
    expect(ledger(game)).toEqual(entries);
    expect(refunds).not.toHaveBeenCalled();
    expect(room.state.pot).toBe(400_000);
    inventory(room);
  });

  it('ID-27 reset espera el lote mixto y no duplica al cruzarse con el reembolso masivo', async () => {
    const f = await setup([100_000, 100_000], [80_000, 120_000]);
    const { room, players, game } = f;
    const before = f.chips(), entries = ledger(game);
    const notified = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const refunds = vi.spyOn(SupabaseService, 'refundPlayer');
    onTestFinished(() => { gate.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    ledgerResponse = async (args, execute) => {
      const receipt = execute();
      if (args.p_type === 'refund' && args.p_amount_cents === 120_000 && args.p_user_id === players[1].supabaseUserId) {
        notified.resolve();
        await gate.promise;
      }
      return receipt;
    };
    const reset = room.resetRoomState();
    await notified.promise;
    void room.refundAllActiveBets();
    const held = { phase: room.state.phase, chips: f.chips(), tracked: room.piqueContributions.size };
    gate.resolve();
    await reset;
    await Promise.allSettled(refunds.mock.results.map(r => r.value));
    expect(held).toEqual({ phase: 'GUERRA', chips: before, tracked: 2 });
    expect(f.wallets()).toEqual([1_000_000, 1_000_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(room.state.phase).toBe('LOBBY');
    expect(ledger(game)).toHaveLength(entries.length + 4);
    expect(refunds).toHaveBeenCalledTimes(4);
  });

  it('ID-27 no permite premiar el pique si ya empezó su devolución', async () => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    const { room, players, game } = f;
    const client = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    room.state.phase = 'DESCARTE';
    players[0].passedWithJuego = true;
    handleLlevoJuego(room, client);
    const notified = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const awards = vi.spyOn(SupabaseService, 'awardPot');
    onTestFinished(() => { gate.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    ledgerResponse = async (args, execute) => {
      const receipt = execute();
      if (args.p_type === 'refund' && args.p_user_id === players[0].supabaseUserId) {
        notified.resolve();
        await gate.promise;
      }
      return receipt;
    };
    const refund = room.refundAllActiveBets();
    await notified.promise;
    handleDismissReveal(room, client);
    await Promise.allSettled(awards.mock.results.map(r => r.value));
    gate.resolve();
    await refund;
    expect(awards).not.toHaveBeenCalled();
    expect(f.wallets()).toEqual([1_000_000, 1_000_000, 1_000_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toHaveLength(4);
    expect(room.state.phase).toBe('LOBBY');
    inventory(room);
  });

  it('ID-27 no arma un reinicio de pique mientras el cierre devuelve ese aporte', async () => {
    const f = await setup([0, 0], [80_000, 0]);
    const { room, players, game } = f;
    room.state.phase = 'PIQUE';
    room.piqueRoundNo = 1;
    players[1].isFolded = true;
    const notified = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    onTestFinished(() => { gate.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    ledgerResponse = async (args, execute) => {
      const receipt = execute();
      if (args.p_type === 'refund') { notified.resolve(); await gate.promise; }
      return receipt;
    };
    const reset = room.resetRoomState();
    await notified.promise;
    const restart = room.restartPique();
    const overlapped = room.pendingPiqueSettlement !== null;
    gate.resolve();
    await reset;
    await restart;
    expect(overlapped).toBe(false);
    expect(room.financialReviewLocked).toBe(false);
    expect(room.state.phase).toBe('LOBBY');
    expect(f.wallets()).toEqual([1_000_000, 1_000_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toHaveLength(2);
  });

  it('ID-27 impide que el reloj de validación debite mientras el reset reembolsa', async () => {
    const f = await setup([0, 0], [80_000, 120_000]);
    const { room, players, game } = f;
    const client = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    room.startJuegoValidation(players, [players[0]]);
    handleJuegoValidationResponse(room, client, { action: 'call' });
    const notified = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    onTestFinished(() => { gate.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
    ledgerResponse = async (args, execute) => {
      const receipt = execute();
      if (args.p_type === 'refund' && args.p_user_id === players[0].supabaseUserId) {
        notified.resolve();
        await gate.promise;
      }
      return receipt;
    };
    const reset = room.resetRoomState();
    await notified.promise;
    const bets = vi.spyOn(SupabaseService, 'recordBet');
    room.clock.currentTime -= 30_001;
    room.clock.tick();
    await Promise.allSettled(bets.mock.results.map(r => r.value));
    gate.resolve();
    await reset;
    expect(bets).not.toHaveBeenCalled();
    expect(f.wallets()).toEqual([1_000_000, 1_000_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(room.state.phase).toBe('LOBBY');
    expect(ledger(game)).toHaveLength(4);
  });

  it('ID-27 dispose espera el diagnóstico del reembolso iniciado por reset', async () => {
    const f = await setup([0, 0], [80_000, 120_000]);
    const { room, players, game } = f;
    const confirmed = Promise.withResolvers<void>(), receipt = Promise.withResolvers<void>();
    const alertPending = Promise.withResolvers<void>(), persistAlert = Promise.withResolvers<void>();
    onTestFinished(() => {
      receipt.resolve(); persistAlert.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks();
    });
    ledgerResponse = async (args, execute) => {
      const actual = execute();
      if (args.p_type === 'refund') { confirmed.resolve(); await receipt.promise; }
      return actual;
    };
    const emit = AlertService.emitAsync.bind(AlertService);
    vi.spyOn(AlertService, 'emitAsync').mockImplementation(async payload => {
      if (payload.category === 'settlement') { alertPending.resolve(); await persistAlert.promise; }
      await emit(payload);
    });
    const reset = room.resetRoomState();
    await confirmed.promise;
    let disposed = false;
    const ending = Promise.resolve(room.onDispose()).then(() => { disposed = true; });
    receipt.resolve();
    await alertPending.promise;
    const finishedBeforeAlert = disposed;
    persistAlert.resolve();
    await ending;
    await reset;
    expect(finishedBeforeAlert).toBe(false);
    const refs = players.map(p => `refund-pique-${game}-${p.supabaseUserId}`);
    expect(json(`select coalesce(jsonb_agg(metadata),'[]') from public.server_alerts
      where game_id=:'game' and category='settlement'`, { game })).toEqual([
      { confirmed: refs.slice(0, 1), unconfirmed: null, notSent: refs.slice(1) },
    ]);
    expect(f.wallets()).toEqual([1_000_000, 880_000]);
    expect(f.chips()).toEqual([920_000, 880_000]);
    expect(ledger(game)).toHaveLength(3);
  });

  it.each(['PIQUE', 'APUESTA_4_CARTAS'] as const)(
    'ID-28 %s: salida consentida del actor sin aporte conserva el mazo y cede al sucesor',
    async phase => {
      const f = await setup([0, 0, 0, 0]);
      const { room, players, game } = f;
      onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
      room.state.phase = phase;
      if (phase === 'PIQUE') {
        for (const p of players) {
          const [a, b, ...remaining] = p.cards.split(',');
          room.setPlayerCards(p.id, [a, b].join(','));
          room.deck.push(...remaining);
        }
      }
      const [actor, next] = players;
      const before = { wallets: f.wallets(), ledger: ledger(game) };
      const request = { sessionId: actor.id } as Client;
      await room.onLeave(request, 4000);
      expect(room.state.players.has(actor.id)).toBe(false);
      expect(room.state.activeManoId).toBe(next.id);
      expect(room.state.turnPlayerId).toBe(next.id);
      expect(room.state.phase).toBe(phase);
      expect(f.wallets()).toEqual(before.wallets);
      expect(f.chips()).toEqual(before.wallets);
      expect(ledger(game)).toEqual(before.ledger);
      inventory(room);
    },
  );

  it('ID-28 APUESTA_4_CARTAS: desconectarse al borde del turno no pierde el reloj de decisión', async () => {
    const f = await setup([0, 100_000, 100_000]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    const [actor] = players;
    room.state.phase = 'APUESTA_4_CARTAS';
    const before = { wallets: f.wallets(), ledger: ledger(game), cards: actor.cards };
    const receipt = Promise.withResolvers<Client>();
    const reserve = vi.spyOn(room, 'allowReconnection').mockImplementation(
      () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
    );
    room.startTurnTimer();
    const send = vi.fn();
    const client = { sessionId: actor.id, send } as unknown as Client;
    const pause = vi.spyOn(room, 'clearTurnTimer');
    const drop = room.onLeave(client, 1006);
    const suspended = pause.mock.calls.length;
    const tick = vi.spyOn(room.clock, 'setTimeout');
    room.clock.currentTime -= 120_001;
    room.clock.tick();
    expect(reserve).toHaveBeenCalledWith(client, 60);
    receipt.resolve(client);
    await drop;
    expect(suspended).toBe(1);
    expect(actor.connected).toBe(true);
    expect(room.state.turnPlayerId).toBe(actor.id);
    expect(tick).toHaveBeenCalledWith(expect.any(Function), 120_000);
    expect(send).toHaveBeenCalledWith('private-cards', before.cards.split(','));
    expect(f.wallets()).toEqual(before.wallets);
    expect(f.chips()).toEqual(before.wallets);
    expect(ledger(game)).toEqual(before.ledger);
    inventory(room);
  });

  it('ID-28 SHOWDOWN_WAIT: la decisión de otro asiento no cancela el reloj del ganador', async () => {
    const f = await setup([100_000, 100_000, 100_000]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.state.phase = 'SHOWDOWN_WAIT';
    players.slice(1).forEach(p => { p.isFolded = true; });
    room.startShowdownAutoTimer();
    const timer = room.showdownAutoTimer;
    handleShowMuck(room, { sessionId: players[2].id } as Client, { action: 'hide' });
    expect(room.showdownAutoTimer).toBe(timer);
    expect(room.state.turnPlayerId).toBe(players[0].id);
    expect(f.wallets()).toEqual([900_000, 900_000, 900_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toHaveLength(3);
    inventory(room);
  });

  it('ID-28 SHOWDOWN_WAIT no liquida a los 30 s si el ganador sigue en gracia y solo paga al volver', async () => {
    const f = await setup([100_000, 100_000, 100_000]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    players.slice(1).forEach(p => { p.isFolded = true; });
    await room.startPhase6Showdown();
    expect(room.state.phase).toBe('SHOWDOWN_WAIT');
    const before = ledger(game);
    const client = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    const receipt = Promise.withResolvers<Client>();
    vi.spyOn(room, 'allowReconnection').mockImplementation(
      () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
    );
    const leave = room.onLeave(client, 1006);
    room.clock.currentTime -= 30_001;
    room.clock.tick();
    expect(room.state.phase).toBe('SHOWDOWN_WAIT');
    expect(room.showdownAutoTimer).toBeUndefined();
    expect(ledger(game)).toEqual(before);
    expect(f.wallets()).toEqual([900_000, 900_000, 900_000]);
    expect(f.chips()).toEqual(f.wallets());
    inventory(room);
    receipt.resolve(client);
    await leave;
    expect(room.showdownAutoTimer).toBeDefined();
    const award = vi.spyOn(room, 'awardPot');
    handleShowMuck(room, client, { action: 'hide' });
    handleShowMuck(room, client, { action: 'hide' });
    await Promise.all(award.mock.results.map(r => r.value));
    expect(award).toHaveBeenCalledTimes(1);
    const entries: { type: string }[] = ledger(game);
    expect(entries.filter(e => e.type === 'bet')).toEqual(before);
    const ref = `showdown-single-${game}-${players[0].id}`;
    expect(entries.filter(e => e.type !== 'bet')).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'win', amount_cents: 300_000, reference_id: `pot-win-${ref}` }),
      expect.objectContaining({ type: 'rake', amount_cents: 10_000, reference_id: `rake-${ref}` }),
    ]));
    expect(entries).toHaveLength(5);
    expect(f.wallets()).toEqual([1_190_000, 900_000, 900_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(room.state.phase).toBe('LOBBY');
  });

  it('ID-28 LOBBY vuelve a contar al recuperar el transporte que completaba el quórum', async () => {
    const f = await setup([0, 0, 0]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.state.phase = 'LOBBY';
    for (const p of players) {
      room.setPlayerCards(p.id, '');
      p.isReady = true;
    }
    room.deck = createDeck();
    room.state.turnPlayerId = '';
    const client = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    const receipt = Promise.withResolvers<Client>();
    vi.spyOn(room, 'allowReconnection').mockImplementation(
      () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
    );
    room.checkStartCountdown();
    expect(room.state.countdown).toBe(5);
    const leave = room.onLeave(client, 1006);
    expect(room.state.countdown).toBe(-1);
    receipt.resolve(client);
    await leave;
    expect(room.state.countdown).toBe(5);
    expect(f.wallets()).toEqual(f.chips());
    expect(ledger(game)).toHaveLength(0);
    inventory(room);
  });

  it('ID-28 PIQUE cede una sola vez si abandon llega antes del cierre consentido', async () => {
    const f = await setup([0, 0, 0]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    for (const p of players) {
      const cards = p.cards.split(',');
      room.setPlayerCards(p.id, cards.slice(0, 2).join(','));
      room.deck.push(...cards.slice(2));
    }
    const [, leaving, next] = players;
    room.state.phase = 'PIQUE';
    room.state.dealerId = leaving.id;
    room.state.activeManoId = room.state.turnPlayerId = leaving.id;
    const advance = vi.spyOn(room, 'advanceTurnPhase2');
    const client = { sessionId: leaving.id } as Client;
    handleAbandon(room, client);
    await room.onLeave(client, 4000);
    expect(advance).toHaveBeenCalledExactlyOnceWith(next.id);
    expect(room.state.activeManoId).toBe(next.id);
    expect(room.state.dealerId).toBe(next.id);
    expect(room.dealerRotatedThisGame).toBe(true);
    expect(room.state.turnPlayerId).toBe(next.id);
    expect(room.state.players.has(leaving.id)).toBe(false);
    expect(ledger(game)).toHaveLength(0);
    expect(f.wallets()).toEqual(f.chips());
    inventory(room);
  });

  it('ID-28 APUESTA_4_CARTAS no salta al sucesor que conserva su turno en gracia', async () => {
    const f = await setup([0, 0, 0]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    const [actor, successor, checked] = players;
    room.state.phase = 'APUESTA_4_CARTAS';
    checked.hasActed = true;
    const socket = { sessionId: successor.id, send: vi.fn() } as unknown as Client;
    const receipt = Promise.withResolvers<Client>();
    vi.spyOn(room, 'allowReconnection').mockImplementation(
      () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
    );
    const drop = room.onLeave(socket, 1006);
    await room.onLeave({ sessionId: actor.id } as Client, 4000);
    const awaited = [room.state.phase, room.state.turnPlayerId];
    receipt.resolve(socket);
    await drop;
    expect(awaited).toEqual(['APUESTA_4_CARTAS', successor.id]);
    expect(room.state.turnPlayerId).toBe(successor.id);
    expect(ledger(game)).toHaveLength(0);
    expect(f.wallets()).toEqual(f.chips());
    inventory(room);
  });

  it('ID-28 APUESTA_4_CARTAS concede gracia al titular antes de liquidar si era el último conectado', async () => {
    const f = await setup([0, 0], [80_000, 120_000]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.state.phase = 'APUESTA_4_CARTAS';
    players[1].connected = false;
    const socket = { sessionId: players[0].id, send: vi.fn() } as unknown as Client;
    const receipt = Promise.withResolvers<Client>();
    const reserve = vi.spyOn(room, 'allowReconnection').mockImplementation(
      () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
    );
    const before = ledger(game);
    const drop = room.onLeave(socket, 1006);
    receipt.resolve(socket);
    await drop;
    expect(reserve).toHaveBeenCalledWith(socket, 60);
    expect(room.state.phase).toBe('APUESTA_4_CARTAS');
    expect(room.state.turnPlayerId).toBe(players[0].id);
    expect(room.state.piquePot).toBe(200_000);
    expect(f.wallets()).toEqual([920_000, 880_000]);
    expect(f.wallets()).toEqual(f.chips());
    expect(ledger(game)).toEqual(before);
    inventory(room);
  });

  const openingDebitCases = (['PIQUE', 'APUESTA_4_CARTAS'] as const).flatMap(phase =>
    (['antes del acuse', 'al entregar el acuse'] as const).map(moment => ({ phase, moment })),
  );
  it.each(openingDebitCases)(
    'ID-28 $phase conserva al actor si abandona $moment',
    async ({ phase, moment }) => {
      const f = await setup([0, 0, 0]);
      const { room, players, game } = f;
      const debited = Promise.withResolvers<void>(), receipt = Promise.withResolvers<void>();
      onTestFinished(() => { receipt.resolve(); ledgerResponse = undefined; room.clock.clear(); vi.restoreAllMocks(); });
      room.state.phase = phase;
      if (phase === 'PIQUE') {
        for (const p of players) {
          const cards = p.cards.split(',');
          room.setPlayerCards(p.id, cards.slice(0, 2).join(','));
          room.deck.push(...cards.slice(2));
        }
      }
      const [actor] = players;
      const cards = actor.cards;
      if (phase === 'PIQUE' && moment === 'al entregar el acuse') {
        players.slice(1).forEach(p => { p.isFolded = p.hasActed = true; });
        room.piquePreBetPasserIds.add(players[1].id);
      }
      const client = { sessionId: actor.id, send: vi.fn() } as unknown as Client;
      if (moment === 'al entregar el acuse') {
        const recordBet = SupabaseService.recordBet.bind(SupabaseService);
        vi.spyOn(SupabaseService, 'recordBet').mockImplementation((...args) => {
          const bet = recordBet(...args);
          void bet.then(() => { queueMicrotask(() => handleAbandon(room, client)); });
          return bet;
        });
      }
      ledgerResponse = async (args, execute) => {
        const result = execute();
        if (args.p_type === 'bet') { debited.resolve(); await receipt.promise; }
        return result;
      };
      const bet = handlePlayerAction(room, client, { action: 'voy', amount: 500_000 });
      await debited.promise;
      if (moment === 'antes del acuse') {
        handleAbandon(room, client);
        expect(room.financialReviewLocked).toBe(true);
      }
      receipt.resolve();
      await bet;
      await room.onLeave(client, 4000);
      expect(room.financialReviewLocked).toBe(true);
      expect(room.state.players.get(actor.id)).toBe(actor);
      expect(actor.cards).toBe(cards);
      expect(room.state.activeManoId).toBe(actor.id);
      expect(room.state.turnPlayerId).toBe('');
      expect(f.wallets()).toEqual([500_000, 1_000_000, 1_000_000]);
      // PIQUE publica el acuse antes de ceder al llamador; la baja posterior
      // preserva ese aporte. En cuatro cartas la baja aún puede entrar antes
      // de la publicación y obliga a revisar el débito confirmado.
      const published = phase === 'PIQUE' && moment === 'al entregar el acuse' ? 500_000 : 0;
      expect(f.chips()).toEqual([1_000_000 - published, 1_000_000, 1_000_000]);
      expect(room.state.pot).toBe(0);
      expect(room.state.piquePot).toBe(published);
      if (published) {
        expect(room.piqueReopenActive).toBe(false);
        expect(players[1].isFolded).toBe(true);
      }
      expect(ledger(game)).toHaveLength(1);
      inventory(room);
    },
  );

  it.each(['sin mostrar', 'tras mostrar'] as const)('ID-28 conserva al ganador de pique integrado %s', async reveal => {
    const f = await setup([0, 0, 0], [0, 80_000, 120_000]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    room.state.phase = 'APUESTA_4_CARTAS';
    room.resolvePiqueAfterApuesta4();
    players.slice(1).forEach(p => { p.isFolded = true; });
    await room.startPhase6Showdown();
    expect(room.state.phase).toBe('SHOWDOWN_WAIT');
    const before = ledger(game);
    const client = { sessionId: players[0].id } as Client;
    if (reveal === 'tras mostrar') {
      handleShowMuck(room, client, { action: 'show' });
      expect(room.state.phase).toBe('SHOWDOWN');
    }
    await room.onLeave(client, 4000);
    if (reveal === 'tras mostrar') handleDismissShowdown(room, { sessionId: players[1].id } as Client);
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.get(players[0].id)).toBe(players[0]);
    expect(room.state.pot).toBe(200_000);
    expect(f.wallets()).toEqual([1_000_000, 920_000, 880_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toEqual(before);
    inventory(room);
  });

  it.each(['completa el check', 'sale definitivamente'] as const)(
    'ID-28 cuatro cartas preserva al rival en gracia si el último conectado %s',
    async outcome => {
      const checking = outcome === 'completa el check';
      const f = await setup([0, 0], [checking ? 80_000 : 0, 120_000]);
      const { room, players, game } = f;
      onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
      const [actor, rival] = players;
      room.state.phase = 'APUESTA_4_CARTAS';
      rival.hasActed = checking;
      if (!checking) room.state.turnPlayerId = rival.id;
      const transport = (p: Player) => ({ sessionId: p.id, send: vi.fn() }) as unknown as Client;
      const receipt = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection').mockImplementation(
        () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
      );
      const before = ledger(game);
      const drop = room.onLeave(transport(rival), 1006);
      if (outcome === 'completa el check') await handlePlayerAction(room, transport(actor), { action: 'paso' });
      else await room.onLeave(transport(actor), 4000);
      const duringGrace = { phase: room.state.phase, chips: f.chips(), wallet: f.wallets(), entries: ledger(game) };
      // Durante la espera no puede empezar el cierre de los 3 s de cuatro cartas.
      room.clock.currentTime -= 3_001;
      room.clock.tick();
      const afterThreeSeconds = room.state.phase;
      receipt.resolve(transport(rival));
      await drop;
      expect(duringGrace.entries).toEqual(before);
      expect(duringGrace.chips).toEqual([checking ? 920_000 : 1_000_000, 880_000]);
      expect(duringGrace.wallet).toEqual(duringGrace.chips);
      expect(afterThreeSeconds).not.toBe('LOBBY');
      expect(room.state.players.get(rival.id)).toBe(rival);
      expect(rival.connected).toBe(true);
      if (!checking) expect(room.state.players.has(actor.id)).toBe(false);
      inventory(room);
    },
  );

  it('ID-28 JUEGO_VALIDACION vence a los 30 s sin consumir la reserva de 60 s', async () => {
    const f = await setup([0, 0, 0], [80_000, 120_000, 0]);
    const { room, players, game } = f;
    room.autoDispose = false;
    onTestFinished(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
      room.clock.clear();
      vi.restoreAllMocks();
    });
    const [actor] = players;
    room.state.turnPlayerId = '';
    room.startJuegoValidation(players, [actor]);
    const before = ledger(game);
    const token = 'validation-reconnect';
    const client = { sessionId: actor.id, reconnectionToken: token, send: vi.fn() } as unknown as Client;
    const reserve = vi.spyOn(room, 'allowReconnection');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const drop = room.onLeave(client, 1006);
    await vi.advanceTimersByTimeAsync(30_000);
    room.clock.currentTime -= 30_001;
    room.clock.tick();
    const afterValidation = [room.state.phase, room.state.piquePot, room.state.pot];
    const stillReserved = room.hasReservedSeat(actor.id, token);
    await vi.advanceTimersByTimeAsync(29_999);
    reserve.mock.results[0].value.resolve(client);
    await drop;
    expect(afterValidation).toEqual(['DESCARTE', 0, 200_000]);
    expect(stillReserved).toBe(true);
    expect(actor.connected).toBe(true);
    expect(room.state.players.get(actor.id)).toBe(actor);
    expect(room.checkReconnectionToken(token)).toBeUndefined();
    expect(ledger(game)).toEqual(before);
    expect(f.wallets()).toEqual(f.chips());
    inventory(room);
  });

  it('ID-28 no cierra cuatro cartas si ambos caen mientras llega la devolución del exceso', async () => {
    const f = await setup([200_000, 100_000], [], [1]);
    const { room, players, game } = f;
    const returned = Promise.withResolvers<void>(), receipt = Promise.withResolvers<void>();
    const reserves = players.map(() => Promise.withResolvers<Client>());
    const clients = players.map(p => ({ sessionId: p.id, send: vi.fn() }) as unknown as Client);
    onTestFinished(() => {
      receipt.resolve();
      reserves.forEach((reserve, i) => reserve.resolve(clients[i]));
      ledgerResponse = undefined;
      room.clock.clear();
      vi.restoreAllMocks();
    });
    room.state.phase = 'APUESTA_4_CARTAS';
    room.state.currentMaxBet = 200_000;
    players.forEach(p => { p.roundBet = p.totalMainBet; p.hasActed = true; });
    ledgerResponse = async (args, execute) => {
      const result = execute();
      if (args.p_type === 'refund') { returned.resolve(); await receipt.promise; }
      return result;
    };
    vi.spyOn(room, 'allowReconnection').mockImplementation(client => (
      reserves[clients.indexOf(client)].promise as ReturnType<MesaRoom['allowReconnection']>
    ));
    const advance = room.advanceTurnBetting(undefined, room.getNextPhaseCallback('APUESTA_4_CARTAS'));
    await returned.promise;
    const drops = clients.map(client => room.onLeave(client, 1006));
    receipt.resolve();
    await advance;
    const duringGrace = { phase: room.state.phase, locked: room.financialReviewLocked, pot: room.state.pot };
    expect(duringGrace).toEqual({ phase: 'APUESTA_4_CARTAS', locked: false, pot: 200_000 });
    expect(f.wallets()).toEqual([900_000, 0]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toHaveLength(3);
    inventory(room);
    // Restituir sin disparar el siguiente cierre en plena aserción.
    room.lockForFinancialReview('Fin de la prueba de gracia.');
    reserves.forEach((reserve, i) => reserve.resolve(clients[i]));
    await Promise.all(drops);
  });

  it('ID-28 no aplica a cuatro cartas un mensaje que se encoló durante el reparto', async () => {
    const f = await setup([0, 0, 0]);
    const { room, players, game } = f;
    onTestFinished(() => { room.clock.clear(); vi.restoreAllMocks(); });
    const gate = Promise.withResolvers<void>();
    room.actionQueue = gate.promise;
    room.state.phase = 'COMPLETAR';
    room.state.turnPlayerId = '';
    const actor = players[0];
    const action = handlePlayerAction(room, { sessionId: actor.id, send: vi.fn() } as unknown as Client,
      { action: 'voy', amount: 500_000 });
    room.state.phase = 'APUESTA_4_CARTAS';
    room.state.turnPlayerId = actor.id;
    gate.resolve();
    await action;
    expect(room.state.turnPlayerId).toBe(actor.id);
    expect(room.state.pot).toBe(0);
    expect(f.wallets()).toEqual([1_000_000, 1_000_000, 1_000_000]);
    expect(f.chips()).toEqual(f.wallets());
    expect(ledger(game)).toHaveLength(0);
    inventory(room);
  });

  type LeaveRow = {
    phase: string;
    variant?: string;
    cards?: number;
    deal?: boolean;
    turn?: boolean;
    main?: number[];
    pique?: number[];
    hold?: readonly number[];
  };
  // Los índices 3/0/1 son titular, siguiente circular y tercero cuando hay
  // turno. En ventanas simultáneas o de reparto solo son posiciones del roster.
  const leaveRows: LeaveRow[] = [
    { phase: 'LOBBY', cards: 0 },
    { phase: 'STARTING', cards: 0 },
    { phase: 'BARAJANDO', cards: 0, deal: true, hold: [3, 0, 1] },
    { phase: 'SORTEO_MANO', cards: 1, deal: true, hold: [3, 0, 1] },
    { phase: 'PIQUE_DEAL', cards: 1, deal: true, hold: [3, 0, 1] },
    { phase: 'PIQUE', cards: 2, turn: true },
    { phase: 'PIQUE', variant: 'con dos aportantes', cards: 2, turn: true, pique: [0, 80_000, 0, 120_000], hold: [1, 3] },
    { phase: 'PIQUE_REVEAL', variant: 'doble botada', cards: 2 },
    { phase: 'PIQUE_REVEAL', variant: 'Llevo Juego', pique: [0, 0, 80_000, 120_000], hold: [3] },
    { phase: 'COMPLETAR', cards: 3, deal: true, hold: [3, 0, 1] },
    { phase: 'APUESTA_4_CARTAS', turn: true },
    { phase: 'JUEGO_VALIDACION', main: [100_000, 100_000, 0, 100_000], hold: [3, 0, 1] },
    { phase: 'DESCARTE', turn: true },
    { phase: 'COMPLETAR_DESCARTE', hold: [3, 0] },
    { phase: 'REVELAR_CARTA', main: [0, 100_000, 100_000, 100_000], hold: [3, 1] },
    { phase: 'GUERRA', turn: true },
    { phase: 'CANTICOS', turn: true },
    { phase: 'DECLARAR_JUEGO', turn: true },
    { phase: 'GUERRA_JUEGO', turn: true },
    { phase: 'GUERRA_LATERAL', main: [300_000, 300_000, 0, 100_000], hold: [3, 0, 1] },
    { phase: 'SHOWDOWN', variant: 'principal pagado', main: [100_000, 100_000, 100_000, 100_000] },
    { phase: 'SHOWDOWN', variant: 'pique intermedio', pique: [0, 0, 80_000, 120_000], hold: [3] },
    { phase: 'SHOWDOWN_WAIT', main: [100_000, 100_000, 100_000, 100_000], hold: [3, 0, 1] },
  ];

  describe('ID-28 reserva de Colyseus por fase', () => {
    for (const row of leaveRows) {
      describe(`${row.phase}${row.variant ? ` (${row.variant})` : ''}`, () => {
        // El sorteo inicial requiere tres; H2 requiere corto y dos laterales.
        const requiresThree = ['STARTING', 'SORTEO_MANO', 'GUERRA_LATERAL'].includes(row.phase);
        const cases = [2, 3, 4, 5, 6, 7].filter(n => !requiresThree || n >= 3).flatMap(n =>
          (n === 2 ? [3, 0] : [3, 0, 1]).flatMap(role => (['consentida', 1_000, 59_999, 60_000] as const).map(outcome => ({
            n, role, outcome, mode: typeof outcome === 'number' ? `${outcome} ms` : outcome,
          }))),
        );

        it.each(cases)('N=$n, posición $role · $mode', async ({ n, role, outcome }) => {
          const amounts = ([next, third, others, last] = [0, 0, 0, 0]) =>
            n === 2 ? [row.variant === 'con dos aportantes' && next === 0 ? third : next, last]
              : [next, third, ...Array<number>(n - 3).fill(others), last];
          const lateral = row.phase === 'GUERRA_LATERAL';
          const f = await setup(amounts(row.main), amounts(row.pique), lateral ? [n - 1] : false);
          const { room, game, players } = f;
          room.autoDispose = false;
          onTestFinished(() => {
            if (vi.isFakeTimers()) { vi.clearAllTimers(); vi.useRealTimers(); }
            room.clock.clear();
            vi.restoreAllMocks();
          });
          const [next, third] = players;
          const mano = players[n - 1];
          const dealer = players[n - 2];
          const actor = role === 3 ? mano : role === 0 ? next : third;
          room.state.dealerId = dealer.id;
          // En turnos ordinarios alterna titular Mano y titular que no es Mano.
          room.state.activeManoId = row.turn && n % 2 === 1 ? next.id : mano.id;
          room.state.phase = row.phase;
          if (n === 2 && row.phase !== 'LOBBY') room.state.isFirstGame = false;
          room.state.turnPlayerId = row.turn ? mano.id : '';
          function hand(player: Player, count: number) {
            const cards = player.cards.split(',').filter(Boolean);
            room.setPlayerCards(player.id, cards.slice(0, count).join(','));
            room.deck.push(...cards.slice(count));
          }
          const cardCount = row.cards;
          if (cardCount !== undefined) players.forEach(p => hand(p, cardCount));
          if (row.deal) registerDeal(room, row.phase, players);
          const client = (p: Player) => ({ sessionId: p.id, reconnectionToken: `token-${p.id}`, send: vi.fn(), leave: vi.fn() });
          if (row.phase === 'LOBBY' || row.phase === 'STARTING') {
            room.state.activeManoId = '';
            if (row.phase === 'STARTING') {
              players.forEach(p => { p.isReady = true; });
              room.startNewGame();
            }
          }
          if (row.phase === 'PIQUE' && row.pique) (n === 2 ? next : third).hasActed = true;
          if (row.phase === 'PIQUE_REVEAL') {
            room.state.turnPlayerId = mano.id;
            if (row.variant === 'doble botada') {
              mano.revealedCards = mano.cards;
              mano.isFolded = true;
              hand(mano, 0);
            } else {
              room.state.phase = 'DESCARTE';
              mano.passedWithJuego = true;
              handleLlevoJuego(room, client(mano) as unknown as Client);
            }
          }
          if (row.phase === 'JUEGO_VALIDACION') room.startJuegoValidation(players, [mano]);
          if (row.phase === 'COMPLETAR_DESCARTE') {
            for (const p of [mano, next]) {
              p.pendingDiscardCards = [p.cards.split(',')[3]];
              hand(p, 3);
            }
            registerDeal(room, row.phase, [mano, next]);
          }
          if (row.phase === 'REVELAR_CARTA') {
            room.state.phase = 'COMPLETAR_DESCARTE';
            room.startPhaseRevealBottomCard();
          }
          if (row.phase === 'GUERRA_JUEGO') players.forEach((p, i) => { p.declaredJuego = n < 4 || i !== 1; });
          if (lateral) {
            const hands = ['5-C,6-C,7-C,1-B', '3-C,4-C,2-B,1-E', '1-O,2-O,3-O,4-O'];
            const contenders = [next, third, mano];
            contenders.forEach((p, i) => room.setPlayerCards(p.id, hands[i]));
            room.deck = createDeck().filter(card => !hands.some(h => h.split(',').includes(card)));
            for (const p of players.slice(2, -1)) {
              p.isFolded = true;
              room.setPlayerCards(p.id, room.deck.splice(0, 4).join(','));
            }
            room.recoveryRosterUserIds = players.map(p => p.supabaseUserId);
            room['recoveryGameSessionReady'] = true;
            room.startPhaseDeclararJuego();
            for (const p of [mano, next, third]) {
              handleDeclararJuego(room, client(p) as unknown as Client, { tiene: p === mano });
            }
          }
          if (row.variant === 'principal pagado') await room.startPhase6Showdown();
          if (row.variant === 'pique intermedio') {
            room.state.phase = 'APUESTA_4_CARTAS';
            mano.isFolded = mano.passedWithJuego = true;
            room.resolvePiqueAfterApuesta4();
          }
          if (row.phase === 'SHOWDOWN_WAIT') {
            players.slice(0, -1).forEach(p => { p.isFolded = true; });
            await room.startPhase6Showdown();
          }
          if (row.turn) room.startTurnTimer();
          expect(room.state.phase).toBe(row.phase);
          const physicalCards = () => [
            ...room.deck, ...room.getPlayers().flatMap(p => p.cards.split(',').filter(Boolean)),
            ...[room.state.bottomCard].filter(Boolean),
          ].sort();
          expect(physicalCards()).toEqual(createDeck().sort());
          const before = {
            wallets: f.wallets(), ledger: ledger(game), chips: f.chips(), cards: actor.cards,
            phase: room.state.phase, turn: room.state.turnPlayerId, mano: room.state.activeManoId, deck: [...room.deck],
            pot: room.state.pot, pique: room.state.piquePot,
          };
          const socket = client(actor);
          const transport = socket as unknown as Client;
          const reserve = vi.spyOn(room, 'allowReconnection');
          if (outcome === 'consentida') {
            await room.onLeave(transport, 4000);
            expect(reserve).not.toHaveBeenCalled();
          } else {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const leave = room.onLeave(transport, 1006);
            expect(reserve).toHaveBeenCalledWith(transport, 60);
            await vi.advanceTimersByTimeAsync(Math.min(outcome, 59_999));
            expect(room.hasReservedSeat(actor.id, socket.reconnectionToken)).toBe(true);
            expect(room.state.players.get(actor.id)).toBe(actor);
            expect(actor.connected).toBe(false);
            expect(room.state.turnPlayerId).toBe(before.turn);
            expect(room.state.activeManoId).toBe(before.mano);
            expect(room.deck).toEqual(before.deck);
            if (outcome === 60_000) {
              await vi.advanceTimersByTimeAsync(1);
            } else {
              const replacement = { ...client(actor), reconnectionToken: `new-${actor.id}` };
              reserve.mock.results[0].value.resolve(replacement as unknown as Client);
              await leave;
              expect(room.clientMap.get(actor.id)).toBe(replacement);
              expect(actor.connected).toBe(true);
              if (before.cards && before.phase !== 'LOBBY') {
                expect(replacement.send).toHaveBeenCalledWith('private-cards', before.cards.split(','));
              }
              await vi.advanceTimersByTimeAsync(60_000 - outcome);
            }
            await leave;
            expect(room.checkReconnectionToken(`token-${actor.id}`)).toBeUndefined();
          }
          const final = outcome === 'consentida' || outcome === 60_000;
          const hold = final && (row.hold?.includes(role) === true
            || (role === 0 && n === 2 && row.variant === 'con dos aportantes'));
          // Con dos, el fin de una ronda competitiva no inventa un turno
          // entre el único jugador restante y nadie.
          const lastRivalLeft = final && !hold && role === 3 && n === 2
            && ['APUESTA_4_CARTAS', 'GUERRA', 'CANTICOS', 'DECLARAR_JUEGO', 'GUERRA_JUEGO'].includes(row.phase);
          expect(room.financialReviewLocked).toBe(hold);
          if (!final || hold) {
            expect(room.state.players.get(actor.id)).toBe(actor);
            expect(actor.cards).toBe(before.cards);
            expect(room.state.activeManoId).toBe(before.mano);
          } else {
            expect(room.state.players.has(actor.id)).toBe(false);
            expect(room.seatOrder).not.toContain(actor.id);
            expect(room.clientMap.has(actor.id)).toBe(false);
            if (row.turn && role === 3 && !lastRivalLeft) expect(room.state.turnPlayerId).toBe(next.id);
          }
          if (hold) expect(room.state.turnPlayerId).toBe('');
          if (lastRivalLeft) {
            expect(room.state.turnPlayerId).toBe('');
            if (row.phase === 'APUESTA_4_CARTAS') {
              expect(room.apuesta4DismissBlocked).toBe(true);
              expect(physicalCards()).toEqual(createDeck().sort());
              room.clock.currentTime -= 3_001;
              room.clock.tick();
              expect(room.state.phase).toBe('LOBBY');
            } else {
              expect(room.state.phase).toBe('SHOWDOWN');
            }
          }
          if (!final || (!row.turn && !hold)) {
            const exitsIntro = final && row.phase === 'STARTING';
            const exitsReveal = final && row.variant === 'doble botada' && role === 3;
            expect(room.state.phase).toBe(exitsIntro ? 'LOBBY' : exitsReveal ? 'PIQUE' : before.phase);
          }
          expect([room.state.pot, room.state.piquePot]).toEqual([before.pot, before.pique]);
          const afterWallets = f.wallets();
          expect(afterWallets).toEqual(before.wallets);
          expect(f.chips()).toEqual(before.chips);
          expect(f.chips()).toEqual(afterWallets);
          expect(ledger(game)).toEqual(before.ledger);
          if (!lastRivalLeft || room.state.phase !== 'LOBBY') expect(physicalCards()).toEqual(createDeck().sort());
        });
      });
    }
  });

  describe('ID-29 PIQUE: reloj, reapertura, único Voy en gracia y bloqueo', () => {
    const piqueSetup = async (count: number, opts?: { manoIdx?: number; minPique?: number; short?: number[] }) => {
      const f = await setup(Array<number>(count).fill(0), [], opts?.short ?? false);
      const { room, players } = f;
      room.autoDispose = false;
      room.state.phase = 'PIQUE';
      room.state.minPique = opts?.minPique ?? 500_000;
      room.state.currentMaxBet = 0;
      room.piqueRoundNo = 1;
      if (count === 2) room.state.isFirstGame = false;
      room.recoveryRosterUserIds = players.map(p => p.supabaseUserId);
      room['recoveryGameSessionReady'] = true;
      for (const p of players) {
        const cards = p.cards.split(',').filter(Boolean);
        room.setPlayerCards(p.id, cards.slice(0, 2).join(','));
        room.deck.push(...cards.slice(2));
      }
      const manoIdx = opts?.manoIdx ?? 0;
      room.state.dealerId = room.state.activeManoId = room.state.turnPlayerId = players[manoIdx].id;
      const clients = players.map(p => {
        const c = { sessionId: p.id, reconnectionToken: `pique-tok-${p.id}`, send: vi.fn(), leave: vi.fn() } as unknown as Client;
        room.clientMap.set(p.id, c);
        return c;
      });
      inventory(room);
      return { ...f, clients };
    };

    const cleanupPique = (room: MesaRoom) => {
      if (vi.isFakeTimers()) { vi.clearAllTimers(); vi.useRealTimers(); }
      ledgerResponse = undefined;
      room.clock.clear();
      vi.restoreAllMocks();
    };

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-29 PIQUE detiene y rearma reloj en gracia (N=%i, Mano y no Mano)',
      async n => {
        const manoIdx = n % 2 === 1 ? n - 1 : 0;
        const f = await piqueSetup(n, { manoIdx });
        const { room, players, clients, game } = f;
        onTestFinished(() => cleanupPique(room));

        const actor = players[manoIdx];
        const actorClient = clients[manoIdx];
        const nextIdx = (manoIdx + 1) % n;
        const next = players[nextIdx];
        const nextClient = clients[nextIdx];

        room.startTurnTimer();
        expect(room.turnTimer).toBeDefined();
        const reserve = vi.spyOn(room, 'allowReconnection');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        // 1. Actor actual cae en gracia: se detiene el reloj y 120 s no lo vuelven pasador.
        const dropActor = room.onLeave(actorClient, 1006);
        expect(reserve).toHaveBeenCalledWith(actorClient, 60);
        expect(room.turnTimer).toBeUndefined();
        room.clock.currentTime -= 120_001;
        room.clock.tick();
        expect(actor.isFolded).toBe(false);
        expect(actor.hasActed).toBe(false);
        expect(room.piquePassPlayerIds.has(actor.id)).toBe(false);
        expect(room.state.turnPlayerId).toBe(actor.id);

        // Vuelve al límite de 59.999 ms: rearma el reloj de 120 s y puede ir de Voy en SQL.
        await vi.advanceTimersByTimeAsync(59_999);
        const tick = vi.spyOn(room.clock, 'setTimeout');
        reserve.mock.results[0].value.resolve(actorClient);
        await dropActor;
        expect(actor.connected).toBe(true);
        expect(room.state.turnPlayerId).toBe(actor.id);
        expect(tick).toHaveBeenCalledWith(expect.any(Function), 120_000);
        expect(ledger(game)).toHaveLength(0);

        // 2. Siguiente asiento (no Mano) cae antes de su turno; actor hace Voy → turno espera sin reloj.
        const dropNext = room.onLeave(nextClient, 1006);
        await handlePlayerAction(room, actorClient, { action: 'voy', amount: 500_000 });
        expect(room.state.piquePot).toBe(500_000);
        expect(room.state.turnPlayerId).toBe(next.id);
        expect(room.turnTimer).toBeUndefined();
        expect(room.piquePassPlayerIds.has(next.id)).toBe(false);

        // Al volver el no-Mano, se rearma su reloj y puede igualar para completar.
        await vi.advanceTimersByTimeAsync(1_000);
        reserve.mock.results[1].value.resolve(nextClient);
        await dropNext;
        expect(next.connected).toBe(true);
        expect(room.turnTimer).toBeDefined();
        expect(f.wallets()).toEqual(f.chips());
        expect(ledger(game)).toHaveLength(1);
        inventory(room);
      },
    );

    it('ID-29 PIQUE no reactiva el reloj tras rechazo de recordBet si el actor cayó en gracia', async () => {
      const f = await piqueSetup(3);
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      ledgerResponse = async (args) => {
        if (args.p_type === 'bet') {
          started.resolve();
          await finish.promise;
          return Response.json({ success: false, error: 'temporary_rejection' });
        }
        return Response.json({ success: true });
      };
      const receipt = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection').mockImplementation(
        () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
      );

      room.startTurnTimer();
      const bet = handlePlayerAction(room, clients[0], { action: 'voy', amount: 500_000 });
      await started.promise;
      const drop = room.onLeave(clients[0], 1006);
      finish.resolve();
      await bet;

      expect(players[0].connected).toBe(false);
      expect(room.state.turnPlayerId).toBe(players[0].id);
      expect(room.turnTimer).toBeUndefined();
      expect(room.state.piquePot).toBe(0);
      expect(ledger(game)).toHaveLength(0);
      expect(f.wallets()).toEqual(f.chips());
      inventory(room);

      receipt.resolve(clients[0]);
      await drop;
      expect(room.turnTimer).toBeDefined();
    });

    it('ID-29 PIQUE preserva la mano en curso si el último conectado sale consentido con rivales en gracia', async () => {
      const f = await piqueSetup(3);
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      await handlePlayerAction(room, clients[0], { action: 'voy', amount: 500_000 });
      const before = { wallets: f.wallets(), ledger: ledger(game), cards0: players[0].cards, cards1: players[1].cards };
      const r0 = Promise.withResolvers<Client>();
      const r1 = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection')
        .mockImplementationOnce(() => r0.promise as ReturnType<MesaRoom['allowReconnection']>)
        .mockImplementationOnce(() => r1.promise as ReturnType<MesaRoom['allowReconnection']>);

      const drop0 = room.onLeave(clients[0], 1006);
      const drop1 = room.onLeave(clients[1], 1006);
      await room.onLeave(clients[2], 4000);

      expect(room.state.phase).toBe('PIQUE');
      expect(room.state.piquePot).toBe(500_000);
      expect(room.state.players.has(players[2].id)).toBe(false);
      expect(room.state.players.get(players[0].id)).toBe(players[0]);
      expect(room.state.players.get(players[1].id)).toBe(players[1]);
      expect(players[0].cards).toBe(before.cards0);
      expect(players[1].cards).toBe(before.cards1);
      expect(room.state.turnPlayerId).toBe(players[1].id);
      expect(room.turnTimer).toBeUndefined();
      expect(f.wallets()).toEqual(before.wallets);
      expect(f.chips()).toEqual(before.wallets);
      expect(ledger(game)).toEqual(before.ledger);
      inventory(room);

      r0.resolve(clients[0]);
      r1.resolve(clients[1]);
      await Promise.all([drop0, drop1]);
      expect(room.turnTimer).toBeDefined();
    });

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-29 PIQUE reabre con pasador pre-apuesta en gracia: vuelve y decide o expira sin banda (N=%i)',
      async n => {
        for (const mode of ['vuelve-voy', 'expira'] as const) {
          const manoIdx = n === 7 ? 6 : 0;
          const f = await piqueSetup(n, { manoIdx });
          const { room, players, clients, game } = f;
          onTestFinished(() => cleanupPique(room));

          const passerIdx = manoIdx;
          const voyIdx = (manoIdx + 1) % n;
          const passer = players[passerIdx];
          const voy = players[voyIdx];

          // Mano pasa antes del precio y cae en gracia.
          await handlePlayerAction(room, clients[passerIdx], { action: 'paso' });
          expect(room.piquePreBetPasserIds.has(passer.id)).toBe(true);
          const reserve = vi.spyOn(room, 'allowReconnection');
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          const drop = room.onLeave(clients[passerIdx], 1006);

          // Siguiente hace Voy (500.000) y el resto pasa post-apuesta → reabre al pasador en gracia.
          await handlePlayerAction(room, clients[voyIdx], { action: 'voy', amount: 500_000 });
          for (let step = 2; step < n; step++) {
            const idx = (manoIdx + step) % n;
            await handlePlayerAction(room, clients[idx], { action: 'paso' });
          }

          expect(room.piqueReopenActive).toBe(true);
          expect(room.piqueReopenPendingIds.has(passer.id)).toBe(true);
          expect(room.piquePassPlayerIds.has(passer.id)).toBe(false);
          expect(room.state.turnPlayerId).toBe(passer.id);
          expect(room.turnTimer).toBeUndefined();
          inventory(room);

          if (mode === 'vuelve-voy') {
            await vi.advanceTimersByTimeAsync(59_999);
            reserve.mock.results[0].value.resolve(clients[passerIdx]);
            await drop;
            expect(room.turnTimer).toBeDefined();
            await handlePlayerAction(room, clients[passerIdx], { action: 'voy', amount: 500_000 });
            expect(room.state.phase).toBe('COMPLETAR');
            expect(room.state.piquePot).toBe(1_000_000);
            const expectedWallets = players.map((_, i) => (i === passerIdx || i === voyIdx ? 500_000 : 1_000_000));
            expect(f.wallets()).toEqual(expectedWallets);
            expect(f.chips()).toEqual(expectedWallets);
            inventory(room);
          } else {
            await vi.advanceTimersByTimeAsync(60_000);
            await drop;
            await room.piqueSettlementInFlight;

            // El pasador expirado NO paga banda por desconexión y sus cartas vuelven al mazo.
            expect(room.state.players.has(passer.id)).toBe(false);
            expect(room.piquePassPlayerIds.has(passer.id)).toBe(false);
            expect(room.state.piquePot).toBe(0);
            const postBetPassers = n - 2;
            const expectedPhase = n >= 3 ? 'BARAJANDO' : 'LOBBY';
            expect(room.state.phase).toBe(expectedPhase);
            const expectedWallets = players.map((_, i) => {
              if (i === passerIdx) return 1_000_000; // 0 banda por desconexión
              if (i === voyIdx) return 1_000_000 + postBetPassers * 200_000;
              return 800_000; // pasadores post-apuesta sí pagan banda
            });
            expect(f.wallets()).toEqual(expectedWallets);
            expect(f.chips().filter((_, i) => i !== passerIdx)).toEqual(expectedWallets.filter((_, i) => i !== passerIdx));
            const sumDelta = expectedWallets.reduce((sum, w) => sum + (w - 1_000_000), 0);
            expect(sumDelta).toBe(0);
            inventory(room);
          }
          cleanupPique(room);
        }
      },
    );

    it('ID-29 PIQUE reabre omitiendo al pasador pre-apuesta que ya salió consentido', async () => {
      const f = await piqueSetup(4);
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      // P0 y P1 pasan pre-apuesta; P0 sale consentido antes de la apuesta de P2.
      await handlePlayerAction(room, clients[0], { action: 'paso' });
      await handlePlayerAction(room, clients[1], { action: 'paso' });
      await room.onLeave(clients[0], 4000);
      expect(room.piquePreBetPasserIds.has(players[0].id)).toBe(false);
      expect(room.piquePassPlayerIds.has(players[0].id)).toBe(false);

      await handlePlayerAction(room, clients[2], { action: 'voy', amount: 500_000 });
      await handlePlayerAction(room, clients[3], { action: 'paso' });

      // Reabre solo a P1 (presente) y nunca espera ni cobra banda a P0 (ausente).
      expect(room.piqueReopenActive).toBe(true);
      expect([...room.piqueReopenPendingIds]).toEqual([players[1].id]);
      expect(room.state.turnPlayerId).toBe(players[1].id);
      expect(room.turnTimer).toBeDefined();
      inventory(room);

      await handlePlayerAction(room, clients[1], { action: 'paso' });
      await room.piqueSettlementInFlight;

      expect(room.state.phase).toBe('BARAJANDO');
      expect(room.state.piquePot).toBe(0);
      expect(f.wallets()).toEqual([1_000_000, 800_000, 1_400_000, 800_000]);
      expect(f.chips()).toEqual([1_000_000, 800_000, 1_400_000, 800_000]);
      expect(ledger(game).some(e => e.user_id === players[0].supabaseUserId)).toBe(false);
      inventory(room);
    });

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-29 PIQUE único Voy en gracia gana devolución y banda prevista en PostgreSQL (N=%i)',
      async n => {
        const manoIdx = n === 2 ? 0 : n - 1;
        const f = await piqueSetup(n, { manoIdx });
        const { room, players, clients, game } = f;
        onTestFinished(() => cleanupPique(room));

        const voyIdx = manoIdx;
        const voy = players[voyIdx];
        await handlePlayerAction(room, clients[voyIdx], { action: 'voy', amount: 500_000 });

        // El único Voy cae en gracia de 60 s.
        const receipt = Promise.withResolvers<Client>();
        vi.spyOn(room, 'allowReconnection').mockImplementation(
          () => receipt.promise as ReturnType<MesaRoom['allowReconnection']>,
        );
        const dropVoy = room.onLeave(clients[voyIdx], 1006);
        expect(voy.connected).toBe(false);

        // Todos los demás pasan explícitamente durante su gracia.
        for (let step = 1; step < n; step++) {
          const idx = (manoIdx + step) % n;
          await handlePlayerAction(room, clients[idx], { action: 'paso' });
        }
        await room.piqueSettlementInFlight;

        expect(room.financialReviewLocked).toBe(false);
        expect(room.state.piquePot).toBe(0);
        const bandaTotal = (n - 1) * 200_000;
        const expectedWallets = players.map((_, i) => (i === voyIdx ? 1_000_000 + bandaTotal : 800_000));
        expect(f.wallets()).toEqual(expectedWallets);
        expect(f.chips()).toEqual(expectedWallets);
        expect(expectedWallets.reduce((sum, w) => sum + (w - 1_000_000), 0)).toBe(0);
        expect(room.state.phase).toBe(n === 2 ? 'LOBBY' : 'BARAJANDO');
        expect(room.state.dealerId).not.toBe(voy.id);
        inventory(room);

        // El Voy vuelve dentro de su gracia con saldo ya conciliado.
        receipt.resolve(clients[voyIdx]);
        await dropVoy;
        expect(voy.connected).toBe(true);
        expect(f.wallets()).toEqual(f.chips());
      },
    );

    it('ID-29 PIQUE único Voy en gracia en N=3 cobra banda a pasadores aunque otro pasador también esté en gracia', async () => {
      const f = await piqueSetup(3);
      const { room, players, clients } = f;
      onTestFinished(() => cleanupPique(room));

      await handlePlayerAction(room, clients[0], { action: 'voy', amount: 500_000 });
      await handlePlayerAction(room, clients[1], { action: 'paso' });

      const r0 = Promise.withResolvers<Client>();
      const r1 = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection')
        .mockImplementationOnce(() => r0.promise as ReturnType<MesaRoom['allowReconnection']>)
        .mockImplementationOnce(() => r1.promise as ReturnType<MesaRoom['allowReconnection']>);
      const drop0 = room.onLeave(clients[0], 1006);
      const drop1 = room.onLeave(clients[1], 1006);

      await handlePlayerAction(room, clients[2], { action: 'paso' });
      await room.piqueSettlementInFlight;

      expect(room.financialReviewLocked).toBe(false);
      expect(room.state.piquePot).toBe(0);
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.dealerId).toBe(players[2].id);
      expect(f.wallets()).toEqual([1_400_000, 800_000, 800_000]);
      expect(f.chips()).toEqual([1_400_000, 800_000, 800_000]);
      inventory(room);

      r0.resolve(clients[0]);
      r1.resolve(clients[1]);
      await Promise.all([drop0, drop1]);
    });

    it.each([
      { label: 'único Voy sin aporte trazado (expira 60 s)', n: 3, othersFolded: true, clearContributions: true, consented: false },
      { label: 'Voy sin aporte trazado con rival pendiente (expira 60 s)', n: 3, othersFolded: false, clearContributions: true, consented: false },
      { label: 'único Voy sin aporte trazado (salida consentida)', n: 3, othersFolded: true, clearContributions: true, consented: true },
      { label: 'Voy con aporte trazado en N=2 (expira 60 s sin cierre)', n: 2, othersFolded: false, clearContributions: false, consented: false },
      { label: 'Voy sin aporte trazado en N=7 (expira 60 s)', n: 7, othersFolded: false, clearContributions: true, consented: false },
    ])(
      'ID-29 PIQUE bloquea sin vaciar pique ni cobrar banda: $label',
      async ({ n, othersFolded, clearContributions, consented }) => {
        const f = await piqueSetup(n);
        const { room, players, clients, game } = f;
        onTestFinished(() => cleanupPique(room));

        await handlePlayerAction(room, clients[0], { action: 'voy', amount: 500_000 });
        if (othersFolded) {
          for (const p of players.slice(1)) {
            p.isFolded = true;
            p.hasActed = true;
            room.piquePassPlayerIds.add(p.id);
          }
        }
        if (clearContributions) room.piqueContributions.clear();

        const before = {
          wallets: f.wallets(),
          chips: f.chips(),
          ledger: ledger(game),
          cards: players[0].cards,
        };
        const settleCallsBefore = calls.filter(c => c.name === 'settle_pique_restart' && c.args.p_game_id === game).length;

        if (consented) {
          await room.onLeave(clients[0], 4000);
        } else {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          const drop = room.onLeave(clients[0], 1006);
          await vi.advanceTimersByTimeAsync(60_000);
          await drop;
        }

        // Reintentar restartPique tras el bloqueo tampoco debe mover dinero ni vaciar pique.
        await room.restartPique();

        expect(room.financialReviewLocked).toBe(true);
        expect(room.state.phase).toBe('PIQUE');
        expect(room.state.piquePot).toBe(500_000);
        expect(room.state.turnPlayerId).toBe('');
        expect(room.state.players.get(players[0].id)).toBe(players[0]);
        expect(players[0].cards).toBe(before.cards);
        expect(calls.filter(c => c.name === 'settle_pique_restart' && c.args.p_game_id === game)).toHaveLength(settleCallsBefore);
        expect(f.wallets()).toEqual(before.wallets);
        expect(f.chips()).toEqual(before.chips);
        expect(ledger(game)).toEqual(before.ledger);
        inventory(room);
      },
    );

    it('ID-29 PIQUE en N=2 con único Voy en gracia y rival que sale consentido devuelve sin banda vía settle_pique_restart', async () => {
      const f = await piqueSetup(2);
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      await handlePlayerAction(room, clients[0], { action: 'voy', amount: 500_000 });
      const r0 = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection').mockImplementation(
        () => r0.promise as ReturnType<MesaRoom['allowReconnection']>,
      );
      const drop0 = room.onLeave(clients[0], 1006);

      // P1 sale consentido sin pasar: no resetea a ciegas ni cobra banda; devuelve el pique de forma durable.
      await room.onLeave(clients[1], 4000);
      await room.piqueSettlementInFlight;

      expect(room.financialReviewLocked).toBe(false);
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.piquePot).toBe(0);
      expect(room.state.players.has(players[1].id)).toBe(false);
      expect(f.wallets()).toEqual([1_000_000, 1_000_000]);
      expect(players[0].chips).toBe(1_000_000);
      expect(calls.filter(c => c.name === 'settle_pique_restart' && c.args.p_game_id === game)).toHaveLength(1);
      inventory(room);

      r0.resolve(clients[0]);
      await drop0;
    });

    it('ID-29 PIQUE en reapertura con dos pasadores pre-apuesta cede al segundo cuando el primero expira en gracia', async () => {
      const f = await piqueSetup(4);
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      await handlePlayerAction(room, clients[0], { action: 'paso' });
      await handlePlayerAction(room, clients[1], { action: 'paso' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const drop0 = room.onLeave(clients[0], 1006);

      await handlePlayerAction(room, clients[2], { action: 'voy', amount: 500_000 });
      await handlePlayerAction(room, clients[3], { action: 'paso' });

      expect(room.piqueReopenActive).toBe(true);
      expect(room.state.turnPlayerId).toBe(players[0].id);
      expect(room.turnTimer).toBeUndefined();

      await vi.advanceTimersByTimeAsync(60_000);
      await drop0;

      // Al expirar P0 no paga banda y cede turno con reloj a P1.
      expect(room.state.players.has(players[0].id)).toBe(false);
      expect(room.state.turnPlayerId).toBe(players[1].id);
      expect(room.turnTimer).toBeDefined();
      inventory(room);

      await handlePlayerAction(room, clients[1], { action: 'paso' });
      await room.piqueSettlementInFlight;

      expect(room.state.phase).toBe('BARAJANDO');
      expect(room.state.piquePot).toBe(0);
      expect(f.wallets()).toEqual([1_000_000, 800_000, 1_400_000, 800_000]);
      expect(ledger(game).some(e => e.user_id === players[0].supabaseUserId)).toBe(false);
      inventory(room);
    });

    it('ID-29 PIQUE único Voy en gracia con minPique 1.000.000 cobra tarifa de 500.000 y registra deuda parcial en SQL', async () => {
      const f = await piqueSetup(3, { minPique: 1_000_000 });
      const { room, players, clients, game } = f;
      onTestFinished(() => cleanupPique(room));

      // Dejar saldo real de P1 en 150.000 vía partida previa para probar banda parcial (350.000 de deuda sobre 500.000).
      const priorGame = randomUUID();
      sql(`insert into public.games(id,table_id,status) select :'pg', table_id, 'in_progress' from public.games where id=:'g'`,
        { pg: priorGame, g: game });
      expect(json(`select public.process_ledger_entry(p_user_id => :'u', p_amount_cents => 850000, p_type => 'bet', p_direction => 'debit', p_game_id => :'pg')`,
        { u: players[1].supabaseUserId, pg: priorGame }, true).success).toBe(true);
      players[1].chips = 150_000;
      expect(f.wallets()).toEqual(f.chips());

      await handlePlayerAction(room, clients[0], { action: 'voy', amount: 1_000_000 });
      const r0 = Promise.withResolvers<Client>();
      vi.spyOn(room, 'allowReconnection').mockImplementation(
        () => r0.promise as ReturnType<MesaRoom['allowReconnection']>,
      );
      const drop0 = room.onLeave(clients[0], 1006);

      await handlePlayerAction(room, clients[1], { action: 'paso' });
      await handlePlayerAction(room, clients[2], { action: 'paso' });
      await room.piqueSettlementInFlight;

      expect(room.financialReviewLocked).toBe(false);
      expect(room.state.piquePot).toBe(0);
      expect(players[1].isWaiting).toBe(true);
      // P0 recupera 1.000.000 + 150.000 (P1) + 500.000 (P2) = 1.650.000; P1 queda en 0 con deuda de 350.000; P2 queda en 500.000.
      expect(f.wallets()).toEqual([1_650_000, 0, 500_000]);
      expect(f.chips()).toEqual([1_650_000, 0, 500_000]);
      const debts: { payer_id: string; creditor_id: string; pending_cents: number }[] = json(
        `select coalesce(jsonb_agg(jsonb_build_object('payer_id',payer_id,'creditor_id',creditor_id,'pending_cents',pending_cents)),'[]')
         from public.pique_banda_debts where game_id=:'g'`,
        { g: game },
      );
      expect(debts).toEqual([{
        payer_id: players[1].supabaseUserId,
        creditor_id: players[0].supabaseUserId,
        pending_cents: 350_000,
      }]);
      inventory(room);

      r0.resolve(clients[0]);
      await drop0;
    });
  });

  describe('ID-30 remapeo por identidad, privacidad, all-in desconectado y carreras', () => {
    const cleanup = (room: MesaRoom) => {
      if (vi.isFakeTimers()) { vi.clearAllTimers(); vi.useRealTimers(); }
      ledgerResponse = undefined;
      awardResponse = undefined;
      room.clock.clear();
      vi.restoreAllMocks();
    };

    const makeClient = (sessionId: string, onLeaveSync?: () => void) => ({
      sessionId,
      reconnectionToken: `tok-${sessionId}`,
      send: vi.fn(),
      leave: vi.fn(() => { onLeaveSync?.(); }),
    }) as unknown as Client;

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-30 reconexión por identidad remapea sessionId sin fantasma ni baja sincrónica del socket viejo (N=%i)',
      async n => {
        const main = Array<number>(n).fill(100_000);
        const pique = [80_000, ...Array<number>(n - 1).fill(0)];
        const f = await setup(main, pique);
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
        if (n === 2) room.state.isFirstGame = false;
        room.autoDispose = false;
        room.state.phase = 'GUERRA';
        const targetIdx = n % 2 === 1 ? n - 1 : 0;
        const target = players[targetIdx];
        room.state.dealerId = room.state.activeManoId = room.state.turnPlayerId = target.id;
        const originalCards = target.cards;
        const oldSessionId = target.id;

        // Simular que el socket viejo dispara onLeave(4000) sincrónicamente al ser reemplazado.
        const oldClient = makeClient(oldSessionId, () => { void room.onLeave(oldClient, 4000); });
        room.clientMap.set(oldSessionId, oldClient);
        vi.spyOn(room, 'clients', 'get').mockReturnValue([oldClient] as never);

        const newSessionId = `rejoined-${n}-${targetIdx}`;
        const newClient = makeClient(newSessionId);
        await handleConnectionJoin(room, newClient, {
          userId: target.supabaseUserId, nickname: target.nickname, chips: 10_000_000,
        });

        expect(room.financialReviewLocked).toBe(false);
        expect(room.state.players.size).toBe(n);
        expect(room.state.players.has(oldSessionId)).toBe(false);
        const restored = room.state.players.get(newSessionId)!;
        expect(restored).toBeDefined();
        expect(restored.supabaseUserId).toBe(target.supabaseUserId);
        expect(restored.connected).toBe(true);
        expect(restored.cards).toBe(originalCards);
        expect(restored.totalMainBet).toBe(100_000);
        expect(room.seatOrder).toContain(newSessionId);
        expect(room.seatOrder).not.toContain(oldSessionId);
        expect(room.state.dealerId).toBe(newSessionId);
        expect(room.state.activeManoId).toBe(newSessionId);
        expect(room.state.turnPlayerId).toBe(newSessionId);
        expect(room.clientMap.get(newSessionId)).toBe(newClient);
        expect(room.clientMap.has(oldSessionId)).toBe(false);
        if (targetIdx === 0) {
          expect(room.piqueContributions.get(newSessionId)).toBe(80_000);
          expect(room.piqueStaked.get(newSessionId)).toBe(80_000);
          expect(room.piqueContributions.has(oldSessionId)).toBe(false);
        }
        expect((newClient.send as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('private-cards', originalCards.split(','));
        expect((oldClient.leave as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(4000, 'Replaced by new connection');
        inventory(room);

        // Además: el remapeo desde gracia nativa cancela la reserva previa y no expulsa al vencer 60 s.
        const secondSessionId = `rejoined2-${n}-${targetIdx}`;
        const secondClient = makeClient(secondSessionId);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const drop = room.onLeave(newClient, 1006);
        await vi.advanceTimersByTimeAsync(1_000);
        await handleConnectionJoin(room, secondClient, {
          userId: target.supabaseUserId, nickname: target.nickname, chips: 10_000_000,
        });
        await vi.advanceTimersByTimeAsync(60_000);
        await drop;
        expect(room.state.players.size).toBe(n);
        expect(room.state.players.has(secondSessionId)).toBe(true);
        expect(room.state.players.has(newSessionId)).toBe(false);
        expect(f.wallets()).toEqual(room.seatOrder.map(id => room.state.players.get(id)!.chips));
        expect(ledger(game)).toHaveLength(n + 1);
        inventory(room);
      },
    );

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-30 ingreso ajeno solo con plaza libre, sin robar dealerId ni recibir cartas (N=%i)',
      async n => {
        const f = await setup(Array<number>(n).fill(100_000));
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
        if (n === 2) room.state.isFirstGame = false;
        room.state.phase = 'GUERRA';
        // Dealer desconectado (p. ej. all-in): un recién llegado en espera NO debe robar dealerId.
        players[0].connected = false;
        players[0].isAllIn = true;
        const dealerBefore = room.state.dealerId;
        const seatOrderBefore = [...room.seatOrder];

        const outsiderClient = makeClient('outsider-late');
        const join = handleConnectionJoin(room, outsiderClient, {
          userId: randomUUID(), nickname: 'Tardio', chips: 10_000_000,
        });
        if (n === 7) {
          await expect(join).rejects.toThrow('Mesa llena');
          expect(room.state.players.has('outsider-late')).toBe(false);
          expect(room.state.players.size).toBe(7);
          expect(outsiderClient.send).not.toHaveBeenCalled();
        } else {
          await join;
          expect(room.state.players.get('outsider-late')).toMatchObject({ isWaiting: true, cards: '' });
        }
        expect(room.seatOrder).toEqual(seatOrderBefore);
        expect(room.state.dealerId).toBe(dealerBefore);
        expect((outsiderClient.send as ReturnType<typeof vi.fn>)).not.toHaveBeenCalledWith('private-cards', expect.anything());
        expect(f.wallets()).toEqual(f.chips());
        expect(ledger(game)).toHaveLength(n);
        inventory(room);
      },
    );

    it('ID-30 anónimo no hereda cartas por deviceId (ni de ghost anónimo ni de usuario autenticado)', async () => {
      const f = await setup([100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
      room.state.phase = 'GUERRA';

      // Caso A: ghost anónimo con mismo deviceId → rechazado sin exponer cartas.
      players[0].supabaseUserId = '';
      players[0].deviceId = 'dev-anon';
      players[0].connected = false;
      const anonA = makeClient('anon-a');
      await expect(handleConnectionJoin(room, anonA, { deviceId: 'dev-anon', chips: 10_000_000 })).rejects.toThrow();
      expect((anonA.send as ReturnType<typeof vi.fn>)).not.toHaveBeenCalledWith('private-cards', expect.anything());
      expect(room.state.players.get(players[0].id)).toBe(players[0]);

      // Caso B: ghost autenticado con mismo deviceId → anónimo nunca hereda asiento ni cartas privadas.
      players[1].deviceId = 'dev-auth';
      players[1].connected = false;
      const cardsP1 = players[1].cards;
      const anonB = makeClient('anon-b');
      await handleConnectionJoin(room, anonB, { deviceId: 'dev-auth', chips: 10_000_000 });
      const joinedB = room.state.players.get('anon-b')!;
      expect(joinedB.isWaiting).toBe(true);
      expect(joinedB.cards).toBe('');
      expect(room.state.players.get(players[1].id)?.cards).toBe(cardsP1);
      expect((anonB.send as ReturnType<typeof vi.fn>)).not.toHaveBeenCalledWith('private-cards', expect.anything());
      expect(ledger(game)).toHaveLength(3);
      inventory(room);
    });

    it.each([3, 4, 5, 6, 7])(
      'ID-30 salida simultánea con timer y acción encolada avanza un solo turno sin fantasma (N=%i)',
      async n => {
        const f = await setup(Array<number>(n).fill(0));
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        room.state.phase = 'GUERRA';
        const clients = players.map(p => {
          const c = makeClient(p.id);
          room.clientMap.set(p.id, c);
          return c;
        });
        room.startTurnTimer();

        // Retener actionQueue para que la acción encolada compita contra abandon + onLeave + timer del saliente.
        const oldTimer = room.turnTimer;
        const gate = Promise.withResolvers<void>();
        room.actionQueue = gate.promise;
        const queuedPaso = handlePlayerAction(room, clients[0], { action: 'paso' });

        handleAbandon(room, clients[0]);
        await room.onLeave(clients[0], 4000);
        // El timer anterior del saliente quedó cancelado; además una invocación tardía no avanza otro turno.
        expect(oldTimer?.active).toBe(false);
        gate.resolve();
        await queuedPaso;

        // Turno pasa exactamente una vez a players[1] (no salta a players[2]) y sin fantasma.
        expect(room.state.players.has(players[0].id)).toBe(false);
        expect(room.seatOrder).not.toContain(players[0].id);
        expect(room.state.turnPlayerId).toBe(players[1].id);
        expect(players[1].hasActed).toBe(false);
        expect(players[1].isFolded).toBe(false);
        expect(f.wallets()).toEqual(f.chips());
        expect(ledger(game)).toHaveLength(0);
        inventory(room);
      },
    );

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-30 all-in desconectado con un solo conectado conserva el turno de igualar y gana en showdown (N=%i)',
      async n => {
        // P0 tiene Segunda (1-O,5-O,6-O,7-O) y va all-in por 300.000; P1 tiene mano menor y sigue conectado.
        const f = await setup([300_000, ...Array<number>(n - 1).fill(0)], [], [0]);
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        if (n === 2) room.state.isFirstGame = false;
        room.state.phase = 'GUERRA';
        room.state.currentMaxBet = 300_000;
        room.state.highestBetPlayerId = players[0].id;
        players[0].roundBet = 300_000;
        players[0].hasActed = true;
        players[0].isAllIn = true;
        players[0].connected = false; // all-in desconectado
        const clients = players.map(p => {
          const c = makeClient(p.id);
          room.clientMap.set(p.id, c);
          return c;
        });

        // Dar manos NINGUNA a P2..Pn-1 para que su paso sea fold inmediato sin abrir Llevo Juego.
        if (n >= 3) {
          const fixedHands = ['1-O,5-O,6-O,7-O', '2-O,3-O,4-B,5-B'];
          const pool = createDeck().filter(c => !fixedHands.some(h => h.split(',').includes(c)));
          // Formar manos NINGUNA (ni 4 del mismo palo, ni 4 palos distintos, ni Chivo A-6-7).
          const bySuit = (s: string) => pool.filter(c => c.endsWith(`-${s}`));
          const c = bySuit('C'), e = bySuit('E'), b = bySuit('B'), o = bySuit('O');
          const ningunaHands = [
            [c[0], c[1], e[0], e[1]],
            [c[2], c[3], e[2], e[3]],
            [c[4], c[5], b[0], b[1]],
            [e[4], e[5], b[2], b[3]],
            [c[6], e[6], o[0], o[1]],
          ].map(cards => cards.join(','));
          for (let i = 0; i < n; i++) {
            room.setPlayerCards(players[i].id, i < 2 ? fixedHands[i] : ningunaHands[i - 2]);
          }
          const used = players.flatMap(p => p.cards.split(','));
          room.deck = createDeck().filter(card => !used.includes(card));
          inventory(room);
        }

        // En N>=3, los rivales P2..Pn-1 foldean antes de que P1 (único conectado restante) haya actuado.
        if (n >= 3) {
          room.state.turnPlayerId = players[2].id;
          for (let i = 2; i < n; i++) {
            await handlePlayerAction(room, clients[i], { action: 'paso' });
          }
          // P0 sigue compitiendo por su all-in: NO debe devolverse el all-in ni saltarse el turno de P1.
          expect(room.state.phase).toBe('GUERRA');
          expect(room.state.turnPlayerId).toBe(players[1].id);
          expect(room.state.pot).toBe(300_000);
          expect(players[0].totalMainBet).toBe(300_000);
        } else {
          room.state.turnPlayerId = players[1].id;
        }

        // P1 (único conectado) iguala los 300.000 en PostgreSQL → pasa a CANTICOS, hace check y va a SHOWDOWN comparando [P0, P1].
        await handlePlayerAction(room, clients[1], { action: 'igualar' });
        expect(room.state.phase).toBe('CANTICOS');
        expect(room.state.turnPlayerId).toBe(players[1].id);
        await handlePlayerAction(room, clients[1], { action: 'paso' });
        await vi.waitFor(() => expect(room.pendingShowdownData?.persisted).toBe(true));
        expect(room.pendingShowdownData?.overallWinnerId).toBe(players[0].id);
        expect(room.state.phase).toBe('SHOWDOWN');
        expect(room.financialReviewLocked).toBe(false);

        // Pozo de 600.000 (aporte ganador 300.000 → ganado 300.000 → comisión 15.000 → neto 585.000).
        const expectedWallets = [585_000, 700_000, ...Array<number>(n - 2).fill(1_000_000)];
        expect(f.wallets()).toEqual(expectedWallets);
        expect(f.chips()).toEqual(expectedWallets);
        const sumDelta = expectedWallets.reduce((acc, w, i) => acc + (w - f.opening[i]), 0);
        expect(sumDelta + 15_000).toBe(0);
        inventory(room);
      },
    );

    it('ID-30 alta tardía y espectador durante SHOWDOWN_WAIT/SHOWDOWN de ganador único no alteran ganador ni muestra', async () => {
      const f = await setup([100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
      vi.spyOn(SupabaseService, 'validateSupervisionToken').mockResolvedValue({ valid: true, adminId: randomUUID() });

      players[1].isFolded = true;
      players[2].isFolded = true;
      await room.startPhase6Showdown();
      expect(room.state.phase).toBe('SHOWDOWN_WAIT');
      expect(room.state.turnPlayerId).toBe(players[0].id);
      const timer = room.showdownAutoTimer;

      // Alta tardía y espectador admin entran durante SHOWDOWN_WAIT.
      const lateClient = makeClient('late-waiter');
      await handleConnectionJoin(room, lateClient, {
        userId: randomUUID(), nickname: 'TardioShowdown', chips: 10_000_000,
      });
      const specClient = makeClient('admin-spec');
      await handleConnectionJoin(room, specClient, { spectator: true, supervisionToken: 'tok-valid' });

      // Ninguno puede decidir show/muck ni cancelar el reloj del ganador.
      handleShowMuck(room, lateClient, { action: 'hide' });
      handleShowMuck(room, specClient, { action: 'show' });
      expect(room.state.phase).toBe('SHOWDOWN_WAIT');
      expect(room.showdownAutoTimer).toBe(timer);
      expect(room.state.turnPlayerId).toBe(players[0].id);
      expect(room.state.dealerId).toBe(players[0].id);

      // Ganador elige mostrar → entra a SHOWDOWN; ni el tardío ni el espectador pueden cerrarlo.
      const winnerClient = makeClient(players[0].id);
      handleShowMuck(room, winnerClient, { action: 'show' });
      expect(room.state.phase).toBe('SHOWDOWN');
      handleDismissShowdown(room, lateClient);
      handleDismissShowdown(room, specClient);
      expect(room.state.phase).toBe('SHOWDOWN');
      expect(ledger(game)).toHaveLength(3);

      // Solo un participante de la mano puede cerrar y liquidar una única vez al ganador real.
      const awardSpy = vi.spyOn(room, 'awardPot');
      handleDismissShowdown(room, winnerClient);
      await Promise.all(awardSpy.mock.results.map(r => r.value));
      expect(awardSpy).toHaveBeenCalledTimes(1);
      expect(room.state.phase).toBe('LOBBY');
      expect(f.wallets()).toEqual([1_190_000, 900_000, 900_000]);
      expect(f.chips()).toEqual([1_190_000, 900_000, 900_000]);
      inventory(room);
    });

    it('ID-30 endHandEarly nunca selecciona a un jugador en espera como ganador', async () => {
      const f = await setup([0, 0, 0]);
      const { room, players } = f;
      onTestFinished(() => cleanup(room));
      vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
      room.state.phase = 'GUERRA';
      players.forEach(p => { p.isFolded = true; });
      const lateClient = makeClient('late-only');
      await handleConnectionJoin(room, lateClient, {
        userId: randomUUID(), nickname: 'TardioSolo', chips: 10_000_000,
      });

      room.endHandEarly();
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.turnPlayerId).not.toBe('late-only');
    });

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-30 request-resync respeta Admin Blindness y privacidad de cartas entre jugadores (N=%i)',
      async n => {
        const f = await setup(Array<number>(n).fill(100_000));
        const { room, players } = f;
        onTestFinished(() => cleanup(room));
        vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
        vi.spyOn(SupabaseService, 'validateSupervisionToken').mockResolvedValue({ valid: true, adminId: randomUUID() });
        if (n === 2) room.state.isFirstGame = false;
        room.state.phase = 'DECLARAR_JUEGO';

        const specClient = makeClient('spec-resync');
        const watch = handleConnectionJoin(room, specClient, { spectator: true, supervisionToken: 'tok-valid' });
        if (n === 7) await expect(watch).rejects.toThrow('Mesa llena');
        else await watch;
        expect(room.spectators.has('spec-resync')).toBe(n < 7);
        expect(specClient.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
        (specClient.send as ReturnType<typeof vi.fn>).mockClear();
        handleRequestResync(room, specClient);
        expect(room.state.players.has('spec-resync')).toBe(false);
        expect(specClient.send).not.toHaveBeenCalled();

        const waitClient = makeClient('wait-resync');
        const join = handleConnectionJoin(room, waitClient, {
          userId: randomUUID(), nickname: 'EnEspera', chips: 10_000_000,
        });
        if (n >= 6) await expect(join).rejects.toThrow('Mesa llena');
        else await join;
        expect(room.state.players.has('wait-resync')).toBe(n < 6);
        expect(waitClient.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
        (waitClient.send as ReturnType<typeof vi.fn>).mockClear();
        handleRequestResync(room, waitClient);
        expect(waitClient.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
        expect(waitClient.send).not.toHaveBeenCalledWith('declarar-juego-option', expect.anything());

        // Cada jugador recibe únicamente sus propias cartas (cero cartas de otros asientos).
        const allCards = players.flatMap(p => p.cards.split(','));
        for (const p of players) {
          const own = p.cards.split(',');
          const foreign = allCards.filter(c => !own.includes(c));
          const c = makeClient(p.id);
          room.clientMap.set(p.id, c);
          const stale = makeClient(p.id);
          handleRequestResync(room, stale);
          expect(stale.send).not.toHaveBeenCalled();
          expect(room.clientMap.get(p.id)).toBe(c);
          handleRequestResync(room, c);
          const sent = (c.send as ReturnType<typeof vi.fn>).mock.calls;
          expect(sent).toContainEqual(['private-cards', own]);
          expect(sent.filter(([type]) => type === 'private-cards')).toHaveLength(1);
          const serialized = JSON.stringify(sent);
          for (const card of foreign) expect(serialized).not.toContain(card);
        }
        inventory(room);
      },
    );
  });

  describe('ID-31/32/33 Lote 10: moderación, cancelación, caída y H12', () => {
    const cleanup = (room: MesaRoom) => {
      if (vi.isFakeTimers()) { vi.clearAllTimers(); vi.useRealTimers(); }
      ledgerResponse = undefined;
      awardResponse = undefined;
      room.clock.clear();
      vi.restoreAllMocks();
    };

    const makeClient = (sessionId: string, onLeaveSync?: (code?: number) => void) => ({
      sessionId,
      reconnectionToken: `tok-${sessionId}`,
      send: vi.fn(),
      leave: vi.fn((code?: number) => { onLeaveSync?.(code); }),
    }) as unknown as Client;

    const addAdmin = (room: MesaRoom, sessionId = 'admin-spec') => {
      const admin = makeClient(sessionId);
      room.spectators.set(sessionId, admin);
      room.spectatorAdminIds.set(sessionId, randomUUID());
      return admin;
    };

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-31 moderación en LOBBY expulsa sin cancelar mano ni activar gracia con cierre sincrónico (N=%i)',
      async n => {
        const f = await setup(Array<number>(n).fill(0));
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        room.state.phase = 'LOBBY';
        players.forEach(p => room.setPlayerCards(p.id, ''));
        room.deck = createDeck();
        const admin = addAdmin(room);
        const allowSpy = vi.spyOn(room, 'allowReconnection');
        const target = players[n - 1];
        const targetClient = makeClient(target.id, code => { void room.onLeave(targetClient, code); });
        room.clientMap.set(target.id, targetClient);
        vi.spyOn(room, 'clients', 'get').mockReturnValue([targetClient] as never);

        const cancelCallsBefore = calls.filter(c => c.name === 'cancel_active_hand').length;
        await handleAdminKick(room, admin, { playerId: target.id });

        expect(calls.filter(c => c.name === 'cancel_active_hand')).toHaveLength(cancelCallsBefore);
        expect(allowSpy).not.toHaveBeenCalled();
        expect(room.state.players.has(target.id)).toBe(false);
        expect(room.seatOrder).not.toContain(target.id);
        expect(f.wallets()).toEqual(Array<number>(n).fill(1_000_000));
        expect(ledger(game)).toHaveLength(0);
        inventory(room);
      },
    );

    it('ID-31 handleAdminBan cancela reserva de gracia, revoca voz y no reactiva gracia al cerrar socket', async () => {
      const f = await setup([0, 0, 0]);
      const { room, players } = f;
      onTestFinished(() => cleanup(room));
      room.state.phase = 'LOBBY';
      players.forEach(p => room.setPlayerCards(p.id, ''));
      room.deck = createDeck();
      const admin = addAdmin(room);
      const voiceSpy = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);

      // P1 está desconectado en gracia de 60 s cuando el admin lo banea.
      const target = players[1];
      const targetClient = makeClient(target.id, code => {
        const idx = room.clients.indexOf(targetClient as never);
        if (idx !== -1) room.clients.splice(idx, 1);
        void room.onLeave(targetClient, code);
      });
      room.clientMap.set(target.id, targetClient);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const allowSpy = vi.spyOn(room, 'allowReconnection');
      const drop = room.onLeave(targetClient, 1006);
      expect(room.hasReservedSeat(target.id, targetClient.reconnectionToken)).toBe(true);

      await handleAdminBan(room, admin, { playerId: target.id });
      // `drop` resuelve de inmediato sin avanzar 60 s: la reserva nativa fue cancelada por el ban.
      await drop;

      expect(allowSpy).toHaveBeenCalledTimes(1);
      expect(room.state.players.has(target.id)).toBe(false);
      expect(room.hasReservedSeat(target.id, targetClient.reconnectionToken)).toBe(false);
      expect(voiceSpy).toHaveBeenCalledWith(room.roomId, target.supabaseUserId);
      inventory(room);
    });

    it.each([2, 3, 4, 5, 6, 7])(
      'ID-31 cancelar mano antes de pagar pique devuelve aportes netos (principal + pique) sin devolver banda previa (N=%i)',
      async n => {
        const f = await setup(Array<number>(n).fill(0));
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        if (n === 2) room.state.isFirstGame = false;
        room.state.phase = 'GUERRA';
        const admin = addAdmin(room);
        const tableId = sql(`select table_id from public.games where id=:'g'`, { g: game });

        // Ronda 1 de pique: P0 va 500.000, P1 paga 200.000 de banda en settle_pique_restart (banda definitiva).
        expect(await SupabaseService.recordBet(players[0].supabaseUserId, 500_000, game, tableId,
          { phase: 'PIQUE', operationId: `pique:${game}:1:bet` })).toMatchObject({ success: true });
        expect(json(`select public.settle_pique_restart(:'op', :'g', 1, :'w', 500000, :'payers', '{}')`, {
          op: randomUUID(), g: game, w: players[0].supabaseUserId,
          payers: JSON.stringify([{ user_id: players[1].supabaseUserId, owed_cents: 200_000, charged_cents: 200_000 }]),
        }, true)).toMatchObject({ success: true });

        // Ronda 2 de pique sin pagar + apuestas principales en curso.
        for (const p of players) {
          expect(await SupabaseService.recordBet(p.supabaseUserId, 100_000, game, tableId,
            { phase: 'PIQUE', operationId: `pique:${game}:2:bet` })).toMatchObject({ success: true });
          expect(await SupabaseService.recordBet(p.supabaseUserId, 200_000, game, tableId,
            { phase: 'GUERRA', operationId: `main-${game}-${p.id}` })).toMatchObject({ success: true });
          p.totalMainBet = 200_000;
          room.piqueContributions.set(p.id, 100_000);
        }
        room.state.piquePot = n * 100_000;
        room.state.pot = n * 200_000;
        // Sincronizar chips iniciales con los saldos reales de SQL antes de cancelar.
        const preWallets = f.wallets();
        players.forEach((p, i) => { p.chips = preWallets[i]; });

        const target = players[n - 1];
        const targetClient = makeClient(target.id, code => { void room.onLeave(targetClient, code); });
        room.clientMap.set(target.id, targetClient);
        vi.spyOn(room, 'clients', 'get').mockReturnValue([targetClient] as never);

        await handleAdminKick(room, admin, { playerId: target.id });

        expect(room.financialReviewLocked).toBe(false);
        expect(room.state.phase).toBe('LOBBY');
        expect(room.state.players.has(target.id)).toBe(false);
        // Banda de 200.000 entre P1→P0 se conserva; pique pendiente (100.000) + principal (200.000) se devuelven íntegros.
        const expectedWallets = players.map((_, i) => (i === 0 ? 1_200_000 : i === 1 ? 800_000 : 1_000_000));
        expect(f.wallets()).toEqual(expectedWallets);
        expect(players.slice(0, -1).map(p => p.chips)).toEqual(expectedWallets.slice(0, -1));
        expect(sql(`select status from public.games where id=:'g'`, { g: game })).toBe('finished');
        inventory(room);
      },
    );

    it('ID-31 cancelar mano después de pagar pique respeta premio/rake del pique y devuelve solo aportes principales', async () => {
      const f = await setup([0, 0, 0]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      room.state.phase = 'GUERRA';
      const admin = addAdmin(room);
      const tableId = sql(`select table_id from public.games where id=:'g'`, { g: game });

      // Pique (200.000 total: 100.000 de P0 y 100.000 de P1) ya pagado a P0 (neto 195.000, rake 5.000).
      for (const p of [players[0], players[1]]) {
        expect(await SupabaseService.recordBet(p.supabaseUserId, 100_000, game, tableId,
          { phase: 'PIQUE', operationId: `pique:${game}:1:bet` })).toMatchObject({ success: true });
      }
      expect(await SupabaseService.awardPot(players[0].supabaseUserId, 195_000, 5_000, game, tableId,
        { operationId: `pique-apuesta4-${game}-${players[0].id}` })).toMatchObject({ success: true });

      // Apuestas principales posteriores (300.000 cada uno).
      for (const p of players) {
        expect(await SupabaseService.recordBet(p.supabaseUserId, 300_000, game, tableId,
          { phase: 'GUERRA', operationId: `main-after-pique-${game}-${p.id}` })).toMatchObject({ success: true });
        p.totalMainBet = 300_000;
      }
      room.state.pot = 900_000;
      const preWallets = f.wallets();
      players.forEach((p, i) => { p.chips = preWallets[i]; });

      const targetClient = makeClient(players[2].id, code => { void room.onLeave(targetClient, code); });
      vi.spyOn(room, 'clients', 'get').mockReturnValue([targetClient] as never);

      await handleAdminKick(room, admin, { playerId: players[2].id });

      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.players.has(players[2].id)).toBe(false);
      // P0 conserva +95.000 netos del pique; P1 conserva -100.000 del pique; los 300.000 principales vuelven a todos.
      expect(f.wallets()).toEqual([1_095_000, 900_000, 1_000_000]);
      expect([players[0].chips, players[1].chips]).toEqual([1_095_000, 900_000]);
      expect((f.wallets().reduce((s, w) => s + (w - 1_000_000), 0)) + 5_000).toBe(0);
      inventory(room);
    });

    it('ID-31 dos órdenes simultáneas comparten una cancelación y expulsan al asiento reconectado tras confirmar recibo', async () => {
      const f = await setup([200_000, 200_000, 200_000]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      vi.spyOn(SupabaseService, 'checkTableAccess').mockResolvedValue({ blocked: false });
      room.state.phase = 'GUERRA';
      const admin = addAdmin(room);
      const target = players[2];

      // Retener actionQueue para reconectar al infractor con sessionId nuevo mientras espera cancelActiveHand.
      const gate = Promise.withResolvers<void>();
      room.actionQueue = gate.promise;
      const oldSessionId = target.id;
      const kick1 = handleAdminKick(room, admin, { playerId: oldSessionId });
      const kick2 = handleAdminKick(room, admin, { playerId: oldSessionId });

      // Durante la espera de cancelación, el jugador sigue sentado (no expulsado antes del recibo).
      expect(room.state.players.has(oldSessionId)).toBe(true);
      // Simular remapeo de sesión del infractor durante la espera.
      const reconnectedId = 'reconnected-offender';
      const reconnectedClient = makeClient(reconnectedId, code => { void room.onLeave(reconnectedClient, code); });
      const current = room.state.players.get(oldSessionId)!;
      room.state.players.delete(oldSessionId);
      current.id = reconnectedId;
      room.state.players.set(reconnectedId, current);
      room.seatOrder[room.seatOrder.indexOf(oldSessionId)] = reconnectedId;
      vi.spyOn(room, 'clients', 'get').mockReturnValue([reconnectedClient] as never);

      gate.resolve();
      await Promise.all([kick1, kick2]);

      expect(calls.filter(c => c.name === 'cancel_active_hand' && c.args.p_game_id === game)).toHaveLength(1);
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.players.has(oldSessionId)).toBe(false);
      expect(room.state.players.has(reconnectedId)).toBe(false);
      expect(f.wallets()).toEqual([1_000_000, 1_000_000, 1_000_000]);
      inventory(room);
    });

    it.each([
      { kind: 'principal-parcial', reason: 'pot_already_paid' },
      { kind: 'pique-descuadrado', reason: 'pique_not_reconcilable' },
      { kind: 'incidente-abierto', reason: 'recovery_incident' },
    ] as const)(
      'ID-32 $kind remite a revisión manual sin nueva escritura ni expulsión del jugador',
      async ({ kind }) => {
        const f = await setup([0, 0, 0]);
        const { room, players, game } = f;
        onTestFinished(() => cleanup(room));
        room.state.phase = 'GUERRA';
        const admin = addAdmin(room);
        const tableId = sql(`select table_id from public.games where id=:'g'`, { g: game });

        if (kind === 'principal-parcial') {
          for (const p of players) {
            expect(await SupabaseService.recordBet(p.supabaseUserId, 200_000, game, tableId,
              { phase: 'GUERRA', operationId: `main-part-${game}-${p.id}` })).toMatchObject({ success: true });
          }
          // Primer premio parcial del pozo principal ya pagado → no se inventa reparto proporcional.
          expect(await SupabaseService.awardPot(players[0].supabaseUserId, 290_000, 10_000, game, tableId,
            { operationId: `showdown-side-0-${game}-${players[0].id}` })).toMatchObject({ success: true });
        } else if (kind === 'pique-descuadrado') {
          expect(await SupabaseService.recordBet(players[0].supabaseUserId, 200_000, game, tableId,
            { phase: 'PIQUE', operationId: `pique:${game}:1:bet` })).toMatchObject({ success: true });
          // Premio de pique que no cuadra con el total aportado (100.000 != 200.000).
          expect(await SupabaseService.awardPot(players[0].supabaseUserId, 95_000, 5_000, game, tableId,
            { operationId: `pique-apuesta4-${game}-${players[0].id}` })).toMatchObject({ success: true });
        } else {
          for (const p of players) {
            expect(await SupabaseService.recordBet(p.supabaseUserId, 100_000, game, tableId,
              { phase: 'GUERRA', operationId: `inc-${game}-${p.id}` })).toMatchObject({ success: true });
          }
          expect(await SupabaseService.createRecoveryIncident({
            gameId: game, roomId: room.roomId, detectedAt: new Date(), causeCode: 'process_restart',
          })).toMatchObject({ success: true });
        }

        const beforeWallets = f.wallets();
        const beforeLedger = ledger(game);
        players.forEach((p, i) => { p.chips = beforeWallets[i]; });

        await handleAdminKick(room, admin, { playerId: players[2].id });

        expect(room.financialReviewLocked).toBe(true);
        expect(room.state.phase).toBe('GUERRA');
        expect(room.state.players.has(players[2].id)).toBe(true);
        expect((admin.send as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('admin:moderation-blocked', {
          reason: 'active_hand_requires_manual_review',
        });
        expect(f.wallets()).toEqual(beforeWallets);
        expect(f.chips()).toEqual(beforeWallets);
        expect(ledger(game)).toEqual(beforeLedger);
        expect(sql(`select status from public.games where id=:'g'`, { g: game })).toBe('in_progress');
        inventory(room);
      },
    );

    it('ID-32 carrera cancelación/apuesta en vuelo y rechazo de movimiento tardío en PostgreSQL tras cancelar', async () => {
      const f = await setup([100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      room.state.phase = 'GUERRA';
      const admin = addAdmin(room);
      const tableId = sql(`select table_id from public.games where id=:'g'`, { g: game });

      const betStarted = Promise.withResolvers<void>();
      const releaseBet = Promise.withResolvers<void>();
      ledgerResponse = async (args, execute) => {
        if (args.p_type === 'bet') {
          betStarted.resolve();
          await releaseBet.promise;
        }
        return execute();
      };

      const actorClient = makeClient(players[0].id);
      room.clientMap.set(players[0].id, actorClient);
      const betInFlight = handlePlayerAction(room, actorClient, { action: 'voy', amount: 150_000 });
      await betStarted.promise;

      // Cancelación entra mientras el débito está en vuelo: espera que termine antes de cancelar.
      const kick = handleAdminKick(room, admin, { playerId: players[2].id });
      releaseBet.resolve();
      await Promise.all([betInFlight, kick]);

      // La apuesta en vuelo se confirmó y luego cancel_active_hand devolvió TODO (100k + 150k a P0; 100k a P1 y P2).
      expect(room.state.phase).toBe('LOBBY');
      expect(f.wallets()).toEqual([1_000_000, 1_000_000, 1_000_000]);
      const ledgerAfterCancel = ledger(game);

      // Cualquier apuesta o premio tardío para la partida cancelada es rechazado por el guard de PostgreSQL.
      const lateBet = await SupabaseService.recordBet(players[0].supabaseUserId, 50_000, game, tableId,
        { phase: 'GUERRA', operationId: `late-bet-${game}` });
      expect(lateBet.success).toBe(false);
      const lateAward = await SupabaseService.awardPot(players[0].supabaseUserId, 95_000, 5_000, game, tableId,
        { operationId: `late-award-${game}` });
      expect(lateAward.success).toBe(false);

      expect(f.wallets()).toEqual([1_000_000, 1_000_000, 1_000_000]);
      expect(ledger(game)).toEqual(ledgerAfterCancel);
    });

    it('ID-33 caída pública mantiene gate manual (sin replacement ni refund), mazo corto no reparte parcialmente y H12 rechaza PIQUE_REVEAL→PIQUE en SQL', async () => {
      const f = await setup([100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      onTestFinished(() => cleanup(room));
      const { CrashRecoveryService } = await import('../../services/CrashRecoveryService');
      const roster = players.map(p => p.supabaseUserId);
      const beforeWallets = f.wallets();
      const beforeLedger = ledger(game);

      // 1. Caída pública: checkpoint antiguo sin sello en PIQUE_REVEAL (doble botada mismo palo) → gate manual, 0 replacement, 0 refund.
      const revealState = {
        version: 1,
        currentGameId: game,
        rosterUserIds: roster,
        deck: createDeck().slice(6),
        seatOrder: players.map(p => p.id),
        gameState: {
          phase: 'PIQUE_REVEAL', dealerId: players[0].id, activeManoId: players[1].id, pot: 300_000, piquePot: 0,
          turnPlayerId: players[0].id, minPlayers: 3, maxPlayers: 7, countdown: -1, lastSeed: '', lastAction: '',
          showdownTimer: 0, currentMaxBet: 0, highestBetPlayerId: '', isFirstGame: false, bottomCard: '',
          minPique: 500_000, proposedPique: 0, proposedPiqueBy: '', piqueVotesFor: 0, piqueVotesAgainst: 0, piqueVotersTotal: 0,
        },
        players: players.map((p, i) => ({
          sessionId: p.id,
          publicState: {
            id: p.id, nickname: p.nickname, avatarUrl: '', connected: true, isFolded: i === 0, hasActed: i === 0,
            isReady: true, isWaiting: false, isAllIn: false, passedWithJuego: false, chips: p.chips, roundBet: 0,
            turnOrder: i + 1, cardCount: i === 0 ? 0 : 2, revealedCards: i === 0 ? '1-O,2-O' : '',
          },
          serverState: {
            cards: i === 0 ? '' : createDeck().slice(i * 2, i * 2 + 2).join(','),
            pendingDiscardCards: [], supabaseUserId: p.supabaseUserId, totalMainBet: 100_000,
            declaredJuego: null, declinedGuerraJuegoBet: false,
          },
        })),
        runtime: {
          apuesta4OriginalManoId: '', pasoPendienteIds: [], currentTimeline: [], rngCounter: 1, juegoCallers: [],
          pendingPiqueWinnerId: '', pendingPiqueWinnerIds: [], pendingPiqueContestantIds: [], pendingPiqueContinuation: 'DESCARTE',
          pendingPiqueReopenCallers: [], pendingLlevoJuegoPlayerId: '', piqueVoters: [], piqueProposerId: '',
          piquePassPlayerIds: [players[0].id], piquePreBetPasserIds: [], piqueReopenActive: false, piqueReopenPendingIds: [],
          dealerRotatedThisGame: true, piqueRestartCount: 0, piqueFoldCount: [[players[0].id, 2]],
          forcedShowdownRevealWinnerId: '', pendingPasoJuegoPlayerId: '', pendingPasoJuegoPhase: '', phaseBeforePiqueReveal: '',
        },
      };
      const revealHash = hash(revealState);
      expect(await SupabaseService.saveRecoveryCheckpoint({
        gameId: game, roomId: room.roomId, checkpointVersion: 1, stateHash: revealHash, privateState: revealState, rosterUserIds: roster,
      })).toEqual({ success: true });

      const createReplacementRoom = vi.fn();
      const deriveRecoveryRefunds = vi.fn();
      const expireRecoveryIncidentAndRefund = vi.fn();
      const service = new CrashRecoveryService({
        loadPendingRecoveryCheckpoints: async () => [{
          gameId: game, roomId: room.roomId, checkpointVersion: 1, stateHash: revealHash,
          privateState: revealState, rosterUserIds: roster,
        }],
        hasUnresolvedFinancialOperation: async () => ({ success: false, error: 'gate cerrado' }),
        createRecoveryIncident: input => SupabaseService.createRecoveryIncident(input),
        claimRecoveryIncident: input => SupabaseService.claimRecoveryIncident(input),
        saveRecoveredRoomMapping: input => SupabaseService.saveRecoveredRoomMapping(input),
        renewRecoveredRoomMappingLease: input => SupabaseService.renewRecoveredRoomMappingLease(input),
        createReplacementRoom,
        disposeReplacementRoom: async () => {},
        deriveRecoveryRefunds,
        expireRecoveryIncidentAndRefund,
        markRecoveryIncidentManualReview: input => SupabaseService.markRecoveryIncidentManualReview(input),
        emitRecoveryManualReviewAlert: async () => {},
        emitRecoveryInfrastructureAlert: async () => {},
        schedule: () => 0,
        now: () => new Date(),
      });

      const created = await service.recoverPendingCheckpoints();
      service.stop();
      expect(created).toEqual({});
      expect(createReplacementRoom).not.toHaveBeenCalled();
      expect(deriveRecoveryRefunds).not.toHaveBeenCalled();
      expect(expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
      expect(sql(`select status from public.game_recovery_incidents where game_id=:'g'`, { g: game })).toBe('manual_review');
      expect(f.wallets()).toEqual(beforeWallets);
      expect(ledger(game)).toEqual(beforeLedger);

      // 2. Ruta privada de descartes recuperados: mazo corto en project_recovered_replacements devuelve NULL sin reparto parcial.
      const shortDiscardState = {
        ...revealState,
        deck: ['1-C'], // 1 carta en el mazo cuando P1 necesita 2 reemplazos
        gameState: { ...revealState.gameState, phase: 'COMPLETAR_DESCARTE', turnPlayerId: players[1].id },
        players: revealState.players.map((p, i) => ({
          ...p,
          publicState: { ...p.publicState, isFolded: i === 0, cardCount: i === 1 ? 2 : i === 2 ? 4 : 0 },
          serverState: {
            ...p.serverState,
            cards: i === 1 ? '3-O,4-O' : i === 2 ? '5-O,6-O,7-O,1-E' : '',
            pendingDiscardCards: i === 1 ? ['1-B', '2-B'] : [],
          },
        })),
      };
      expect(sql(`select public.project_recovered_replacements(:'s'::jsonb) is null`, { s: JSON.stringify(shortDiscardState) }, false)).toBe('t');

      // 3. H12 demostrado en PostgreSQL real: record_recovery_next_turn rechaza PIQUE_REVEAL → PIQUE (sin transición durable).
      const gameH12 = randomUUID();
      const ownerH12 = randomUUID();
      sql(`insert into public.games(id,table_id,status) select :'g2', table_id, 'in_progress' from public.games where id=:'g1'`,
        { g2: gameH12, g1: game });
      const baseH12 = { ...revealState, currentGameId: gameH12 };
      const baseHashH12 = hash(baseH12);
      expect(await SupabaseService.saveRecoveryCheckpoint({
        gameId: gameH12, roomId: 'orig-h12', checkpointVersion: 1, stateHash: baseHashH12, privateState: baseH12, rosterUserIds: roster,
      })).toEqual({ success: true });
      expect(await SupabaseService.createRecoveryIncident({
        gameId: gameH12, roomId: 'orig-h12', detectedAt: new Date(), causeCode: 'process_restart',
      })).toMatchObject({ success: true });
      const claimH12 = await SupabaseService.claimRecoveryIncident({ gameId: gameH12, ownerId: ownerH12 });
      expect(claimH12.claimed).toBe(true);
      expect(await SupabaseService.saveRecoveredRoomMapping({
        gameId: gameH12, originalRoomId: 'orig-h12', recoveredRoomId: 'rec-h12', ownerId: ownerH12, fence: claimH12.fence!,
      })).toEqual({ success: true });
      const rosterSnap = { ...baseH12 };
      const rosterHash = hash(rosterSnap);
      expect(await SupabaseService.recordRecoveryRosterCheckpoint({
        gameId: gameH12, roomId: 'rec-h12', ownerId: ownerH12, fence: claimH12.fence!,
        baseVersion: 1, baseStateHash: baseHashH12, stateHash: rosterHash, privateState: rosterSnap, rosterUserIds: roster,
      })).toBe(true);

      const nextPique = {
        ...rosterSnap,
        gameState: { ...rosterSnap.gameState, phase: 'PIQUE', turnPlayerId: players[1].id },
        runtime: {
          ...rosterSnap.runtime,
          currentTimeline: [{ event: 'action', phase: 'PIQUE_REVEAL', player: players[0].id, action: 'dismiss-reveal', time: 1 }],
        },
      };
      expect(await SupabaseService.recordRecoveryNextTurn({
        gameId: gameH12, roomId: 'rec-h12', ownerId: ownerH12, fence: claimH12.fence!,
        baseVersion: 2, baseStateHash: rosterHash, stateHash: hash(nextPique), privateState: nextPique, rosterUserIds: roster,
      })).toBe(false);
      expect(sql(`select count(*) from public.game_recovery_turn_checkpoints where game_id=:'g'`, { g: gameH12 })).toBe('0');
      expect(f.wallets()).toEqual(beforeWallets);
      expect(ledger(game)).toEqual(beforeLedger);
    });
  });

  describe('ID-34/35 Lote 11: transferencias, WalletSync y H11', () => {
    const seqOf = (user: string): number => Number(sql(`select coalesce(max(sequence), 0) from public.ledger where user_id=:'user'`, { user }));
    const transferRows = (op: string): number => Number(sql(`select count(*) from public.player_transfers where operation_id=:'op'`, { op }));
    const transferLedgerRows = (op: string): number => Number(sql(`select count(*) from public.ledger where reference_id like 'transfer:' || :'op' || ':%'`, { op }));
    const clientStub = (sessionId: string) => {
      const sent: { type: string; data: any }[] = [];
      const client = { sessionId, send: (type: string, data: any) => { sent.push({ type, data }); }, leave: vi.fn() } as unknown as Client;
      return { client, sent };
    };

    async function setupLobbyWallet(n: number, openingCents: number | number[], opts: { firstGame?: boolean; transfersEnabled?: boolean } = {}) {
      const game = randomUUID(), table = randomUUID();
      const users = Array.from({ length: n }, () => randomUUID());
      const openings = Array.isArray(openingCents) ? openingCents : users.map(() => openingCents);
      sql(`insert into public.tables(id,name,game_type,table_category,max_players) values(:'t','QA-L11','primera','custom',7);
        insert into public.games(id,table_id,status) values(:'g',:'t','in_progress');
        insert into auth.users(id,email) select u,u::text||'@test.invalid' from unnest(:'users'::uuid[]) u;
        insert into public.profiles(id,username) select u,'u_'||left(u::text,8) from unnest(:'users'::uuid[]) u on conflict(id) do nothing`,
      { t: table, g: game, users: pgArray(users) });
      for (const [i, u] of users.entries()) {
        if (openings[i] > 0) {
          expect(json(`select public.process_ledger_entry(:'u',:'amt'::integer,'deposit','credit')`, { u, amt: String(openings[i]) }, true).success).toBe(true);
        }
      }
      sql(`update public.feature_flags set enabled = ${opts.transfersEnabled ? 'true' : 'false'}, allowed_user_ids = '{}' where key = 'transfers_enabled'`);
      const room = new MesaRoom();
      room.setState(new GameState());
      room.roomId = `room-${game.slice(0, 12)}`;
      room.currentGameId = game;
      room.state.phase = 'LOBBY';
      room.state.isFirstGame = opts.firstGame ?? (n >= 3);
      room.state.minPlayers = 3;
      room.state.minPique = 500_000;
      vi.spyOn(SupabaseService, 'saveReplay').mockResolvedValue(undefined);
      vi.spyOn(SupabaseService, 'updatePlayerStats').mockResolvedValue(undefined);
      vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
      vi.spyOn(room, 'metadata', 'get').mockReturnValue(undefined);
      const players: Player[] = [];
      const stubs: ReturnType<typeof clientStub>[] = [];
      for (let i = 0; i < n; i++) {
        const sid = `seat-${i}`;
        const st = clientStub(sid);
        const p = Object.assign(new Player(), {
          id: sid, nickname: `P${i}`, supabaseUserId: users[i], connected: true,
          isReady: false, isWaiting: false, lobbyStatus: '', chips: openings[i], turnOrder: i + 1,
        });
        room.state.players.set(sid, p);
        room.seatOrder.push(sid);
        room.clientMap.set(sid, st.client);
        setWalletCursor(room, users[i], seqOf(users[i]));
        await registerTableSeat(room, users[i]);
        players.push(p);
        stubs.push(st);
      }
      onTestFinished(() => {
        transferResponse = undefined;
        ledgerQueryResponse = undefined;
        room.stopCountdown();
        room.clearTurnTimer();
        room.clock.clear();
        sql(`update public.feature_flags set enabled = false, allowed_user_ids = '{}' where key = 'transfers_enabled'`);
        vi.restoreAllMocks();
      });
      return { room, game, table, users, players, stubs };
    }

    it('ID-34 bandera transfers_enabled apagada y allowed_user_ids en PostgreSQL real', async () => {
      const { room, users, players, stubs } = await setupLobbyWallet(3, 1_000_000, { transfersEnabled: false });
      const op1 = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: op1, recipientUserId: users[1], amountCents: 200_000 });
      expect(stubs[0].sent.at(-1)).toMatchObject({
        type: 'transfer-result',
        data: { success: false, error: 'Transferencias temporalmente deshabilitadas', operationId: op1, retryable: false },
      });
      expect(transferRows(op1)).toBe(0);
      expect(transferLedgerRows(op1)).toBe(0);
      expect(players.map(p => p.chips)).toEqual([1_000_000, 1_000_000, 1_000_000]);
      expect(users.map(balance)).toEqual([1_000_000, 1_000_000, 1_000_000]);

      // Habilitar solo a users[0] vía allowed_user_ids: users[1] sigue bloqueado, users[0] pasa.
      sql(`update public.feature_flags set allowed_user_ids = array[:'u'::uuid] where key = 'transfers_enabled'`, { u: users[0] });
      const op2 = randomUUID();
      await handleTransfer(room, stubs[1].client, { operationId: op2, recipientUserId: users[0], amountCents: 100_000 });
      expect(stubs[1].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Transferencias temporalmente deshabilitadas' });
      expect(transferRows(op2)).toBe(0);

      const op3 = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: op3, recipientUserId: users[1], amountCents: 200_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: true, operationId: op3, amountCents: 200_000, newBalance: 800_000 });
      expect(players[0].chips).toBe(800_000);
      expect(players[1].chips).toBe(1_200_000);
      expect(users.map(balance)).toEqual([800_000, 1_200_000, 1_000_000]);
      expect(transferRows(op3)).toBe(1);
      expect(transferLedgerRows(op3)).toBe(2);
    });

    it.each([2, 3, 4, 5, 6, 7])('ID-34 transferencia en LOBBY sin countdown concilia ledger, wallets y fichas (N=%i)', async (n) => {
      const { room, users, players, stubs } = await setupLobbyWallet(n, 2_000_000, { firstGame: n >= 3, transfersEnabled: true });
      const op = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: op, recipientUserId: users[n - 1], amountCents: 300_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: true, operationId: op, amountCents: 300_000, newBalance: 1_700_000 });
      expect(stubs[n - 1].sent.find(m => m.type === 'transfer-received')?.data).toMatchObject({ senderName: 'P0', amountCents: 300_000, newBalance: 2_300_000 });
      expect(transferRows(op)).toBe(1);
      expect(transferLedgerRows(op)).toBe(2);
      for (let i = 0; i < n; i++) expect(players[i].chips).toBe(balance(users[i]));
      expect(users.map(balance).reduce((a, b) => a + b, 0)).toBe(n * 2_000_000);
      expect(sql(`select count(*) from public.anti_cheat_events where signal_type='transfer_shared_table' and session_id=:'op'`, { op })).toBe('1');
    });

    it('ID-34 en espera durante mano activa vs jugador activo en mano/countdown, montos, saldo y límites diarios SQL', async () => {
      const { room, users, players, stubs } = await setupLobbyWallet(3, [120_000_000, 2_000_000, 500_000], { transfersEnabled: true });
      // En mano activa: jugador activo rechazado sin llamar RPC; jugador en espera permitido.
      room.state.phase = 'GUERRA';
      players[2].isWaiting = true;
      const opActive = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: opActive, recipientUserId: users[1], amountCents: 100_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Podrás transferir cuando termine la mano', operationId: opActive });
      expect(transferRows(opActive)).toBe(0);

      const opWaiting = randomUUID();
      await handleTransfer(room, stubs[2].client, { operationId: opWaiting, recipientUserId: users[1], amountCents: 200_000 });
      expect(stubs[2].sent.at(-1)?.data).toMatchObject({ success: true, operationId: opWaiting, newBalance: 300_000 });
      expect([players[2].chips, players[1].chips]).toEqual([300_000, 2_200_000]);
      expect([balance(users[2]), balance(users[1])]).toEqual([300_000, 2_200_000]);

      // En LOBBY con countdown activo: jugador no en espera rechazado.
      room.state.phase = 'LOBBY';
      players[2].isWaiting = false;
      room.state.countdown = 3;
      const opCd = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: opCd, recipientUserId: users[1], amountCents: 100_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Podrás transferir cuando termine la mano' });
      expect(transferRows(opCd)).toBe(0);

      // Volver a LOBBY sin countdown: validar mínimo, múltiplos, máximo, auto-transferencia y saldo insuficiente (RAM y BD).
      room.state.countdown = -1;
      for (const bad of [50_000, 150_000, 50_100_000]) {
        const opBad = randomUUID();
        await handleTransfer(room, stubs[0].client, { operationId: opBad, recipientUserId: users[1], amountCents: bad });
        expect(stubs[0].sent.at(-1)?.data?.success).toBe(false);
        expect(transferRows(opBad)).toBe(0);
      }
      // Saldo insuficiente en RAM (P2 tiene 300_000).
      const opInsRam = randomUUID();
      await handleTransfer(room, stubs[2].client, { operationId: opInsRam, recipientUserId: users[1], amountCents: 400_000 });
      expect(stubs[2].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Saldo insuficiente en la mesa' });
      expect(transferRows(opInsRam)).toBe(0);

      // Saldo insuficiente en BD (RAM adelantada vs wallet real tras débito externo no sincronizado).
      expect(json(`select public.process_ledger_entry(:'u',200000,'adjustment','debit')`, { u: users[2] }, true).success).toBe(true);
      const opInsDb = randomUUID();
      await handleTransfer(room, stubs[2].client, { operationId: opInsDb, recipientUserId: users[1], amountCents: 200_000 });
      expect(stubs[2].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Saldo insuficiente', retryable: false });
      expect(transferRows(opInsDb)).toBe(0);
      expect(balance(users[2])).toBe(100_000);

      // Límite diario por monto ($1.000.000 = 100_000_000 centavos en 24 h): 2×50M pasan, 3ª rechazada.
      for (let i = 0; i < 2; i++) {
        const opMax = randomUUID();
        await handleTransfer(room, stubs[0].client, { operationId: opMax, recipientUserId: users[1], amountCents: 50_000_000 });
        expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: true, amountCents: 50_000_000 });
      }
      const opOverAmt = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: opOverAmt, recipientUserId: users[1], amountCents: 100_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({
        success: false, error: 'Superas el máximo de $1.000.000 transferidos en 24 horas', retryable: false,
      });
      expect(transferRows(opOverAmt)).toBe(0);
      expect(players[0].chips).toBe(balance(users[0]));

      // Límite diario por conteo (10 transferencias en 24 h): 10×100_000 de P1 pasan, 11ª rechazada.
      for (let i = 0; i < 10; i++) {
        const opCnt = randomUUID();
        await handleTransfer(room, stubs[1].client, { operationId: opCnt, recipientUserId: users[0], amountCents: 100_000 });
        expect(stubs[1].sent.at(-1)?.data).toMatchObject({ success: true });
      }
      const opOverCnt = randomUUID();
      await handleTransfer(room, stubs[1].client, { operationId: opOverCnt, recipientUserId: users[0], amountCents: 100_000 });
      expect(stubs[1].sent.at(-1)?.data).toMatchObject({
        success: false, error: 'Llegaste al máximo de 10 transferencias en 24 horas', retryable: false,
      });
      expect(transferRows(opOverCnt)).toBe(0);
      expect(players[0].chips).toBe(balance(users[0]));
      expect(players[1].chips).toBe(balance(users[1]));
    });

    it('ID-34 operación en vuelo no inicia partida y misma operationId no descuenta dos veces (ni permite otro payload)', async () => {
      const { room, users, players, stubs } = await setupLobbyWallet(3, [600_000, 1_000_000, 1_000_000], { transfersEnabled: true });
      const startSpy = vi.spyOn(room, 'startNewGame').mockImplementation(() => {});
      let releaseTransfer!: () => void;
      const inFlightReached = new Promise<void>(r => {
        transferResponse = async (_args, execute) => {
          r();
          await new Promise<void>(res => { releaseTransfer = res; });
          return execute();
        };
      });

      const op = randomUUID();
      // P0 inicia transferencia de 200_000 (lo dejará en 400_000 < minPique 500_000) mientras countdown == -1.
      const pendingTx = handleTransfer(room, stubs[0].client, { operationId: op, recipientUserId: users[1], amountCents: 200_000 });
      await inFlightReached;
      expect(room.transfersInFlight).toBe(1);

      // Segunda transferencia concurrente del mismo emisor es rechazada sin entrar a PostgreSQL.
      const opConcurrent = randomUUID();
      await handleTransfer(room, stubs[0].client, { operationId: opConcurrent, recipientUserId: users[2], amountCents: 100_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: false, error: 'Ya hay una transferencia en curso', retryable: true });
      expect(transferRows(opConcurrent)).toBe(0);

      // Todos listos → countdown baja hasta el último tick, pero NO arranca mientras transfersInFlight > 0.
      const tickSecond = () => { room.clock.currentTime -= 1_001; room.clock.tick(); };
      players.forEach(p => { p.isReady = true; });
      room.checkStartCountdown();
      expect(room.state.countdown).toBe(5);
      for (let i = 0; i < 6; i++) tickSecond();
      expect(startSpy).not.toHaveBeenCalled();
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.countdown).toBe(1);

      // Al resolverse la transferencia en vuelo, P0 baja a 400_000 < minPique → el countdown se cancela sin iniciar.
      transferResponse = undefined;
      releaseTransfer();
      await pendingTx;
      expect(room.transfersInFlight).toBe(0);
      expect(players[0].chips).toBe(400_000);
      expect(players[1].chips).toBe(1_200_000);
      tickSecond();
      expect(startSpy).not.toHaveBeenCalled();
      expect(room.state.countdown).toBe(-1);
      expect(room.state.phase).toBe('LOBBY');

      // Reintento con mismo operationId no vuelve a descontar ni enviar transfer-received duplicado.
      const beforeReceivedCount = stubs[1].sent.filter(m => m.type === 'transfer-received').length;
      await handleTransfer(room, stubs[0].client, { operationId: op, recipientUserId: users[1], amountCents: 200_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: true, operationId: op, newBalance: 400_000 });
      expect(stubs[1].sent.filter(m => m.type === 'transfer-received')).toHaveLength(beforeReceivedCount);
      expect(transferRows(op)).toBe(1);
      expect(transferLedgerRows(op)).toBe(2);
      expect([players[0].chips, players[1].chips]).toEqual([400_000, 1_200_000]);
      expect([balance(users[0]), balance(users[1])]).toEqual([400_000, 1_200_000]);

      // Mismo operationId con otro monto se rechaza en PostgreSQL sin mover dinero.
      await handleTransfer(room, stubs[0].client, { operationId: op, recipientUserId: users[1], amountCents: 300_000 });
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: false, error: 'La operación ya existe con otros datos', retryable: false });
      expect([balance(users[0]), balance(users[1])]).toEqual([400_000, 1_200_000]);

      // Al gastar el resto, el mismo recibo debe poder recuperarse con saldo cero.
      const last = { operationId: randomUUID(), recipientUserId: users[1], amountCents: 400_000 };
      for (let attempt = 0; attempt < 2; attempt++) {
        await handleTransfer(room, stubs[0].client, last);
        expect(stubs[0].sent.at(-1)?.data).toMatchObject({ success: true, operationId: last.operationId, newBalance: 0 });
        expect(transferRows(last.operationId)).toBe(1);
        expect(transferLedgerRows(last.operationId)).toBe(2);
        expect(users.map(balance)).toEqual([0, 1_600_000, 1_000_000]);
      }
      expect(stubs[1].sent.filter(m => m.type === 'transfer-received')).toHaveLength(beforeReceivedCount + 1);
      await handleTransfer(room, stubs[0].client, {...last,recipientUserId:users[2]});
      expect(stubs[0].sent.at(-1)?.data).toMatchObject({success:false,error:'Saldo insuficiente en la mesa'});
      expect(users.map(balance)).toEqual([0, 1_600_000, 1_000_000]);
    });

    it('ID-34 operación en vuelo que conserva minPique detiene el último tick y al terminar arranca con saldo conciliado', async () => {
      const { room, users, players, stubs } = await setupLobbyWallet(3, 1_000_000, { transfersEnabled: true });
      const startSpy = vi.spyOn(room, 'startNewGame').mockImplementation(() => {});
      let releaseTransfer!: () => void;
      const inFlight = new Promise<void>(r => {
        transferResponse = async (_args, execute) => {
          r();
          await new Promise<void>(res => { releaseTransfer = res; });
          return execute();
        };
      });
      const op = randomUUID();
      const pending = handleTransfer(room, stubs[0].client, { operationId: op, recipientUserId: users[1], amountCents: 200_000 });
      await inFlight;

      const tickSecond = () => { room.clock.currentTime -= 1_001; room.clock.tick(); };
      players.forEach(p => { p.isReady = true; });
      room.checkStartCountdown();
      for (let i = 0; i < 6; i++) tickSecond();
      expect(startSpy).not.toHaveBeenCalled();
      expect(room.state.countdown).toBe(1);

      transferResponse = undefined;
      releaseTransfer();
      await pending;
      expect([players[0].chips, players[1].chips]).toEqual([800_000, 1_200_000]);
      expect([balance(users[0]), balance(users[1])]).toEqual([800_000, 1_200_000]);
      tickSecond();
      expect(startSpy).toHaveBeenCalledTimes(1);
    });

    it.each([2, 3, 4, 5, 6, 7])('ID-35 crédito externo durante mano + aviso Redis duplicado + respaldo al volver/reconectar sin duplicar juegos (N=%i)', async (n) => {
      const f = await setup(Array(n).fill(100_000));
      const { room, players, game } = f;
      const users = players.map(p => p.supabaseUserId);
      const table = sql(`select table_id from public.games where id=:'g'`, { g: game });
      for (let i = 0; i < n; i++) setWalletCursor(room, users[i], seqOf(users[i]));

      // 1) Crédito externo durante GUERRA con 3 avisos Redis duplicados (2 concurrentes + 1 posterior).
      expect(json(`select public.process_ledger_entry(:'u',300000,'deposit','credit')`, { u: users[0] }, true).success).toBe(true);
      handleWalletCreditMessage(room, JSON.stringify({ userId: users[0] }));
      handleWalletCreditMessage(room, JSON.stringify({ userId: users[0] }));
      await syncPlayerWallet(room, users[0]);
      handleWalletCreditMessage(room, JSON.stringify({ userId: users[0] }));
      await syncPlayerWallet(room, users[0]);
      expect(players[0].chips).toBe(balance(users[0]));
      expect(players[0].chips).toBe(initial - 100_000 + 300_000);

      // 2) Intercalar movimientos de juego (bet, refund, award_pot) y otro depósito externo sin aviso Redis.
      const betOp = `qa35-bet-${game}-${users[1]}`;
      expect(await SupabaseService.recordBet(users[1], 50_000, game, table, { phase: 'GUERRA', operationId: betOp })).toMatchObject({ success: true });
      players[1].chips -= 50_000;
      players[1].totalMainBet += 50_000;
      room.state.pot += 50_000;
      expect(await SupabaseService.refundPlayer(users[1], 50_000, game, `qa35-ref-${game}`)).toMatchObject({ success: true });
      players[1].chips += 50_000;
      players[1].totalMainBet -= 50_000;
      room.state.pot -= 50_000;
      // Crédito externo para users[1] sin emitir aviso Redis (aviso perdido).
      expect(json(`select public.process_ledger_entry(:'u',400000,'deposit','credit')`, { u: users[1] }, true).success).toBe(true);

      // Respaldo al volver a LOBBY (syncAllSeatedWallets) aplica solo los 400_000 externos, nunca bet/refund.
      await syncAllSeatedWallets(room);
      await syncAllSeatedWallets(room);
      expect(players[1].chips).toBe(balance(users[1]));
      expect(players[1].chips).toBe(initial - 100_000 + 400_000);
      for (let i = 0; i < n; i++) expect(players[i].chips).toBe(balance(users[i]));

      // 3) Aviso perdido durante mano + lectura de respaldo al reconectar por identidad (ghost restore).
      players[0].connected = false;
      expect(json(`select public.process_ledger_entry(:'u',200000,'adjustment','credit')`, { u: users[0] }, true).success).toBe(true);
      const newClient = clientStub('seat-0-rejoined');
      await handleConnectionJoin(room, newClient.client, { nickname: 'QA 0', userId: users[0], chips: players[0].chips });
      // Esperar la lectura de respaldo disparada por handleConnectionJoin.
      await syncPlayerWallet(room, users[0]);
      const rejoined = room.state.players.get('seat-0-rejoined')!;
      expect(rejoined.chips).toBe(balance(users[0]));
      expect(rejoined.chips).toBe(initial - 100_000 + 300_000 + 200_000);
      inventory(room);
    });

    it('ID-35 jugador sin saldo no puede apostar ni igualar gratis sin crédito confirmado; tras confirmar crédito sí puede', async () => {
      const f = await setup([300_000, 100_000, 100_000, 100_000]);
      const { room, players, game } = f;
      const users = players.map(p => p.supabaseUserId);
      for (let i = 0; i < 4; i++) setWalletCursor(room, users[i], seqOf(users[i]));
      room.state.phase = 'GUERRA';
      room.state.currentMaxBet = 200_000;
      room.state.highestBetPlayerId = players[0].id;
      players[0].roundBet = 200_000;
      players[0].hasActed = true;
      room.state.turnPlayerId = players[1].id;

      // Dejar wallet de P1 en 0 por ajuste externo confirmado y sincronizado a RAM (chips === 0, isAllIn === false).
      expect(json(`select public.process_ledger_entry(:'u',900000,'adjustment','debit')`, { u: users[1] }, true).success).toBe(true);
      await syncPlayerWallet(room, users[1]);
      expect(players[1].chips).toBe(0);
      expect(balance(users[1])).toBe(0);
      expect(players[1].isAllIn).toBe(false);

      const potBefore = room.state.pot;
      const ledgerBefore = ledger(game).length;
      const c1 = clientStub(players[1].id);
      room.clientMap.set(players[1].id, c1.client);

      // Intentar igualar con saldo 0 ante apuesta abierta de 200_000: NO puede quedarse elegible/all-in gratis!
      await handlePlayerAction(room, c1.client, { action: 'igualar' });
      expect(players[1].isFolded).toBe(true);
      expect(players[1].isAllIn).toBe(false);
      expect(room.state.pot).toBe(potBefore);
      expect(ledger(game)).toHaveLength(ledgerBefore);
      expect(balance(users[1])).toBe(0);
      inventory(room);

      // P2 parece tener fichas en RAM pero su wallet real en PostgreSQL cayó a 0 (débito no sincronizado): recordBet falla cerrado.
      room.state.turnPlayerId = players[2].id;
      players[2].isFolded = false;
      players[2].hasActed = false;
      expect(json(`select public.process_ledger_entry(:'u',900000,'adjustment','debit')`, { u: users[2] }, true).success).toBe(true);
      expect(balance(users[2])).toBe(0);
      const c2 = clientStub(players[2].id);
      room.clientMap.set(players[2].id, c2.client);
      await handlePlayerAction(room, c2.client, { action: 'igualar' });
      expect(players[2].isFolded).toBe(true);
      expect(room.state.pot).toBe(potBefore);
      expect(ledger(game)).toHaveLength(ledgerBefore);
      expect(balance(users[2])).toBe(0);

      // Ahora P2 recibe un crédito externo confirmado en PostgreSQL y WalletSync lo aplica → sí puede igualar!
      expect(json(`select public.process_ledger_entry(:'u',300000,'deposit','credit')`, { u: users[2] }, true).success).toBe(true);
      await syncPlayerWallet(room, users[2]);
      expect(players[2].chips).toBe(300_000);
      expect(balance(users[2])).toBe(300_000);
      players[2].isFolded = false;
      players[2].hasActed = false;
      room.state.turnPlayerId = players[2].id;
      await handlePlayerAction(room, c2.client, { action: 'igualar' });
      expect(players[2].isFolded).toBe(false);
      expect(players[2].chips).toBe(100_000);
      expect(balance(users[2])).toBe(100_000);
      expect(room.state.pot).toBe(potBefore + 200_000);
      inventory(room);
    });

    it('ID-35 aviso Redis perdido al volver a LOBBY: notifyInsufficientBalance sincroniza el depósito y libera broke_choosing', async () => {
      const { room, users, players } = await setupLobbyWallet(3, [200_000, 1_000_000, 1_000_000], { firstGame: true });
      // Depósito externo confirmado sin aviso Redis mientras P0 tenía 200_000 < minPique (500_000).
      expect(json(`select public.process_ledger_entry(:'u',400000,'deposit','credit')`, { u: users[0] }, true).success).toBe(true);
      expect(balance(users[0])).toBe(600_000);

      // Al volver a LOBBY, notifyInsufficientBalance marca broke_choosing y lanza syncAllSeatedWallets de respaldo.
      room.notifyInsufficientBalance();
      await vi.waitFor(() => expect(players[0].chips).toBe(600_000));
      await vi.waitFor(() => expect(players[0].lobbyStatus).toBe(''));
      expect(players[0].isWaiting).toBe(false);
      // Repetir respaldo no duplica el crédito.
      await syncAllSeatedWallets(room);
      expect(players[0].chips).toBe(600_000);
      expect(balance(users[0])).toBe(600_000);
    });

    it('ID-35 (H11) débito externo pendiente en WalletSync detiene el último tick de arranque y crédito posterior reactiva el countdown sin lobbyStatus', async () => {
      const { room, users, players } = await setupLobbyWallet(3, [500_000, 1_000_000, 1_000_000], { firstGame: true, transfersEnabled: false });
      const startSpy = vi.spyOn(room, 'startNewGame').mockImplementation(() => {});
      players.forEach(p => { p.isReady = true; });
      room.checkStartCountdown();
      expect(room.state.countdown).toBe(5);
      // Avanzar 4 ticks hasta countdown === 1 (último tick pendiente).
      const tickSecond = () => { room.clock.currentTime -= 1_001; room.clock.tick(); };
      for (let i = 0; i < 4; i++) tickSecond();
      expect(room.state.countdown).toBe(1);
      expect(startSpy).not.toHaveBeenCalled();

      // Débito externo confirmado en PostgreSQL (P0 baja a 400_000 < minPique 500_000),
      // mientras la lectura de WalletSync queda en vuelo justo durante el último tick.
      expect(json(`select public.process_ledger_entry(:'u',100000,'adjustment','debit')`, { u: users[0] }, true).success).toBe(true);
      expect(balance(users[0])).toBe(400_000);

      let releaseSync!: () => void;
      const syncInFlight = new Promise<void>(r => {
        ledgerQueryResponse = async (userId, _after, execute) => {
          if (userId === users[0]) {
            r();
            await new Promise<void>(res => { releaseSync = res; });
          }
          return execute();
        };
      });
      const pendingSync = syncPlayerWallet(room, users[0]);
      await syncInFlight;

      // Último tick llega mientras WalletSync aún no aplicó el débito externo → NO debe arrancar la partida!
      tickSecond();
      expect(startSpy).not.toHaveBeenCalled();
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.countdown).toBe(1);

      // Al resolverse WalletSync, P0 baja a 400_000 (< minPique) y el countdown se cancela (sin lobbyStatus).
      ledgerQueryResponse = undefined;
      releaseSync();
      await pendingSync;
      expect(players[0].chips).toBe(400_000);
      expect(players[0].lobbyStatus).toBe('');
      expect(room.state.countdown).toBe(-1);
      expect(startSpy).not.toHaveBeenCalled();

      // Crédito externo posterior repone el mínimo (400_000 + 200_000 = 600_000 >= minPique) sin lobbyStatus:
      // WalletSync → onPlayerChipsChanged debe reevaluar y reactivar el countdown automáticamente!
      expect(json(`select public.process_ledger_entry(:'u',200000,'deposit','credit')`, { u: users[0] }, true).success).toBe(true);
      await syncPlayerWallet(room, users[0]);
      expect(players[0].chips).toBe(600_000);
      expect(balance(users[0])).toBe(600_000);
      expect(room.state.countdown).toBe(5);

      // Al completarse los 5 ticks sí arranca la mano con los saldos conciliados.
      for (let i = 0; i < 5; i++) tickSecond();
      expect(startSpy).toHaveBeenCalledTimes(1);
    });
  });
});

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
    // incidente y cierra en revisión manual al carecer del sello del protocolo 2.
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
