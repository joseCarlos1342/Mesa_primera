import { handleBrokeChoice } from '../core/WaitingRoom';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
    canJoinBeta: vi.fn().mockResolvedValue(true),
    isBetaCampaignActive: vi.fn().mockResolvedValue(true),
    renewTableSeats: vi.fn().mockResolvedValue(true),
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
    colyseus = await boot({ initializeGameServer: (gs) => { gs.define('mesa_primera', MesaRoom); } }, await getAvailableTestPort());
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

  it('Beta 1 rechaza la espera por un depósito antiguo sin consultar solicitudes reales', async () => {
    const { room, clients, players } = await brokeTable('beta-sin-deposito');
    const pending = vi.mocked(SupabaseService.hasPendingDepositRequest).mockClear();
    const rejected = vi.fn();
    clients[2].onMessage('recharge-not-found', rejected);
    clients[2].send('broke-choice', { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(rejected).toHaveBeenCalled());
    expect(pending).not.toHaveBeenCalled();
    expect(players[2].lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitVoting).toBe(false);
  });

  // La red de Beta 1 no admite depósitos. Probar aparte la máquina de estados histórica.
  it('recarga enviada: queda como espectador sin votación y los activos votan esperar', async () => {
    const { room, internalRoom, ids, players, clients } = await brokeTable('broke-recarga-esperar');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
    await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
      await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
    const { internalRoom, players, clients } = await brokeTable('broke-recarga-falsa');
    for (const answer of [false, null]) {
      vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValueOnce(answer as never);
      await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
      await new Promise(r => setTimeout(r, 30));
      expect(players[2].lobbyStatus).toBe('broke_choosing');
    }
  });

  it('acreditada la recarga, vuelve a jugar sin votación y se cierra la espera', async () => {
    const { room, internalRoom, ids, players, clients } = await brokeTable('broke-recarga-aprobada');
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
    await vi.waitFor(() => expect(players[2].lobbyStatus).toBe('recharge_pending'));
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(false);
    await internalRoom.checkPendingRecharges();
    expect(players[2].lobbyStatus).toBe('broke_choosing');
    expect(room.state.rechargeWaitTargetIds).toBe('');

    internalRoom.waitingRoom.spectatorApproved.add(ids[2]);
    vi.mocked(SupabaseService.hasPendingDepositRequest).mockResolvedValue(true);
    await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
      await handleBrokeChoice(internalRoom, internalRoom.clientMap.get(clients[2].sessionId), { choice: 'recharge_submitted' });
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
