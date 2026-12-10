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
import { handleAbandon } from '../commands/RoomLifecycleCommand';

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
let awardResponse: ((args: Record<string, unknown>, execute: () => Response) => Promise<Response>) | undefined;
let ledgerResponse: typeof awardResponse;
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
    const respond = name === 'award_pot' ? awardResponse : name === 'process_ledger_entry' ? ledgerResponse : undefined;
    return respond ? respond(args, execute) : execute();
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
  afterAll(() => { process.env.PGDATABASE = 'postgres'; });
  const initial = 1_000_000;
  const balance = (user: string): number => Number(sql(`select balance_cents from public.wallets where user_id=:'user'`, { user }));
  const ledger = (game: string) => json(`select coalesce(jsonb_agg(to_jsonb(l) order by id),'[]')
    from public.ledger l where game_id=:'game'`, { game });
  const inventory = (room: MesaRoom) => expect([
    ...room.deck, ...room.getPlayers().flatMap(p => p.cards.split(',').filter(Boolean)),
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
