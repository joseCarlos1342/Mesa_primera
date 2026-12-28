import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { Client } from 'colyseus';
import config from '@colyseus/tools';
import { GameState, Player } from '../../schemas/GameState';
import * as waiting from '../core/WaitingRoom';
import { ColyseusTestServer, boot } from '@colyseus/testing';
import { MesaRoom } from '../MesaRoom';
import { SupabaseService } from '../../services/SupabaseService';
import { createMesaTestContext, getAvailableTestPort } from './mesa-room-test-helpers';
import { setWalletCursor, syncPlayerWallet } from '../core/WalletSync';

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
vi.mock('../../services/LiveKitModerationService', () => ({ LiveKitModerationService: { muteParticipant: vi.fn(), unmuteParticipant: vi.fn(), removeParticipant: vi.fn() } }));
vi.mock('../../services/AlertService', () => ({ AlertService: new Proxy({}, { get: () => vi.fn().mockResolvedValue(undefined) }) }));
vi.mock('../../services/SupabaseService', () => ({
  SupabaseService: new Proxy({
    hasPendingDepositRequest: vi.fn().mockResolvedValue(false),
    collectPiqueBandaDebts: vi.fn().mockResolvedValue({ status: 'confirmed', idempotent: false, collected: [], remainingCents: 0 }),
    getExternalWalletMovements: vi.fn().mockResolvedValue([]),
    checkTableAccess: vi.fn().mockResolvedValue({ blocked: false }),
    createGameSession: vi.fn().mockResolvedValue(true),
    recordBet: vi.fn().mockResolvedValue({ success: true }),
    saveRecoveryCheckpoint: vi.fn().mockResolvedValue({ success: true }),
  } as Record<string, unknown>, {
    get: (target, key: string) => {
      if (!(key in target)) target[key] = vi.fn().mockResolvedValue({ success: true });
      return target[key];
    },
  }),
}));

const MIN_PIQUE = 500_000;
const room2Session = (internalRoom: any, player: any) => [...internalRoom.state.players.entries()].find(([, p]: any) => p === player)![0];

