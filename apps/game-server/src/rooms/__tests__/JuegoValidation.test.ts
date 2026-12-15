import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { ColyseusTestServer, boot } from '@colyseus/testing';
import { MesaRoom } from '../MesaRoom';
import { SupabaseService } from '../../services/SupabaseService';
import { handleDismissShowdown, handleJuegoValidationResponse } from '../commands/ShowdownCommand';
import { createDeck } from '../core/DeckManager';
import { createMesaTestContext, getAvailableTestPort } from './mesa-room-test-helpers';

// Mock Redis subscriber
vi.mock('../../services/redis', () => {
  const { EventEmitter } = require('events');
  return {
    redis: { on: vi.fn(), publish: vi.fn().mockResolvedValue(undefined), disconnect: vi.fn() },
    createRedisSubscriber: vi.fn(() => {
      const sub = new EventEmitter();
      (sub as any).subscribe = vi.fn().mockResolvedValue(undefined);
      (sub as any).unsubscribe = vi.fn().mockResolvedValue(undefined);
      (sub as any).disconnect = vi.fn();
      return sub;
    }),
  };
});

// Mock AlertService
vi.mock('../../services/AlertService', () => ({
  AlertService: {
    emit: vi.fn(),
    emitAsync: vi.fn().mockResolvedValue(undefined),
    refundFailed: vi.fn().mockResolvedValue(undefined),
    settlementFailed: vi.fn(),
    recoveryManualReview: vi.fn().mockResolvedValue(undefined),
    identity: vi.fn(),
  },
}));

// Mock Supabase service
vi.mock('../../services/SupabaseService', () => ({
  SupabaseService: {
    updatePlayerStats: vi.fn().mockResolvedValue(undefined),
    getSiteSettings: vi.fn().mockResolvedValue({
      min_bet: 10, max_bet: 100, rake_percentage: 5,
      turn_timeout_seconds: 30, starting_chips: 1000
    }),
    awardPot: vi.fn().mockResolvedValue({ success: true }),
    recordBet: vi.fn().mockResolvedValue({ success: true }),
    refundPlayer: vi.fn().mockResolvedValue({ success: true }),
    transferPiqueBanda: vi.fn().mockResolvedValue({ success: true }),
    transferFromTable: vi.fn().mockResolvedValue({ success: true, recipientName: 'Test' }),
    lookupUserByPhone: vi.fn().mockResolvedValue({ success: true, userId: 'u-found', name: 'Found User' }),
    saveReplay: vi.fn().mockResolvedValue(undefined),
    createGameSession: vi.fn().mockResolvedValue(undefined),
    validateSupervisionToken: vi.fn().mockResolvedValue({ valid: true, adminId: 'admin-1' }),
    canJoinBeta: vi.fn().mockResolvedValue(true),
    isBetaCampaignActive: vi.fn().mockResolvedValue(true),
    renewTableSeats: vi.fn().mockResolvedValue(true),
    checkTableAccess: vi.fn().mockResolvedValue({ blocked: false }),
  }
}));