describe('Sala de espera: jugador sin saldo', () => {
  let colyseus: ColyseusTestServer;
  beforeAll(async () => {
    colyseus = await boot(config({ initializeGameServer: (gs) => { gs.define('mesa_primera', MesaRoom); } }), await getAvailableTestPort());
  }, 30_000);
  afterAll(async () => { await colyseus.cleanup(); }, 30_000);

  async function brokeTable(tableId: string, playerCount = 4) {
    const ctx = await createMesaTestContext(colyseus, { tableId, playerCount });
    const { room, internalRoom, players } = ctx;
    internalRoom.seatOrder = [...ctx.ids];
    room.state.phase = 'LOBBY';
    room.state.isFirstGame = false;
    room.state.minPique = MIN_PIQUE;
    players[2].chips = 0;
    internalRoom.notifyInsufficientBalance();
    return ctx;
  }

  it.each(['LOBBY', 'APUESTA_4_CARTAS'])('el cliente recibe el nuevo saldo en %s sin reconectar ni duplicar el abono', async phase => {
    const { room, internalRoom, ids, players, clients } = await createMesaTestContext(colyseus, { tableId: 'recarga-' + phase });
    const userId = '56e3f6ff-6bfb-47ff-9df1-f74e024335f5';
    room.state.phase = phase;
    players[0].supabaseUserId = userId;
    setWalletCursor(internalRoom, userId, 10);
    const chips = players[0].chips;
    const received = vi.fn();
    clients[0].onMessage('wallet-updated', received);
    const movements = vi.mocked(SupabaseService.getExternalWalletMovements);
    const deposit = { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: 1_000_000 } as const;
    movements.mockResolvedValueOnce([deposit]).mockResolvedValueOnce([deposit]);

    internalRoom.redisSub.emit('message', 'wallet_credit', JSON.stringify({ userId }));
    internalRoom.redisSub.emit('message', 'wallet_credit', JSON.stringify({ userId }));

    await vi.waitFor(() => {
      expect(clients[0].state.players.get(ids[0])?.chips).toBe(chips + deposit.amount_cents);
      expect(received).toHaveBeenCalledExactlyOnceWith({ deltaCents: deposit.amount_cents, chips: chips + deposit.amount_cents });
    });
    expect(clients[0].sessionId).toBe(ids[0]);
    expect(clients[0].state.phase).toBe(phase);
    expect(clients[0].state.players.get(ids[1])?.chips).toBe(chips);
  });

  it('el jugador sin saldo queda en espera, ve sus opciones y no bloquea el arranque', async () => {
    const { room, internalRoom, players, clients } = await brokeTable('broke-no-bloquea');
    expect(players[2].isWaiting).toBe(true);
    expect(players[2].lobbyStatus).toBe('broke_choosing');
    internalRoom.promoteWaitingPlayers();
    expect(players[2].isWaiting).toBe(true);
    for (const i of [0, 1, 3]) clients[i].send('toggleReady', { isReady: true });
    await vi.waitFor(() => expect(room.state.countdown).toBeGreaterThan(0));
    internalRoom.stopCountdown();
  });

  it('sale automáticamente si no elige en el plazo', async () => {
    const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
    MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, brokeChoice: 30 };
    try {
      const { room, ids } = await brokeTable('broke-timeout');
      await vi.waitFor(() => expect(room.state.players.has(ids[2])).toBe(false));
    } finally { MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays; }
  });

  it('salir elimina al jugador', async () => {
    const { room, ids, clients } = await brokeTable('broke-salir');
    clients[2].send('broke-choice', { choice: 'leave' });
    await vi.waitFor(() => expect(room.state.players.has(ids[2])).toBe(false));
  });

  it('espectador aprobado por unanimidad se queda', async () => {
    const { room, ids, players, clients } = await brokeTable('broke-espectar-ok');
    clients[2].send('broke-choice', { choice: 'spectate' });
    await vi.waitFor(() => expect(room.state.spectatorVoteTargetId).toBe(ids[2]));
    expect(players[2].lobbyStatus).toBe('spectator_vote');
    // El propio jugador no vota.
    clients[2].send('spectator-vote', { approve: true });
    for (const i of [0, 1, 3]) clients[i].send('spectator-vote', { approve: true });
    await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('spectator'));
    expect(room.state.spectatorVoteTargetId).toBe('');
    expect(room.state.players.has(ids[2])).toBe(true);
  });

  it('un rechazo deja solo recargar o salir y luego sale al vencer el plazo', async () => {
    const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
    const { room, ids, players, clients } = await brokeTable('broke-espectar-no');
    MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, brokeChoice: 60 };
    try {
      clients[2].send('broke-choice', { choice: 'spectate' });
      await vi.waitFor(() => expect(room.state.spectatorVoteTargetId).toBe(ids[2]));
      clients[0].send('spectator-vote', { approve: false });
      await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('broke_rejected'));
      // Ya no puede volver a pedir espectar.
      clients[2].send('broke-choice', { choice: 'spectate' });
      await new Promise(r => setTimeout(r, 20));
      expect(room.state.spectatorVoteTargetId).toBe('');
      await vi.waitFor(() => expect(room.state.players.has(ids[2])).toBe(false));
    } finally { MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays; }
  });

  it('no votar en el plazo cuenta como rechazo', async () => {
    const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
    MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, spectatorVote: 300 };
    try {
      const { room, ids, players, clients } = await brokeTable('broke-espectar-abstencion');
      clients[2].send('broke-choice', { choice: 'spectate' });
      await vi.waitFor(() => expect(room.state.spectatorVoteTargetId).toBe(ids[2]));
      clients[0].send('spectator-vote', { approve: true });
      clients[1].send('spectator-vote', { approve: true });
      await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('broke_rejected'));
    } finally { MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays; }
  });

  it('recarga enviada: queda como espectador sin votación y los activos votan esperar', async () => {
    const { room, internalRoom, ids, players, clients } = await brokeTable('broke-recarga-esperar');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('recharge_pending'));
    expect(room.state.rechargeWaitVoting).toBe(true);
    expect(room.state.rechargeWaitTargetIds).toBe(ids[2]);
    // Mientras se vota, la partida no arranca.
    for (const i of [0, 1, 3]) clients[i].send('toggleReady', { isReady: true });
    await new Promise(r => setTimeout(r, 50));
    expect(room.state.countdown).toBe(-1);
    // P2 vota 5 y P1 vota 15 después: gana esperar con el tiempo del primero (P2).
    clients[1].send('recharge-wait-vote', { choice: 'wait', minutes: 5 });
    await new Promise(r => setTimeout(r, 20));
    clients[0].send('recharge-wait-vote', { choice: 'wait', minutes: 15 });
    clients[3].send('recharge-wait-vote', { choice: 'no_wait' });
    await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(false));
    expect(room.state.rechargeWaitMinutes).toBe(5);
    expect(room.state.rechargeWaitUntil).toBeGreaterThan(Date.now());
    await new Promise(r => setTimeout(r, 50));
    expect(room.state.countdown).toBe(-1);
    internalRoom.clearWaitingRoomTimers();
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
  });

  it('gana no esperar: arranca sin el jugador, que sigue como espectador', async () => {
    const { room, internalRoom, players, clients } = await brokeTable('broke-recarga-no-esperar');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(true));
    for (const i of [0, 1, 3]) clients[i].send('toggleReady', { isReady: true });
    clients[0].send('recharge-wait-vote', { choice: 'wait', minutes: 10 });
    clients[1].send('recharge-wait-vote', { choice: 'no_wait' });
    clients[3].send('recharge-wait-vote', { choice: 'no_wait' });
    await vi.waitFor(() => expect(room.state.countdown).toBeGreaterThan(0));
    expect(players[2].lobbyStatus).toBe('recharge_pending');
    expect(players[2].isWaiting).toBe(true);
    internalRoom.stopCountdown();
    internalRoom.clearWaitingRoomTimers();
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
  });

  it('al vencer la espera se vuelve a votar', async () => {
    const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
    MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, minuteMs: 100 }; // 5 min → 500 ms
    try {
      const { room, internalRoom, clients } = await brokeTable('broke-recarga-revotar');
      vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
      clients[2].send('broke-choice', { choice: 'recharge_submitted' });
      await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(true));
      for (const i of [0, 1, 3]) clients[i].send('recharge-wait-vote', { choice: 'wait', minutes: 5 });
      await vi.waitFor(() => expect(room.state.rechargeWaitUntil).toBeGreaterThan(0));
      expect(room.state.rechargeWaitVoting).toBe(false);
      await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(true), { timeout: 2_000 });
      expect(room.state.rechargeWaitUntil).toBe(0);
      internalRoom.clearWaitingRoomTimers();
    } finally {
      MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays;
      vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
    }
  });

  it('no acepta "recarga enviada" si no hay solicitud pendiente o no se puede verificar', async () => {
    const { players, clients } = await brokeTable('broke-recarga-falsa');
    for (const answer of [false, null]) {
      vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValueOnce(answer as never);
      clients[2].send('broke-choice', { choice: 'recharge_submitted' });
      await new Promise(r => setTimeout(r, 30));
      expect(players[2].lobbyStatus).toBe('broke_choosing');
    }
  });

  it('acreditada la recarga, vuelve a jugar sin votación y se cierra la espera', async () => {
    const { room, internalRoom, ids, players, clients } = await brokeTable('broke-recarga-aprobada');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(true));
    players[2].chips = 1_000_000;
    await internalRoom.onPlayerChipsChanged(ids[2]);
    expect(players[2].lobbyStatus).toBe('');
    expect(players[2].isWaiting).toBe(false);
    expect(room.state.rechargeWaitVoting).toBe(false);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
  });

  it('recarga rechazada por el admin: vuelve a sus opciones; si ya era espectador aprobado, sigue espectando', async () => {
    const { room, internalRoom, ids, players, clients } = await brokeTable('broke-recarga-rechazada');
    setWalletCursor(internalRoom, players[2].supabaseUserId, 0);
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('recharge_pending'));
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
    await internalRoom.checkPendingRecharges();
    expect(players[2].lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitTargetIds).toBe('');

    internalRoom.waitingRoom.spectatorApproved.add(ids[2]);
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('recharge_pending'));
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
    await internalRoom.checkPendingRecharges();
    expect(players[2].lobbyStatus).toBe('spectator');
    internalRoom.clearWaitingRoomTimers();
  });

  describe('cobro de banda pendiente al acreditarse la recarga', () => {
    async function creditRecharge(internalRoom: any, userId: string, amount: number) {
      vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
        { sequence: 10, type: 'deposit', direction: 'credit', amount_cents: amount },
      ] as never);
      setWalletCursor(internalRoom, userId, 1);
      await syncPlayerWallet(internalRoom, userId);
    }

    it('cobra lo pendiente al acreedor sentado y luego decide si vuelve a jugar', async () => {
      const { room, internalRoom, players } = await brokeTable('deuda-cobro-ok');
      const collect = vi.mocked(SupabaseService.collectPiqueBandaDebts);
      collect.mockClear();
      collect.mockResolvedValueOnce({ status: 'confirmed', idempotent: false, remainingCents: 0,
        collected: [{ creditorUserId: players[1].supabaseUserId, amountCents: 50_000 }] } as never);
      const p1Before = players[1].chips;
      await creditRecharge(internalRoom, players[2].supabaseUserId, 1_000_000);
      await vi.waitFor(() => expect(players[2].lobbyStatus).toBe(''));
      expect(collect).toHaveBeenCalledTimes(1);
      expect(collect.mock.calls[0][0]).toBe(players[2].supabaseUserId);
      expect(players[2].chips).toBe(950_000);
      expect(players[1].chips).toBe(p1Before + 50_000);
      expect(players[2].isWaiting).toBe(false);
      expect(room.state.phase).toBe('LOBBY');
    });

    it('tres clientes: P3 espera el cobro de $500 a favor de P2 antes de poder marcar listo', async () => {
      const { room, internalRoom, players, clients } = await brokeTable('tres-recarga-banda', 3);
      const [p1, p2, p3] = players;
      const balances = [p1.chips, p2.chips];
      const confirm = Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
      const collect = vi.mocked(SupabaseService.collectPiqueBandaDebts);
      collect.mockClear().mockReturnValueOnce(confirm.promise);
      vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValueOnce(true);
      clients[2].send('broke-choice', { choice: 'recharge_submitted' });
      await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(true));
      clients[0].send('recharge-wait-vote', { choice: 'wait', minutes: 5 });
      clients[1].send('recharge-wait-vote', { choice: 'no_wait' });
      await vi.waitFor(() => expect(room.state.rechargeWaitVoting).toBe(false));
      expect(room.state.rechargeWaitUntil).toBe(0);
      await creditRecharge(internalRoom, p3.supabaseUserId, 1_000_000);
      clients[2].send('toggleReady', { isReady: true });
      // El siguiente mensaje por el mismo transporte sirve de barrera al anterior.
      const resynced = new Promise<void>(resolve => clients[2].onMessage('room-config', () => resolve()));
      clients[2].send('request-resync');
      await resynced;
      expect(p3).toMatchObject({ isWaiting: true, isReady: false, lobbyStatus: 'recharge_pending' });
      expect(p2.chips).toBe(balances[1]);
      confirm.resolve({ status: 'confirmed', idempotent: false, remainingCents: 0,
        collected: [{ creditorUserId: p2.supabaseUserId, amountCents: 50_000 }] });
      await vi.waitFor(() => expect(p3.isWaiting).toBe(false));
      clients[2].send('toggleReady', { isReady: true });
      await vi.waitFor(() => expect(p3.isReady).toBe(true));
      expect(collect).toHaveBeenCalledTimes(1);
      expect([p1.chips, p2.chips, p3.chips]).toEqual([balances[0], balances[1] + 50_000, 950_000]);
    });

    it('si tras cobrar lo pendiente no llega al pique mínimo sigue sin saldo', async () => {
      const { internalRoom, players } = await brokeTable('deuda-cobro-insuficiente');
      vi.mocked(SupabaseService.collectPiqueBandaDebts).mockResolvedValueOnce({ status: 'confirmed', idempotent: false, remainingCents: 0,
        collected: [{ creditorUserId: players[1].supabaseUserId, amountCents: 200_000 }] } as never);
      await creditRecharge(internalRoom, players[2].supabaseUserId, 600_000);
      await vi.waitFor(() => expect(players[2].chips).toBe(400_000));
      expect(players[2].lobbyStatus).toBe('broke_choosing');
      expect(players[2].isWaiting).toBe(true);
    });

    it('resultado incierto: reintenta con la misma operación y aplica una sola vez', async () => {
      const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
      MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, debtRetry: 5 };
      try {
        const { internalRoom, players } = await brokeTable('deuda-cobro-incierto');
        const collect = vi.mocked(SupabaseService.collectPiqueBandaDebts);
        collect.mockClear();
        const confirmed = { status: 'confirmed', idempotent: true, remainingCents: 0,
          collected: [{ creditorUserId: players[1].supabaseUserId, amountCents: 50_000 }] };
        collect.mockResolvedValueOnce({ status: 'uncertain', error: 'timeout' } as never)
          .mockResolvedValueOnce(confirmed as never)
          .mockResolvedValueOnce(confirmed as never);
        const p1Before = players[1].chips;
        await creditRecharge(internalRoom, players[2].supabaseUserId, 1_000_000);
        await vi.waitFor(() => expect(players[2].lobbyStatus).toBe(''));
        expect(collect).toHaveBeenCalledTimes(2);
        expect(collect.mock.calls[0][1]).toBe(collect.mock.calls[1][1]);
        expect(players[2].chips).toBe(950_000);
        expect(players[1].chips).toBe(p1Before + 50_000);
        // Un aviso repetido de recarga no vuelve a aplicar el mismo cobro.
        await internalRoom.collectBandaDebts(room2Session(internalRoom, players[2]), collect.mock.calls[0][1]);
        expect(players[2].chips).toBe(950_000);
      } finally { MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays; }
    });

    it('rechazo o incertidumbre persistente: no toca fichas y no lo deja jugar', async () => {
      const delays = MesaRoom.WAITING_ROOM_TIMEOUTS_MS;
      MesaRoom.WAITING_ROOM_TIMEOUTS_MS = { ...delays, debtRetry: 1 };
      try {
        const { internalRoom, players } = await brokeTable('deuda-cobro-rechazo');
        const collect = vi.mocked(SupabaseService.collectPiqueBandaDebts);
        collect.mockClear();
        collect.mockResolvedValue({ status: 'uncertain', error: 'timeout' } as never);
        const p1Before = players[1].chips;
        await creditRecharge(internalRoom, players[2].supabaseUserId, 1_000_000);
        await vi.waitFor(() => expect(collect.mock.calls.length).toBeGreaterThanOrEqual(3));
        await new Promise(r => setTimeout(r, 30));
        expect(players[2].chips).toBe(1_000_000);
        expect(players[1].chips).toBe(p1Before);
        // Con deuda sin resolver no se reincorpora a la partida.
        expect(players[2].lobbyStatus).not.toBe('');
        expect(players[2].isWaiting).toBe(true);
      } finally {
        MesaRoom.WAITING_ROOM_TIMEOUTS_MS = delays;
        vi.mocked(SupabaseService.collectPiqueBandaDebts).mockReset();
        vi.mocked(SupabaseService.collectPiqueBandaDebts).mockResolvedValue({ status: 'confirmed', idempotent: false, collected: [], remainingCents: 0 } as never);
      }
    });
  });

  it('ignora mensajes de quien no está sin saldo o no es votante', async () => {
    const { room, players, clients } = await brokeTable('broke-mensajes-invalidos');
    clients[0].send('broke-choice', { choice: 'leave' });
    clients[0].send('spectator-vote', { approve: false });
    clients[0].send('recharge-wait-vote', { choice: 'wait', minutes: 7 });
    await new Promise(r => setTimeout(r, 30));
    expect(room.state.players.size).toBe(4);
    expect(players[2].lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitVoting).toBe(false);
  });
});