describe('JUEGO_VALIDACION Phase', () => {
  let colyseus: ColyseusTestServer;

  beforeAll(async () => {
    const testPort = process.env.COLYSEUS_TEST_PORT
      ? Number(process.env.COLYSEUS_TEST_PORT)
      : await getAvailableTestPort();
    colyseus = await boot({
      initializeGameServer: (gameServer) => {
        gameServer.define('mesa_primera', MesaRoom);
      }
    }, testPort);
  }, 30_000);

  afterAll(async () => {
    await colyseus.cleanup();
  }, 30_000);

  it('should enter JUEGO_VALIDACION when all pass and a player has juego', async () => {
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-test',
      playerCount: 3,
      chips: 100_000_000,
    });

    // Set dealer/manually
    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    // Mark all as connected and not folded
    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    // P1 (Mano): NINGUNA
    // P2: SEGUNDA (juego)
    // P3: NINGUNA
    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C'); // NINGUNA
    internalRoom.setPlayerCards(ids[1], '1-E,3-E,5-E,7-E'); // SEGUNDA
    internalRoom.setPlayerCards(ids[2], '1-B,2-B,4-B,6-B'); // SEGUNDA

    internalRoom.state.phase = 'APUESTA_4_CARTAS';
    internalRoom.state.currentMaxBet = 0;
    internalRoom.state.piquePot = 1_000_000;
    internalRoom.state.minPique = 500_000;

    // Call resolveAndStartDescarte
    internalRoom.resolveAndStartDescarte();

    // Should enter JUEGO_VALIDACION
    expect(internalRoom.state.phase).toBe('JUEGO_VALIDACION');
    expect(internalRoom.juegoValidationPlayersWithJuego).toContain(ids[1]);
    expect(internalRoom.juegoValidationPlayersWithJuego).toContain(ids[2]);
    expect(internalRoom.juegoValidationPlayersWithJuego).not.toContain(ids[0]);
  });

  it('should go directly to DESCARTE when all pass and no one has juego', async () => {
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-test-2',
      playerCount: 3,
      chips: 100_000_000,
    });

    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    // All NINGUNA
    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C');
    internalRoom.setPlayerCards(ids[1], '1-E,2-E,3-C,5-B');
    internalRoom.setPlayerCards(ids[2], '1-B,2-B,4-O,6-C');

    internalRoom.state.phase = 'APUESTA_4_CARTAS';
    internalRoom.state.currentMaxBet = 0;
    internalRoom.state.piquePot = 1_000_000;

    internalRoom.resolveAndStartDescarte();

    // Should go to DESCARTE
    expect(internalRoom.state.phase).toBe('DESCARTE');
  });

  it('reveals claimant with callers before reopening the main bet', async () => {
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-test-3',
      playerCount: 3,
      chips: 100_000_000,
    });

    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    // P1 (Mano): NINGUNA, P2: CHIVO (juego), P3: NINGUNA
    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C'); // NINGUNA
    internalRoom.setPlayerCards(ids[1], '1-E,6-E,7-E,3-O'); // CHIVO (As,6,7 Espadas)
    internalRoom.setPlayerCards(ids[2], '1-B,2-B,4-O,6-C'); // NINGUNA

    internalRoom.state.phase = 'APUESTA_4_CARTAS';
    internalRoom.state.currentMaxBet = 0;
    internalRoom.state.piquePot = 1_000_000;
    internalRoom.state.minPique = 500_000;

    // Trigger JUEGO_VALIDACION
    internalRoom.resolveAndStartDescarte();
    expect(internalRoom.state.phase).toBe('JUEGO_VALIDACION');

    // Simulate: P1 calls 2M, P2 claims juego, P3 passes
    internalRoom.juegoValidationResponses.set(ids[0], { action: 'call', amount: 2_000_000 });
    internalRoom.juegoValidationResponses.set(ids[1], { action: 'claim-juego' });
    internalRoom.juegoValidationResponses.set(ids[2], { action: 'pass' });
    internalRoom.juegoValidationPendingIds.clear();

    // Resolve
    const activePlayers = Array.from(internalRoom.state.players.values())
      .filter((p: any) => !p.isFolded && p.connected);
    const playersWithJuego = internalRoom.juegoValidationPlayersWithJuego
      .map((id: string) => internalRoom.state.players.get(id))
      .filter(Boolean);

    internalRoom.resolveJuegoValidation(activePlayers, playersWithJuego);
    await new Promise(resolve => setTimeout(resolve, 0));

    // Antes de reabrir la apuesta principal, debe mostrarse la mano del claimant
    const p2 = internalRoom.state.players.get(ids[1]);
    expect(internalRoom.state.phase).toBe('SHOWDOWN');
    expect(internalRoom.state.piquePot).toBe(1_000_000);
    expect(p2.revealedCards).toBe('1-E,6-E,7-E,3-O');
    expect(p2.passedWithJuego).toBe(true);
    expect(p2.isFolded).toBe(true);

    await internalRoom.finalizeApuesta4PiqueShowdown();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(internalRoom.state.piquePot).toBe(0); // Pique awarded after reveal closes
    expect(p2.revealedCards).toBe('');
    expect(p2.cards).toBe('');

    // P1 should have bet 2M
    const p1 = internalRoom.state.players.get(ids[0]);
    expect(p1.roundBet).toBe(2_000_000);

    // Phase should be APUESTA_4_CARTAS (reopened after reveal)
    expect(internalRoom.state.phase).toBe('APUESTA_4_CARTAS');
  });

  it('un solo jugador que iguala con juego mantiene su apuesta sin revelar ni cobrar pique', async () => {
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-test-4',
      playerCount: 3,
      chips: 100_000_000,
    });

    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    // P1: NINGUNA, P2: SEGUNDA (juego), P3: NINGUNA
    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C');
    internalRoom.setPlayerCards(ids[1], '1-E,3-E,5-E,7-E'); // SEGUNDA
    internalRoom.setPlayerCards(ids[2], '1-B,2-B,4-O,6-C');

    internalRoom.state.phase = 'APUESTA_4_CARTAS';
    internalRoom.state.currentMaxBet = 0;
    internalRoom.state.piquePot = 1_000_000;
    internalRoom.state.minPique = 500_000;

    // Trigger JUEGO_VALIDACION
    vi.clearAllMocks();
    internalRoom.resolveAndStartDescarte();
    expect(internalRoom.state.phase).toBe('JUEGO_VALIDACION');

    // Simulate: P1 passes, P2 calls 2M (has juego), P3 passes
    internalRoom.juegoValidationResponses.set(ids[0], { action: 'pass' });
    internalRoom.juegoValidationResponses.set(ids[1], { action: 'call', amount: 2_000_000 });
    internalRoom.juegoValidationResponses.set(ids[2], { action: 'pass' });
    internalRoom.juegoValidationPendingIds.clear();

    // Resolve
    const activePlayers = Array.from(internalRoom.state.players.values())
      .filter((p: any) => !p.isFolded && p.connected);
    const playersWithJuego = internalRoom.juegoValidationPlayersWithJuego
      .map((id: string) => internalRoom.state.players.get(id))
      .filter(Boolean);

    internalRoom.resolveJuegoValidation(activePlayers, playersWithJuego);
    await vi.waitFor(() => expect(internalRoom.state.phase).toBe('APUESTA_4_CARTAS'));
    expect(internalRoom.state.piquePot).toBe(1_000_000);
    expect(internalRoom.state.pot).toBe(2_000_000);
    expect(internalRoom.state.currentMaxBet).toBe(2_000_000);
    expect(players[1].chips).toBe(98_000_000);
    expect(players[1].revealedCards).toBe('');
    expect(SupabaseService.refundPlayer).not.toHaveBeenCalled();
    expect(SupabaseService.awardPot).not.toHaveBeenCalled();
  });

  it('QA Lote 4: reabre sin volver a descontar la apuesta de un caller sin juego', async () => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-single-caller', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.state.activeManoId = ids[1];
    room.currentGameId = 'qa-l4-single-caller';
    room.state.minPique = 500_000;
    room.state.piquePot = 1_000_000;
    players[0].chips = 2_000_000;
    room.startJuegoValidation(players, [players[1]]);
    room.juegoValidationResponses.set(ids[0], { action: 'call', amount: 500_000 });
    room.juegoValidationResponses.set(ids[1], { action: 'pass' });
    room.juegoValidationResponses.set(ids[2], { action: 'pass' });
    room.juegoValidationPendingIds.clear();
    room.resolveJuegoValidation(players, [players[1]]);
    await vi.waitFor(() => expect(room.state.turnPlayerId).toBe(ids[1]));
    expect(room.state.phase).toBe('APUESTA_4_CARTAS');
    expect(room.state.piquePot).toBe(1_000_000);
    expect(room.state.pot).toBe(500_000);
    expect(players[0].chips).toBe(1_500_000);
    expect(players[0].totalMainBet).toBe(500_000);
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(1);
  });

  it.each([{ order: [1, 2, 0] }, { order: [2, 1, 0] }])('QA Lote 4: igualar no reclama pique (orden $order)', async ({ order }) => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-no-implicit-claim', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-no-implicit-claim';
    room.state.activeManoId = ids[0];
    room.state.piquePot = 1_000_000;
    room.state.minPique = 500_000;
    room.setPlayerCards(ids[1], '1-E,3-E,5-E,7-E');
    room.startJuegoValidation(players, [players[1]]);
    for (const i of order) {
      handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!,
        i === 0 ? { action: 'pass' } : { action: 'call', amount: i === 1 ? 2_000_000 : 500_000 });
    }
    await vi.waitFor(() => expect(room.state.phase).toBe('APUESTA_4_CARTAS'));
    expect(room.state.piquePot).toBe(1_000_000);
    expect(room.state.pot).toBe(2_500_000);
    expect(room.state.currentMaxBet).toBe(2_000_000);
    expect(room.state.turnPlayerId).toBe(ids[0]);
    expect(players.map(p => p.chips)).toEqual([10_000_000, 8_000_000, 9_500_000]);
    expect(players.every(p => !p.revealedCards && !p.passedWithJuego)).toBe(true);
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(2);
    expect(SupabaseService.refundPlayer).not.toHaveBeenCalled();
    expect(SupabaseService.awardPot).not.toHaveBeenCalled();
  });

  it.each([{ order: [1, 2, 0, 3] }, { order: [3, 0, 2, 1] }])(
    'QA Lote 4: gana el mejor canto explícito, no el primer mensaje (orden $order)', async ({ order }) => {
      vi.clearAllMocks();
      const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
        tableId: 'qa-l4-explicit-claim-order', playerCount: 4,
      });
      const room = internalRoom as MesaRoom;
      room.currentGameId = 'qa-l4-explicit-claim';
      room.state.activeManoId = ids[0];
      room.state.piquePot = 500_000;
      const hands = ['1-O,2-O,3-O,4-O', '2-C,3-E,4-B,5-O', '1-E,6-E,7-E,3-C', '2-B,3-B,5-B,6-C'];
      room.deck = createDeck().filter(card => !hands.flatMap(hand => hand.split(',')).includes(card));
      players.forEach((p, i) => room.setPlayerCards(p.id, hands[i]));
      room.startJuegoValidation(players, players.slice(0, 3));
      for (const i of order) {
        handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!,
          { action: i === 0 ? 'call' : i === 3 ? 'pass' : 'claim-juego' });
      }
      expect(room.state.phase).toBe('SHOWDOWN');
      expect(players[0].revealedCards).toBe('');
      expect(room.pendingPiqueWinnerIds).toEqual([ids[2]]);
      await room.finalizeApuesta4PiqueShowdown();
      expect(room.state.piquePot).toBe(0);
      expect(room.state.pot).toBe(room.state.minPique);
      expect(room.state.phase).toBe('APUESTA_4_CARTAS');
      expect(SupabaseService.recordBet).toHaveBeenCalledExactlyOnceWith(players[0].supabaseUserId, room.state.minPique,
        room.currentGameId, undefined, expect.objectContaining({ phase: 'JUEGO_VALIDACION' }));
      expect(SupabaseService.awardPot).toHaveBeenCalledExactlyOnceWith(players[2].supabaseUserId, 475_000, 25_000,
        room.currentGameId, undefined, expect.objectContaining({ requireReceipt: true }));
      expect(players.map(p => p.cards)).toEqual([hands[0], '', '', hands[3]]);
      expect([...room.deck, ...players.flatMap(p => p.cards.split(',').filter(Boolean))].sort()).toEqual(createDeck().sort());
    },
  );

  it('QA Lote 4: el rechazo confirmado de un caller no cancela el débito de otro', async () => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-caller-rejected', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-caller-rejected';
    room.state.activeManoId = ids[0];
    room.state.piquePot = 1_000_000;
    room.startJuegoValidation(players, [players[1]]);
    vi.mocked(SupabaseService.recordBet).mockResolvedValueOnce({ success: false, isBalanceError: true, error: 'saldo insuficiente' });
    for (const i of [1, 0, 2]) {
      handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!, { action: i < 2 ? 'call' : 'pass' });
    }
    await vi.waitFor(() => expect(room.state.phase).toBe('APUESTA_4_CARTAS'));
    expect(room.state.pot).toBe(room.state.minPique);
    expect(room.state.piquePot).toBe(1_000_000);
    expect(players.map(p => p.totalMainBet)).toEqual([0, room.state.minPique, 0]);
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(2);
    expect(SupabaseService.awardPot).not.toHaveBeenCalled();
  });

  it('QA Lote 4: canto más dos igualadas de resto no dejan la apuesta reabierta sin turno', async () => {
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-mixed-exact', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-mixed-exact';
    room.state.activeManoId = ids[0];
    room.state.minPique = 500_000;
    room.state.piquePot = 1_000_000;
    ['2-O,3-O,4-C,5-O', '1-E,6-E,7-E,3-C', '1-B,2-B,4-B,6-B']
      .forEach((hand, i) => room.setPlayerCards(ids[i], hand));
    players[0].chips = players[2].chips = room.state.minPique;
    room.startJuegoValidation(players, [players[1]]);
    for (const i of [0, 1, 2]) {
      handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!, { action: i === 1 ? 'claim-juego' : 'call' });
    }
    await room.finalizeApuesta4PiqueShowdown();
    expect(room.state.phase).toBe('DESCARTE');
    expect(room.state.pot).toBe(1_000_000);
    expect(players[0].isAllIn && players[2].isAllIn).toBe(true);
  });

  it('QA Lote 4: un exceso devuelto no vuelve a abrir la validación del mismo reparto', async () => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-no-second-validation', playerCount: 2,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-no-second-validation';
    room.state.activeManoId = ids[0];
    room.state.minPique = 500_000;
    room.state.piquePot = 1_000_000;
    players[1].chips = 0;
    players[1].isAllIn = true;
    room.setPlayerCards(ids[0], '1-E,6-E,7-E,3-C');
    room.setPlayerCards(ids[1], '2-O,3-O,4-C,5-O');
    room.startJuegoValidation(players, [players[0]]);
    handleJuegoValidationResponse(room, room.clientMap.get(ids[0])!, { action: 'call' });
    handleJuegoValidationResponse(room, room.clientMap.get(ids[1])!, { action: 'pass' });
    await vi.waitFor(() => expect(room.state.phase).toBe('DESCARTE'));
    expect(room.state.pot).toBe(1_000_000);
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(1);
    expect(SupabaseService.refundPlayer).toHaveBeenCalledTimes(1);
  });

  it('QA Lote 4: un débito de validación incierto no integra el pique ni reabre', async () => {
    vi.clearAllMocks();
    const { internalRoom, players } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-uncertain-caller', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-uncertain-caller';
    room.state.phase = 'APUESTA_4_CARTAS';
    room.state.activeManoId = players[0].id;
    room.state.piquePot = 1_000_000;
    const before = players[0].chips;
    vi.mocked(SupabaseService.recordBet).mockResolvedValueOnce({ success: false, uncertain: true, error: 'timeout' });
    room.startJuegoValidation(players, [players[1]]);
    players.forEach((p, i) => handleJuegoValidationResponse(room, room.clientMap.get(p.id)!,
      i === 0 ? { action: 'call' } : { action: 'pass' }));
    await vi.waitFor(() => expect(room.financialReviewLocked).toBe(true));
    expect(room.state.phase).toBe('JUEGO_VALIDACION');
    expect(players[0].chips).toBe(before);
    expect(room.state.pot).toBe(0);
    expect(room.state.piquePot).toBe(1_000_000);
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(1);
    expect(SupabaseService.awardPot).not.toHaveBeenCalled();
  });

  it.each([2, 3, 4, 5, 6, 7])('QA Lote 4: con %i, igualar con juego reabre sin quitar cartas ni el pique', async count => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-validation-count', playerCount: count,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-validation-count';
    room.state.activeManoId = ids[0];
    room.state.minPique = 500_000;
    room.state.piquePot = 1_000_000;
    const chivo = ['1-E', '6-E', '7-E', '3-C'];
    room.deck = createDeck().filter(card => !chivo.includes(card));
    room.setPlayerCards(ids[count - 1], chivo.join(','));
    for (const id of ids.slice(0, -1)) room.setPlayerCards(id, room.deck.splice(0, 4).join(','));
    const hands = players.map(p => p.cards);
    room.startJuegoValidation(players, players.slice(-1));
    for (let i = count - 1; i >= 0; i--) {
      handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!, { action: i === count - 1 ? 'call' : 'pass' });
    }
    await vi.waitFor(() => expect(room.state.phase).toBe('APUESTA_4_CARTAS'));
    expect(room.state.pot).toBe(500_000);
    expect(room.state.piquePot).toBe(1_000_000);
    expect(players.map(p => p.cards)).toEqual(hands);
    expect(SupabaseService.awardPot).not.toHaveBeenCalled();
    expect(SupabaseService.recordBet).toHaveBeenCalledTimes(1);
    expect([...room.deck, ...players.flatMap(p => p.cards.split(','))].sort()).toEqual(createDeck().sort());
  });

  it('QA Lote 4: dismiss duplicado no paga el primer débito mientras espera al segundo caller', async () => {
    vi.clearAllMocks();
    const { internalRoom, players } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-intermediate-two-callers', playerCount: 4,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-intermediate-two-callers';
    room.state.activeManoId = players[0].id;
    room.state.piquePot = 500_000;
    room.setPlayerCards(players[1].id, '1-E,6-E,7-E,3-C');
    room.startJuegoValidation(players, [players[1]]);
    const responses = [{ action: 'call' }, { action: 'claim-juego' }, { action: 'call' }, { action: 'pass' }];
    players.forEach((p, i) => handleJuegoValidationResponse(room, room.clientMap.get(p.id)!, responses[i]));
    expect(room.state.phase).toBe('SHOWDOWN');
    const bet = vi.mocked(SupabaseService.recordBet);
    const held = Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.recordBet>>>();
    bet.mockResolvedValueOnce({ success: true, balance_after: null }).mockReturnValueOnce(held.promise);
    const closure = room.finalizeApuesta4PiqueShowdown();
    await vi.waitFor(() => expect(bet).toHaveBeenCalledTimes(2));
    const award = vi.mocked(SupabaseService.awardPot);
    handleDismissShowdown(room, room.clientMap.get(players[2].id)!);
    const awardsBeforeAck = award.mock.calls.length;
    held.resolve({ success: true, balance_after: null });
    await closure;
    expect(awardsBeforeAck).toBe(1);
    expect(award).toHaveBeenCalledTimes(1);
    expect(room.state.pot).toBe(2 * room.state.minPique);
    expect(room.state.phase).toBe('APUESTA_4_CARTAS');
  });

  it('QA Lote 4: un caller con sesión remapeada durante el premio conserva su apuesta', async () => {
    vi.clearAllMocks();
    const { internalRoom, players, ids } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-remapped-caller', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    room.currentGameId = 'qa-l4-remapped-caller';
    room.state.activeManoId = ids[0];
    room.state.piquePot = 500_000;
    room.setPlayerCards(ids[1], '1-E,6-E,7-E,3-C');
    room.startJuegoValidation(players, [players[1]]);
    for (const i of [0, 1, 2]) {
      handleJuegoValidationResponse(room, room.clientMap.get(ids[i])!, { action: i === 0 ? 'call' : i === 1 ? 'claim-juego' : 'pass' });
    }
    const held = Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.awardPot>>>();
    vi.mocked(SupabaseService.awardPot).mockReturnValueOnce(held.promise);
    const closing = room.finalizeApuesta4PiqueShowdown();
    const caller = players[0];
    const replacement = 'reconnected-caller';
    // El gestor de conexión remapea la lista y la identidad pública del asiento.
    caller.id = replacement;
    room.state.players.delete(ids[0]);
    room.state.players.set(replacement, caller);
    room.seatOrder[0] = replacement;
    room.state.activeManoId = replacement;
    room.pendingPiqueReopenCallers = [{ playerId: replacement, amount: room.state.minPique }];
    held.resolve({ success: true });
    try {
      await closing;
      expect(room.state.pot).toBe(room.state.minPique);
      expect(room.state.phase).toBe('APUESTA_4_CARTAS');
      expect(SupabaseService.recordBet).toHaveBeenCalledExactlyOnceWith(caller.supabaseUserId, room.state.minPique,
        room.currentGameId, undefined, expect.objectContaining({ phase: 'JUEGO_VALIDACION' }));
    } finally {
      room.state.players.delete(replacement);
      caller.id = ids[0];
      room.state.players.set(ids[0], caller);
      room.seatOrder[0] = ids[0];
    }
  });

  it.each(['confirmado', 'rechazado'] as const)('QA Lote 4: cierra la muestra sin dismiss y espera el premio %s', async status => {
    vi.clearAllMocks();
    const { internalRoom, players } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-intermediate-timeout', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    const hands = ['2-O,3-O,4-C,5-O', '1-E,6-E,7-E,3-C', '1-B,2-B,4-B,6-B'];
    room.currentGameId = 'qa-l4-intermediate';
    room.state.phase = 'APUESTA_4_CARTAS';
    room.state.piquePot = 500_001;
    room.deck = createDeck().filter(card => !hands.flatMap(hand => hand.split(',')).includes(card));
    players.forEach((player, i) => room.setPlayerCards(player.id, hands[i]));
    const claimant = players[1];
    claimant.passedWithJuego = true;
    claimant.isFolded = true;
    const confirm = Promise.withResolvers<Awaited<ReturnType<typeof SupabaseService.awardPot>>>();
    const award = vi.mocked(SupabaseService.awardPot);
    award.mockReturnValueOnce(confirm.promise);
    const timer = vi.spyOn(room.clock, 'setTimeout');
    const before = claimant.chips;
    room.resolvePiqueAfterApuesta4();
    const expire = timer.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
    try {
      expect(expire).toBeTypeOf('function');
      expire?.();
      handleDismissShowdown(room, room.clientMap.get(claimant.id)!);
      expect(award).toHaveBeenCalledTimes(1);
      expect(claimant.chips).toBe(before);
      expect(room.state.piquePot).toBe(500_001);
    } finally {
      confirm.resolve(status === 'confirmado' ? { success: true } : { success: false, error: 'rechazo' });
      timer.mockRestore();
    }
    await vi.waitFor(() => {
      expect(room.financialReviewLocked).toBe(status === 'rechazado');
      expect(room.state.phase).toBe(status === 'confirmado' ? 'DESCARTE' : 'SHOWDOWN');
    });
    expect(award).toHaveBeenCalledExactlyOnceWith(claimant.supabaseUserId, 474_901, 25_100,
      room.currentGameId, undefined, expect.objectContaining({ operationId: expect.stringMatching(/^pique-apuesta4-/) }));
    expect(claimant.chips - before).toBe(status === 'confirmado' ? 474_901 : 0);
    expect(claimant.cards).toBe(status === 'confirmado' ? '' : hands[1]);
    expect(players[0].cards).toBe(hands[0]);
    expect(players[2].cards).toBe(hands[2]);
    expect([...room.deck, ...players.flatMap(player => player.cards.split(',').filter(Boolean))].sort()).toEqual(createDeck().sort());
  });

  it('QA Lote 4: la ventana privada vence en 30 s y no acepta otro movimiento tras cerrar', async () => {
    const { internalRoom, players } = await createMesaTestContext(colyseus, {
      tableId: 'qa-l4-validation-timeout', playerCount: 3,
    });
    const room = internalRoom as MesaRoom;
    ['2-O,3-O,4-C,5-O', '1-E,6-E,7-E,3-C', '1-B,2-B,4-B,6-B']
      .forEach((hand, i) => room.setPlayerCards(players[i].id, hand));
    room.state.activeManoId = players[0].id;
    room.state.piquePot = 1_000_000;
    const observers = players.map(p => vi.spyOn(room.clientMap.get(p.id)!, 'send'));
    const broadcast = vi.spyOn(room, 'broadcast');
    const timer = vi.spyOn(room.clock, 'setTimeout');
    room.startJuegoValidation(players, [players[1]]);
    expect(broadcast).toHaveBeenCalledWith('juego-validation-open', { minPique: room.state.minPique, timeLimit: 30 });
    expect(broadcast).not.toHaveBeenCalledWith('juego-validation-start', expect.anything());
    observers.forEach((observer, i) => {
      expect(observer).toHaveBeenCalledWith('juego-validation-start', {
        hasJuego: i === 1, handType: i === 1 ? 'CHIVO' : 'NINGUNA', minPique: room.state.minPique, timeLimit: 30,
      });
    });
    const client = room.clientMap.get(players[0].id)!;
    handleJuegoValidationResponse(room, client, { action: 'claim-juego' });
    expect(room.juegoValidationPendingIds.has(players[0].id)).toBe(true);
    const expire = timer.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
    expect(expire).toBeTypeOf('function');
    handleJuegoValidationResponse(room, client, { action: 'pass' });
    expire?.();
    handleJuegoValidationResponse(room, client, { action: 'call', amount: room.state.minPique });
    expect(room.state.phase).toBe('DESCARTE');
    expect(room.state.pot).toBe(1_000_000);
    expect(room.state.piquePot).toBe(0);
    timer.mockRestore();
    broadcast.mockRestore();
    observers.forEach(observer => observer.mockRestore());
  });

  it('reveals claimant hand before collecting cards when everyone else passed', async () => {
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-reveal-before-collect',
      playerCount: 3,
      chips: 100_000_000,
    });

    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C');
    internalRoom.setPlayerCards(ids[1], '1-E,2-E,3-C,5-B');
    internalRoom.setPlayerCards(ids[2], '1-B,6-B,7-B,3-C'); // CHIVO

    internalRoom.state.phase = 'APUESTA_4_CARTAS';
    internalRoom.state.currentMaxBet = 0;
    internalRoom.state.piquePot = 1_000_000;

    internalRoom.resolveAndStartDescarte();
    expect(internalRoom.state.phase).toBe('JUEGO_VALIDACION');

    internalRoom.juegoValidationResponses.set(ids[0], { action: 'pass' });
    internalRoom.juegoValidationResponses.set(ids[1], { action: 'pass' });
    internalRoom.juegoValidationResponses.set(ids[2], { action: 'claim-juego' });
    internalRoom.juegoValidationPendingIds.clear();

    const activePlayers = Array.from(internalRoom.state.players.values())
      .filter((p: any) => !p.isFolded && p.connected);
    const playersWithJuego = internalRoom.juegoValidationPlayersWithJuego
      .map((id: string) => internalRoom.state.players.get(id))
      .filter(Boolean);

    internalRoom.resolveJuegoValidation(activePlayers, playersWithJuego);

    const claimant = internalRoom.state.players.get(ids[2]);
    expect(internalRoom.state.phase).toBe('SHOWDOWN');
    expect(internalRoom.state.piquePot).toBe(1_000_000);
    expect(claimant.revealedCards).toBe('1-B,6-B,7-B,3-C');
    expect(claimant.cards).toBe('1-B,6-B,7-B,3-C');

    await internalRoom.finalizeApuesta4PiqueShowdown();

    expect(internalRoom.state.piquePot).toBe(0);
    expect(claimant.revealedCards).toBe('');
    expect(claimant.cards).toBe('');
    expect(internalRoom.state.phase).toBe('DESCARTE');
  });

  it.each([0, 500_000])('QA Lote 4: cierra una sola vez con el último activo y un principal de %i', async pot => {
    vi.clearAllMocks();
    const { internalRoom, ids, players } = await createMesaTestContext(colyseus, {
      tableId: 'juego-validation-lone-refund',
      playerCount: 3,
      chips: 100_000_000,
    });

    internalRoom.seatOrder = [...ids];
    internalRoom.state.dealerId = ids[0];
    internalRoom.state.activeManoId = ids[0];

    for (const p of players) {
      p.connected = true;
      p.isFolded = false;
      p.isReady = true;
      p.hasActed = true;
      p.roundBet = 0;
    }

    players[1].isFolded = true; // Solo P1 queda para la apuesta principal
    players[0].roundBet = pot;
    players[0].totalMainBet = pot;
    players[0].chips -= pot;
    players[0].supabaseUserId = 'supa-p1';

    internalRoom.setPlayerCards(ids[0], '1-O,2-O,3-O,5-C');
    internalRoom.setPlayerCards(ids[1], '1-E,2-E,3-C,5-B');
    internalRoom.setPlayerCards(ids[2], '1-B,6-B,7-B,3-C'); // CHIVO

    internalRoom.state.phase = 'JUEGO_VALIDACION';
    internalRoom.state.piquePot = 1_000_000;
    internalRoom.state.pot = pot;

    internalRoom.juegoValidationPlayersWithJuego = [ids[2]];
    internalRoom.juegoValidationResponses.set(ids[0], { action: 'pass' });
    internalRoom.juegoValidationResponses.set(ids[2], { action: 'claim-juego' });

    const activePlayers = Array.from(internalRoom.state.players.values())
      .filter((p: any) => !p.isFolded && p.connected);

    internalRoom.resolveJuegoValidation(activePlayers, [internalRoom.state.players.get(ids[2])]);

    const p1 = internalRoom.state.players.get(ids[0]);
    expect(internalRoom.state.phase).toBe('SHOWDOWN');

    const timer = vi.spyOn(internalRoom.clock, 'setTimeout');
    const cleanup = vi.spyOn(internalRoom, 'cleanupRound');
    await internalRoom.finalizeApuesta4PiqueShowdown();
    handleDismissShowdown(internalRoom, internalRoom.clientMap.get(ids[0]));

    expect(internalRoom.state.pot).toBe(0);
    expect(p1.chips).toBe(100_000_000);
    expect(SupabaseService.awardPot).toHaveBeenCalledTimes(pot ? 2 : 1);
    const close = timer.mock.calls.filter(([, delay]) => delay === 3000);
    expect(close).toHaveLength(1);
    close[0][0]();
    close[0][0]();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(internalRoom.state.phase).toBe('LOBBY');
    timer.mockRestore();
    cleanup.mockRestore();
  });
})