describe('Cambios de estado durante el cobro, la recarga y la votación',()=>{
  let room:MesaRoom;
  let players:Player[];
  let clients:Client[];
  const lookup=vi.mocked(SupabaseService.hasPendingDepositRequest);
  const collect=vi.mocked(SupabaseService.collectPiqueBandaDebts);
  const empty={status:'confirmed',idempotent:false,collected:[],remainingCents:0} as const;
  const advance=vi.fn();
  const removed=vi.fn();
  const timers=new Map<object,()=>unknown>();
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.mocked(SupabaseService.getExternalWalletMovements).mockReset().mockResolvedValue([]);
    lookup.mockReset().mockResolvedValue(true);
    collect.mockReset().mockResolvedValue({...empty,collected:[]});
    room=new MesaRoom();
    room.setState(new GameState());
    room.state.phase='LOBBY';
    room.state.minPique=MIN_PIQUE;
    vi.spyOn(room,'checkStartCountdown').mockImplementation(advance);
    vi.spyOn(room,'removePlayer').mockImplementation(removed);
    vi.spyOn(room,'broadcast').mockImplementation(()=>{});
    timers.clear();
    vi.spyOn(room.clock,'setTimeout').mockImplementation(fn=>{
      const timer={clear:()=>timers.delete(timer)};
      timers.set(timer,()=>{timers.delete(timer);return fn();});
      return timer as unknown as ReturnType<typeof room.clock.setTimeout>;
    });
    players=['a','b','c','d'].map(id=>Object.assign(new Player(),{
      id,supabaseUserId:'usuario-'+id,connected:true,chips:id==='a'?0:MIN_PIQUE,
    }));
    clients=players.map(player=>{
      room.state.players.set(player.id,player);
      const client={sessionId:player.id,send:vi.fn()} as unknown as Client;
      room.clientMap.set(player.id,client);
      return client;
    });
    waiting.markBrokePlayers(room);
  });
  afterEach(()=>{
    waiting.clearWaitingRoomTimers(room);
    vi.restoreAllMocks();
    room.clock.clear();
  });

  async function expire(timer?:object) {
    if(!timer || !timers.has(timer)) throw Error('El plazo ya no existe');
    await timers.get(timer)!();
  }
  const recharge=(i=0)=>waiting.handleBrokeChoice(room,clients[i],{choice:'recharge_submitted'});
  const spectate=()=>waiting.handleBrokeChoice(room,clients[0],{choice:'spectate'});

  it('ignora el aviso de recarga de una sesión que ya salió de la mesa', async () => {
    room.state.players.delete('b');
    waiting.onWaitingRoomPlayerRemoved(room, 'b');

    await recharge(1);

    expect(lookup).not.toHaveBeenCalled();
    expect(SupabaseService.getExternalWalletMovements).not.toHaveBeenCalled();
    expect(room.waitingRoom.pollTimer).toBeUndefined();
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(clients[1].send).not.toHaveBeenCalled();
  });

  it('recupera la aprobación que se adelantó al aviso del jugador aunque se pierda Redis', async () => {
    setWalletCursor(room, 'usuario-a', 10);
    lookup.mockResolvedValueOnce(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await recharge();
    expect(players[0].chips).toBe(MIN_PIQUE);
    expect(players[0].isWaiting).toBe(false);
    expect(room.waitingRoom.brokeTimers.has('a')).toBe(false);
    expect(room.state.rechargeWaitVoting).toBe(false);
    expect(clients[0].send).not.toHaveBeenCalledWith('recharge-not-found', expect.anything());
  });

  it.each(['LOBBY', 'PIQUE'])('sin Redis, revisa solo la recarga del jugador activo en %s sin apartarlo ni abrir una votación', async phase => {
    room.state.phase = phase;
    setWalletCursor(room, 'usuario-b', 10);
    await recharge(1);
    const timer = room.waitingRoom.pollTimer;
    expect(timer).toBeDefined();
    await recharge(1);
    expect(room.waitingRoom.pollTimer).toBe(timer);
    await expire(timer);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('usuario-b');
    expect(room.state.rechargeWaitVoting).toBe(false);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(players[1].isWaiting).toBe(false);
    expect(players[1].lobbyStatus).toBe('');
    lookup.mockResolvedValueOnce(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await expire(room.waitingRoom.pollTimer);
    expect(players[1].chips).toBe(2 * MIN_PIQUE);
    expect(room.state.phase).toBe(phase);
    expect(room.waitingRoom.pollTimer).toBeUndefined();
    expect(collect).not.toHaveBeenCalled();
  });

  it('al terminar la espera pública sigue revisando la recarga privada hasta que el jugador sale', async () => {
    await recharge();
    await recharge(1);
    setWalletCursor(room, 'usuario-a', 10);
    lookup.mockResolvedValueOnce(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await expire(room.waitingRoom.pollTimer);
    expect(players[0].chips).toBe(MIN_PIQUE);
    expect(room.state.rechargeWaitVoting).toBe(false);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    lookup.mockClear();
    await expire(room.waitingRoom.pollTimer);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('usuario-b');
    room.state.players.delete('b');
    waiting.onWaitingRoomPlayerRemoved(room, 'b');
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it.each(['mesa', 'espera'])('mantiene la consulta si llega una transferencia antes de la recarga en %s', async origen => {
    const i = origen === 'mesa' ? 1 : 0;
    const player = players[i];
    const movements = vi.mocked(SupabaseService.getExternalWalletMovements);
    setWalletCursor(room, player.supabaseUserId, 10);
    await recharge(i);
    if (origen === 'mesa') {
      player.chips = 0;
      waiting.markBrokePlayers(room);
    }
    movements.mockResolvedValueOnce([
      { sequence: 11, type: 'transfer', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await syncPlayerWallet(room, player.supabaseUserId);
    await vi.waitFor(() => expect(player.lobbyStatus).toBe(''));
    expect(player.chips).toBe(MIN_PIQUE);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(room.waitingRoom.pollTimer).toBeDefined();

    lookup.mockResolvedValueOnce(false);
    movements.mockResolvedValueOnce([
      { sequence: 12, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await expire(room.waitingRoom.pollTimer);
    expect(player.chips).toBe(2 * MIN_PIQUE);
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it.each([0, 1])('refleja la primera recarga aunque otra siga pendiente en el asiento %i', async i => {
    const player = players[i];
    const initial = player.chips;
    setWalletCursor(room, player.supabaseUserId, 10);
    await recharge(i);
    const movements = vi.mocked(SupabaseService.getExternalWalletMovements);
    const first = { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE } as const;
    movements.mockResolvedValueOnce([first]);
    await expire(room.waitingRoom.pollTimer);
    expect(player.chips).toBe(initial + MIN_PIQUE);
    expect(room.waitingRoom.pollTimer).toBeDefined();

    lookup.mockResolvedValueOnce(false);
    movements.mockResolvedValueOnce([first, { ...first, sequence: 12 }]);
    await expire(room.waitingRoom.pollTimer);
    expect(movements.mock.calls).toEqual([[player.supabaseUserId, 10], [player.supabaseUserId, 11]]);
    expect(player.chips).toBe(initial + 2 * MIN_PIQUE);
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it('una segunda recarga durante la consulta de la primera conserva el seguimiento', async () => {
    setWalletCursor(room, 'usuario-b', 10);
    await recharge(1);
    lookup.mockImplementationOnce(async () => {
      await recharge(1);
      return false;
    });
    await expire(room.waitingRoom.pollTimer);
    lookup.mockResolvedValueOnce(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      { sequence: 11, type: 'deposit', direction: 'credit', amount_cents: MIN_PIQUE },
    ]);
    await expire(room.waitingRoom.pollTimer);
    expect(players[1].chips).toBe(2 * MIN_PIQUE);
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it.each(['sin respuesta','petición activa','acreditada','rechazada'])('actualiza el sondeo al encontrar una recarga %s',async stage=>{
    setWalletCursor(room,'usuario-a',10);
    await recharge();
    const poll=room.waitingRoom.pollTimer;
    lookup.mockResolvedValueOnce(stage==='sin respuesta'?null:stage==='petición activa');
    if(stage==='acreditada') players[0].chips=MIN_PIQUE;
    await expire(poll);
    const pending=stage==='sin respuesta'||stage==='petición activa';
    expect(room.state.rechargeWaitTargetIds).toBe(pending?'a':'');
    expect(players[0].lobbyStatus).toBe(pending?'recharge_pending':stage==='acreditada'?'':'broke_choosing');
    if(pending){
      expect(room.waitingRoom.pollTimer).toBeDefined();
      expect(room.waitingRoom.pollTimer).not.toBe(poll);
      expect(clients[0].send).not.toHaveBeenCalled();
    } else {
      expect(room.waitingRoom.pollTimer).toBeUndefined();
      expect(clients[0].send).toHaveBeenCalledExactlyOnceWith(stage==='acreditada'?'recharge-credited':'recharge-rejected',
        stage==='acreditada'?{chips:MIN_PIQUE}:{});
    }
  });

  it.each(['excepción','sin respuesta','sin cursor'])('si el ledger falla (%s) no rechaza la recarga y consulta de nuevo',async reason=>{
    await recharge();
    const movements=vi.mocked(SupabaseService.getExternalWalletMovements);
    movements.mockClear();
    if(reason!=='sin cursor') setWalletCursor(room,'usuario-a',11);
    if(reason==='excepción') movements.mockRejectedValueOnce(new Error('sin respuesta'));
    if(reason==='sin respuesta') movements.mockResolvedValueOnce(null);
    lookup.mockResolvedValue(false);
    await expire(room.waitingRoom.pollTimer);
    expect(players[0].lobbyStatus).toBe('recharge_pending');
    expect(room.state.rechargeWaitTargetIds).toBe('a');
    expect(room.waitingRoom.brokeTimers.has('a')).toBe(false);
    expect(clients[0].send).not.toHaveBeenCalled();
    if(reason==='sin cursor') setWalletCursor(room,'usuario-a',11);
    movements.mockResolvedValueOnce([{sequence:12,type:'deposit',direction:'credit',amount_cents:MIN_PIQUE}]);
    await expire(room.waitingRoom.pollTimer);
    expect(movements.mock.calls).toEqual(reason==='sin cursor'?[['usuario-a',11]]:[['usuario-a',11],['usuario-a',11]]);
    expect(players[0].chips).toBe(MIN_PIQUE);
    expect(players[0].isWaiting).toBe(false);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(vi.mocked(clients[0].send).mock.calls).toEqual([
      ['wallet-updated',{deltaCents:MIN_PIQUE,chips:MIN_PIQUE}],
      ['recharge-credited',{chips:MIN_PIQUE}],
    ]);
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it.each(['Redis','sondeo'])('si una recarga acreditada queda por debajo del mínimo vuelve a las opciones sin anunciar rechazo (%s)',async source=>{
    await recharge();
    setWalletCursor(room,'usuario-a',11);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      {sequence:12,type:'deposit',direction:'credit',amount_cents:MIN_PIQUE-1},
    ]);
    if(source==='Redis') await syncPlayerWallet(room,'usuario-a');
    lookup.mockResolvedValue(false);
    await expire(room.waitingRoom.pollTimer);
    expect(players[0].chips).toBe(MIN_PIQUE-1);
    expect(players[0].lobbyStatus).toBe('broke_choosing');
    expect(room.waitingRoom.brokeTimers.has('a')).toBe(true);
    expect(clients[0].send).toHaveBeenCalledExactlyOnceWith('wallet-updated',{chips:MIN_PIQUE-1,deltaCents:MIN_PIQUE-1});
  });

  it('si falla el aviso de rechazo conserva el sondeo de la segunda recarga',async()=>{
    players[1].chips=0;
    waiting.markBrokePlayers(room);
    await recharge();
    await recharge(1);
    setWalletCursor(room,'usuario-a',11);
    lookup.mockResolvedValueOnce(false);
    vi.mocked(clients[0].send).mockImplementationOnce(()=>{throw new Error('socket cerrado');});
    await expire(room.waitingRoom.pollTimer);
    expect(players[0].lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitTargetIds).toBe('b');
    expect(room.waitingRoom.pollTimer).toBeDefined();
    expect(lookup).toHaveBeenLastCalledWith('usuario-b');
  });

  it('el plazo sin saldo retira el asiento aunque el socket no reciba el aviso',async()=>{
    vi.mocked(clients[0].send).mockImplementationOnce(()=>{throw new Error('socket cerrado');});
    await expire(room.waitingRoom.brokeTimers.get('a'));
    expect(removed).toHaveBeenCalledExactlyOnceWith('a');
    expect(room.waitingRoom.brokeTimers.size).toBe(0);
  });

  it('el sondeo no inicia otro cobro si la recarga ya espera el acuse de banda',async()=>{
    await recharge();
    setWalletCursor(room,'usuario-a',11);
    const receipt=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(receipt.promise);
    lookup.mockResolvedValue(false);
    vi.mocked(SupabaseService.getExternalWalletMovements).mockResolvedValueOnce([
      {sequence:12,type:'deposit',direction:'credit',amount_cents:MIN_PIQUE},
    ]);
    await expire(room.waitingRoom.pollTimer);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(players[0].lobbyStatus).toBe('recharge_pending');
    expect(room.state.rechargeWaitTargetIds).toBe('a');
    expect(room.waitingRoom.debtInFlight.has('a')).toBe(true);
    receipt.resolve({...empty,collected:[]});
    await room.waitingRoom.debtInFlight.get('a');
    expect(players[0].isWaiting).toBe(false);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(room.waitingRoom.pollTimer).toBeUndefined();
  });

  it('un acuse tardío que consume la recarga conserva el plazo para elegir de nuevo',async()=>{
    const receipt=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(receipt.promise);
    const old=room.waitingRoom.brokeTimers.get('a');
    players[0].chips=MIN_PIQUE;
    const pending=waiting.onPlayerChipsChanged(room,'a');
    await expire(old);
    expect(removed).not.toHaveBeenCalled();
    expect(room.waitingRoom.brokeTimers.get('a')).not.toBe(old);
    receipt.resolve({...empty,collected:[{creditorUserId:'usuario-b',amountCents:1}]});
    await pending;
    expect(players[0].chips).toBe(MIN_PIQUE-1);
    expect(players[0].lobbyStatus).toBe('broke_choosing');
    await expire(room.waitingRoom.brokeTimers.get('a'));
    expect(removed).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('al cobrar una banda revisa al acreedor que vuelve a tener saldo antes de expulsarlo',async()=>{
    const deadline=room.waitingRoom.brokeTimers.get('a')!;
    const expireOld=timers.get(deadline)!;
    players[0].chips=MIN_PIQUE-100;
    players[1].chips=MIN_PIQUE+200;
    collect.mockResolvedValueOnce({...empty,collected:[{creditorUserId:'usuario-a',amountCents:200}]});
    await waiting.collectBandaDebts(room,'b','pago-b');
    await expireOld();
    expect(removed).not.toHaveBeenCalled();
    expect(collect.mock.calls.map(([id])=>id)).toEqual(['usuario-b','usuario-a']);
    expect(players[0].chips).toBe(MIN_PIQUE+100);
    expect(players[0].lobbyStatus).toBe('');
    expect(players[0].isWaiting).toBe(false);
    expect(players[1].chips).toBe(MIN_PIQUE);
  });

  it('dos recargas comparten el sondeo y mantienen el otro objetivo al cambiar de sesión',async()=>{
    players[1].chips=0;
    waiting.markBrokePlayers(room);
    await recharge();
    const timer=room.waitingRoom.pollTimer;
    const vote=room.waitingRoom.waitVoteTimer;
    await recharge(1);
    expect(room.waitingRoom.pollTimer).toBe(timer);
    expect(room.waitingRoom.waitVoteTimer).toBe(vote);
    const replacement=Object.assign(new Player(),{id:'otra',supabaseUserId:'usuario-a',lobbyStatus:'recharge_pending',isWaiting:true});
    room.state.players.delete('a');
    room.state.players.set('otra',replacement);
    waiting.transferWaitingSeat(room,players[0],replacement);
    expect(room.state.rechargeWaitTargetIds).toBe('otra,b');
    room.state.players.delete('b');
    await expire(timer);
    expect(room.state.rechargeWaitTargetIds).toBe('otra');
    expect(room.state.rechargeWaitVoting).toBe(true);
    expect(room.waitingRoom.pollTimer).toBeDefined();
  });

  it('no duplica una espera si la segunda recarga llega mientras vence la primera',async()=>{
    players[1].chips=0;
    waiting.markBrokePlayers(room);
    await recharge();
    lookup.mockImplementationOnce(async()=>{
      room.state.players.delete('b');
      waiting.onWaitingRoomPlayerRemoved(room,'b');
      return true;
    });
    await recharge(1);
    expect(room.state.rechargeWaitTargetIds).toBe('a');
    expect(room.state.rechargeWaitVoting).toBe(true);
    expect(clients[1].send).not.toHaveBeenCalled();
  });

  it('omite un objetivo que ya salió mientras consultaba otra recarga',async()=>{
    players[1].chips=0;
    waiting.markBrokePlayers(room);
    await recharge();
    await recharge(1);
    lookup.mockClear().mockImplementationOnce(async()=>{
      room.state.players.delete('b');
      waiting.onWaitingRoomPlayerRemoved(room,'b');
      return true;
    });
    await waiting.checkPendingRecharges(room);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('usuario-a');
    expect(room.state.rechargeWaitTargetIds).toBe('a');
  });

  it('sin identidad no comunica que la solicitud se haya rechazado',async()=>{
    players[0].supabaseUserId='';
    await recharge();
    expect(lookup).not.toHaveBeenCalled();
    expect(clients[0].send).toHaveBeenCalledExactlyOnceWith('recharge-not-found',{verifiable:false});
    expect(room.state.rechargeWaitVoting).toBe(false);
    expect(await waiting.collectBandaDebts(room,'a')).toBe(false);
    expect(collect).not.toHaveBeenCalled();
  });

  it('vota al volver al lobby y conserva el plazo con una recarga adicional',async()=>{
    room.state.phase='PIQUE';
    players[1].chips=0;
    waiting.markBrokePlayers(room);
    await recharge();
    expect(room.state.rechargeWaitVoting).toBe(false);
    room.state.phase='LOBBY';
    waiting.markBrokePlayers(room);
    expect(room.state.rechargeWaitVoting).toBe(true);
    const vote=room.waitingRoom.waitVoteTimer;
    waiting.markBrokePlayers(room);
    expect(room.waitingRoom.waitVoteTimer).toBe(vote);
    waiting.handleRechargeWaitVote(room,clients[2],{choice:'wait',minutes:5});
    await expire(vote);
    expect(room.state.rechargeWaitMinutes).toBe(5);
    const timer=room.waitingRoom.waitTimer;
    await recharge(1);
    waiting.markBrokePlayers(room);
    expect(room.waitingRoom.waitTimer).toBe(timer);
    expect(room.state.rechargeWaitVoting).toBe(false);
    room.state.phase='PIQUE';
    advance.mockClear();
    await expire(timer);
    expect(advance).toHaveBeenCalledOnce();
    expect(room.state.rechargeWaitUntil).toBe(0);
    expect(room.state.rechargeWaitVoting).toBe(false);
  });

  it.each([null,{}, {choice:'wait',minutes:7},{choice:'no_wait'},{choice:'wait',minutes:10}])(
    'una papeleta inválida o de quien espera no altera la votación (%j)',async message=>{
      await recharge();
      const validChoice=message?.choice==='no_wait'||message?.minutes===10;
      waiting.handleRechargeWaitVote(room,clients[validChoice?0:1],message);
      expect(room.waitingRoom.waitBallots).toEqual([]);
      expect(room.state.rechargeWaitVotesWait).toBe(0);
      expect(room.state.rechargeWaitVotesNoWait).toBe(0);
      await expire(room.waitingRoom.waitVoteTimer);
      expect(room.state.rechargeWaitVoting).toBe(false);
      expect(room.state.rechargeWaitUntil).toBe(0);
    },
  );

  it.each(['aprobado','rechazado'])('tras el voto %s el titular puede pedir salir una sola vez',async state=>{
    await spectate();
    for(const client of clients.slice(1)) waiting.handleSpectatorVote(room,client,{approve:state==='aprobado'});
    expect(players[0].lobbyStatus).toBe(state==='aprobado'?'spectator':'broke_rejected');
    await waiting.handleBrokeChoice(room,clients[0],{choice:'leave'});
    expect(removed).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('reanuda el inicio tras acreditar una recarga aunque el socket se haya cerrado',async ()=>{
    players[0].lobbyStatus='broke_choosing';
    players[0].isWaiting=true;
    players[0].chips=MIN_PIQUE;
    vi.mocked(clients[0].send).mockImplementationOnce(()=>{throw new Error('socket cerrado');});
    await waiting.onPlayerChipsChanged(room,'a');
    expect(collect).toHaveBeenCalledTimes(1);
    expect(players[0].lobbyStatus).toBe('');
    expect(players[0].isWaiting).toBe(false);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(clients[0].send).toHaveBeenCalledExactlyOnceWith('recharge-credited',{chips:MIN_PIQUE});
  });

  it.each(['sin titular','retirada','saldo acreditado','en plena mano'])('finaliza la votación de espectador ante %s',async state=>{
    await spectate();
    expect(room.state.spectatorVoteTargetId).toBe('a');
    const timer=room.waitingRoom.spectatorTimer;
    if(state==='sin titular'||state==='retirada'){
      room.state.players.delete('a');
      if(state==='retirada') waiting.onWaitingRoomPlayerRemoved(room,'a');
      else await expire(timer);
    } else {
      if(state==='en plena mano') room.state.phase='GUERRA';
      players[0].chips=MIN_PIQUE;
      await waiting.onPlayerChipsChanged(room,'a');
      expect(players[0].isWaiting).toBe(state==='en plena mano');
      expect(players[0].lobbyStatus).toBe('');
      expect(clients[0].send).toHaveBeenCalledExactlyOnceWith('recharge-credited',{chips:MIN_PIQUE});
    }
    expect(room.state.spectatorVoteTargetId).toBe('');
    expect(room.waitingRoom.spectatorTimer).toBeUndefined();
    expect(room.waitingRoom.spectatorApproved.size).toBe(0);
  });

  it('el vencimiento tras el rechazo retira al objetivo una sola vez',async()=>{
    await spectate();
    waiting.handleSpectatorVote(room,clients[1],{approve:false});
    await expire(room.waitingRoom.brokeTimers.get('a'));
    expect(removed).toHaveBeenCalledExactlyOnceWith('a');
    expect(room.waitingRoom.brokeTimers.size).toBe(0);
  });

  it.each(['retirado','acreditado'])('no revive una recarga que dejó de estar en espera durante la consulta (%s)',async state=>{
    setWalletCursor(room,'usuario-a',10);
    await recharge();
    lookup.mockImplementationOnce(async()=>{
      if(state==='retirado'){
        room.state.players.delete('a');
        waiting.onWaitingRoomPlayerRemoved(room,'a');
      } else {
        players[0].chips=MIN_PIQUE;
        await waiting.onPlayerChipsChanged(room,'a');
      }
      return false;
    });
    await waiting.checkPendingRecharges(room);
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(room.waitingRoom.pollTimer).toBeUndefined();
    expect(clients[0].send).not.toHaveBeenCalledWith('recharge-rejected',{});
    expect(removed).not.toHaveBeenCalled();
  });

  it('no reinicia el lobby por cambios ajenos o durante una mano',async()=>{
    room.state.phase='PIQUE';
    await waiting.onPlayerChipsChanged(room,'desconocido');
    await waiting.onPlayerChipsChanged(room,'b');
    expect(collect).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
    room.state.phase='LOBBY';
    await waiting.onPlayerChipsChanged(room,'b');
    expect(advance).toHaveBeenCalledOnce();
  });

  it('un cobro parcial confirmado no habilita al deudor ni se duplica al reintentar',async()=>{
    players[0].chips=MIN_PIQUE+500;
    const receipt={...empty,remainingCents:300,collected:[{creditorUserId:'usuario-b',amountCents:500}]};
    collect.mockResolvedValueOnce(receipt).mockResolvedValueOnce({...receipt,idempotent:true});
    for(let i=0;i<2;i++){
      expect(await waiting.collectBandaDebts(room,'a','deuda-parcial')).toBe(false);
      expect(players.map(p=>p.chips)).toEqual([MIN_PIQUE,MIN_PIQUE+500,MIN_PIQUE,MIN_PIQUE]);
      expect(room.waitingRoom.debtBlocked.has('a')).toBe(true);
      expect(room.waitingRoom.debtOperations.size).toBe(0);
      expect(players[0].isWaiting).toBe(true);
    }
    expect(room.broadcast).toHaveBeenCalledExactlyOnceWith('banda-pendiente-cobrada',{payerId:'a',amountCents:500});
  });

  it('no alcanza a la nueva operación si el deudor sale antes del acuse',async()=>{
    const previous=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(previous.promise);
    const work=waiting.collectBandaDebts(room,'a','pendiente');
    room.state.players.delete('a');
    const current=Promise.resolve(false);
    room.waitingRoom.debtInFlight.set('a',current);
    previous.resolve({...empty,collected:[{creditorUserId:'usuario-c',amountCents:300}]});
    await work;
    expect(room.waitingRoom.debtInFlight.get('a')).toBe(current);
    expect(players[2].chips).toBe(MIN_PIQUE+300);
    expect(room.state.players.has('a')).toBe(false);
  });


  it.each(['salida','relevo','saldo recuperado'])('un plazo vencido no expulsa al sustituto después de %s',async state=>{
    const timer=room.waitingRoom.brokeTimers.get('a');
    if(state==='salida') room.state.players.delete('a');
    if(state==='relevo'){
      const next=Object.assign(new Player(),{id:'a',supabaseUserId:'otro',lobbyStatus:'broke_choosing'});
      room.state.players.set('a',next);
    }
    if(state==='saldo recuperado') players[0].lobbyStatus='';
    await expire(timer);
    expect(removed).not.toHaveBeenCalled();
    expect(clients[0].send).not.toHaveBeenCalled();
  });

  it('una petición de recarga no se acredita a otro titular que reutiliza el asiento',async()=>{
    const response=Promise.withResolvers<boolean>();
    lookup.mockReturnValueOnce(response.promise);
    const work=recharge();
    const replacement=Object.assign(new Player(),{id:'a',supabaseUserId:'otro',lobbyStatus:'broke_choosing'});
    room.state.players.set('a',replacement);
    response.resolve(true);
    await work;
    expect(replacement.lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitTargetIds).toBe('');
    expect(room.state.rechargeWaitVoting).toBe(false);
  });

  it('el cobro tardío de una deuda no descuenta las fichas de quien ocupa ahora el asiento',async()=>{
    players[0].chips=MIN_PIQUE+500;
    const ack=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(ack.promise);
    const work=waiting.onPlayerChipsChanged(room,'a');
    const replacement=Object.assign(new Player(),{
      id:'a',supabaseUserId:'otro',chips:MIN_PIQUE*2,lobbyStatus:'broke_choosing',isWaiting:true,
    });
    room.state.players.set('a',replacement);
    ack.resolve({...empty,collected:[{creditorUserId:'usuario-b',amountCents:500}]});
    await work;
    expect(replacement.chips).toBe(MIN_PIQUE*2);
    expect(replacement.isWaiting).toBe(true);
    expect(players[1].chips).toBe(MIN_PIQUE+500);
    expect(clients[0].send).not.toHaveBeenCalled();
  });

  it('un aviso fallido no deja parcialmente aplicado un cobro ya confirmado con dos acreedores',async()=>{
    players[0].chips=MIN_PIQUE+500;
    collect.mockResolvedValueOnce({...empty,collected:[
      {creditorUserId:'usuario-b',amountCents:200},
      {creditorUserId:'usuario-c',amountCents:300},
    ]});
    vi.mocked(room.broadcast).mockImplementationOnce(()=>{throw Error('transporte cerrado');});
    await waiting.onPlayerChipsChanged(room,'a');
    expect(players.map(p=>p.chips)).toEqual([MIN_PIQUE,MIN_PIQUE+200,MIN_PIQUE+300,MIN_PIQUE]);
    expect(collect).toHaveBeenCalledOnce();
    expect(room.waitingRoom.debtOperations.size).toBe(0);
    expect(room.waitingRoom.debtInFlight.size).toBe(0);
    expect(players[0].isWaiting).toBe(false);
  });


  it('un vencimiento ya encolado no borra ni ejecuta el nuevo plazo del mismo jugador',async()=>{
    const stale=timers.get(room.waitingRoom.brokeTimers.get('a')!)!;
    await spectate();
    waiting.handleSpectatorVote(room,clients[1],{approve:false});
    const fresh=room.waitingRoom.brokeTimers.get('a');
    await stale();
    expect(room.waitingRoom.brokeTimers.get('a')).toBe(fresh);
    expect(removed).not.toHaveBeenCalled();
    await expire(fresh);
    expect(removed).toHaveBeenCalledExactlyOnceWith('a');
  });

  it.each(['confirmado','rechazado'])('un recibo %s no resuelve la operación de un nuevo titular',async status=>{
    const ack=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(ack.promise);
    const first=waiting.collectBandaDebts(room,'a','antigua');
    room.state.players.delete('a');
    waiting.onWaitingRoomPlayerRemoved(room,'a');
    const replacement=Object.assign(new Player(),{id:'a',supabaseUserId:'otro',chips:MIN_PIQUE*2});
    room.state.players.set('a',replacement);
    const next=Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.collectPiqueBandaDebts>>>();
    collect.mockReturnValueOnce(next.promise);
    expect(room.waitingRoom.debtInFlight.size).toBe(1);
    expect(room.waitingRoom.debtInFlight.has('a')).toBe(false);
    const second=waiting.collectBandaDebts(room,'a','nueva');
    expect(room.waitingRoom.debtInFlight.size).toBe(2);
    ack.resolve(status==='confirmado'?{...empty,collected:[{creditorUserId:'usuario-b',amountCents:50}]}:{status:'rejected',errorCode:'rejected',error:'denegada'});
    await first;
    expect(room.waitingRoom.debtInFlight.size).toBe(1);
    expect(collect).toHaveBeenLastCalledWith('otro','nueva');
    expect(room.waitingRoom.debtInFlight.get('a')).toBe(second);
    expect(room.waitingRoom.debtBlocked.has('a')).toBe(false);
    expect(room.waitingRoom.debtOperations.get('a')).toBe('nueva');
    expect(room.broadcast).not.toHaveBeenCalled();
    expect(players[1].chips).toBe(MIN_PIQUE+(status==='confirmado'?50:0));
    next.resolve({...empty,collected:[]});
    expect(await second).toBe(true);
    expect(room.waitingRoom.debtOperations.size).toBe(0);
    expect(room.waitingRoom.debtInFlight.size).toBe(0);
  });

  it('una excepción de la RPC deja el cobro bloqueado y conserva su referencia hasta el acuse',async()=>{
    collect.mockRejectedValueOnce(Error('sin acuse'));
    players[0].chips=MIN_PIQUE+500;
    await waiting.onPlayerChipsChanged(room,'a');
    const reference=collect.mock.calls[0][1];
    expect(room.waitingRoom.debtOperations.get('a')).toBe(reference);
    expect(room.waitingRoom.debtBlocked.has('a')).toBe(true);
    expect(room.waitingRoom.debtInFlight.size).toBe(0);
    expect(players[0].isWaiting).toBe(true);
    expect(players[0].chips).toBe(MIN_PIQUE+500);
    expect(clients[0].send).not.toHaveBeenCalled();
    collect.mockResolvedValueOnce({...empty,idempotent:true,collected:[{creditorUserId:'usuario-b',amountCents:500}]});
    await waiting.onPlayerChipsChanged(room,'a');
    expect(collect.mock.calls).toEqual([['usuario-a',reference],['usuario-a',reference]]);
    expect(players[0].chips).toBe(MIN_PIQUE);
    expect(players[1].chips).toBe(MIN_PIQUE+500);
    expect(players[0].isWaiting).toBe(false);
    expect(room.waitingRoom.debtBlocked.size).toBe(0);
  });

  it('si el titular sale al anunciar el cobro, el recibo no desbloquea una sesión nueva',async()=>{
    players[0].chips=MIN_PIQUE+100;
    collect.mockResolvedValueOnce({...empty,collected:[{creditorUserId:'usuario-b',amountCents:100}]});
    vi.mocked(room.broadcast).mockImplementationOnce(()=>{
      room.state.players.delete('a');
      waiting.onWaitingRoomPlayerRemoved(room,'a');
      room.waitingRoom.debtBlocked.add('a');
      room.waitingRoom.debtOperations.set('a','otra');
    });
    expect(await waiting.collectBandaDebts(room,'a','original')).toBe(false);
    expect(room.waitingRoom.debtBlocked.has('a')).toBe(true);
    expect(room.waitingRoom.debtOperations.get('a')).toBe('otra');
    expect(players[1].chips).toBe(MIN_PIQUE+100);
  });
});
