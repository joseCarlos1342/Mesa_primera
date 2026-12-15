import type { Client } from 'colyseus';
import { describe, expect, it, vi } from 'vitest';
import { GameState, Player } from '../../../schemas/GameState';
import { AlertService } from '../../../services/AlertService';
import { SupabaseService } from '../../../services/SupabaseService';
import { MesaRoom } from '../../MesaRoom';
import { evaluateHand, resolveHandWinners } from '../../combinations';
import { createDeck } from '../../core/DeckManager';
import { isRecoverySnapshotV1 } from '../../core/RecoverySnapshot';
import { handleAbandon, handleToggleReady } from '../../commands/RoomLifecycleCommand';
import { handleProposePique, handleVotePique } from '../../commands/PiqueVotingCommand';
import { handleTransfer } from '../../commands/TransferCommand';
import { handleConnectionLeave } from '../../core/ConnectionManager';

vi.mock('../../../services/redis', () => ({ redis: {} }));
vi.mock('../../../services/AlertService', () => ({
  AlertService: { recoveryManualReview: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    isBetaCampaignActive: vi.fn().mockResolvedValue(true),
    renewTableSeats: vi.fn().mockResolvedValue(true),
    createGameSession: vi.fn().mockResolvedValue(true),
    saveRecoveryCheckpoint: vi.fn().mockResolvedValue({ success: true }),
    releaseTableSeats: vi.fn().mockResolvedValue(undefined),
    transferFromTable: vi.fn(),
    recordBet: vi.fn(),
    awardPot: vi.fn(),
    refundPlayer: vi.fn(),
  },
}));

function lobby(count: number) {
  vi.clearAllMocks();
  const room = new MesaRoom();
  room.setState(new GameState());
  Object.defineProperty(room, 'metadata', { value: { tableName: 'QA' } });
  vi.spyOn(room, 'updateLobbyMetadata').mockImplementation(() => {});
  const players = Array.from({ length: count }, (_, index) => {
    const id = `p${index + 1}`;
    const player = Object.assign(new Player(), { id, supabaseUserId: id, chips: 1_000_000 });
    room.state.players.set(id, player);
    room.seatOrder.push(id);
    return player;
  });
  room.state.dealerId = players[0].id;
  const clients = players.map(({ id }) => ({ sessionId: id, send: vi.fn() } as unknown as Client));
  vi.spyOn(room, 'broadcast').mockImplementation(() => {});
  const tick = vi.spyOn(room.clock, 'setInterval');
  const start = vi.spyOn(room, 'startNewGame');
  const readyAll = () => clients.forEach(client => handleToggleReady(room, client, { isReady: true }));
  return { room, players, clients, tick, start, readyAll };
}

function expectNoMoneyMoved(room: MesaRoom, players: Player[], chips: number[]) {
  expect(players.map(player => player.chips)).toEqual(chips);
  expect([room.state.pot, room.state.piquePot, room.piqueContributions.size]).toEqual([0, 0, 0]);
  expect(SupabaseService.recordBet).not.toHaveBeenCalled();
  expect(SupabaseService.awardPot).not.toHaveBeenCalled();
  expect(SupabaseService.refundPlayer).not.toHaveBeenCalled();
}

function expectInventarioCompleto(room: MesaRoom) {
  const cards = room.getPlayers().flatMap(p => p.cards ? p.cards.split(',') : []);
  expect([...room.deck, ...cards].sort()).toEqual(createDeck().sort());
}

describe('QA Lote 1: entrada al chico', () => {
  it.each([2, 3, 4, 5, 6, 7])('aplica mínimo, unanimidad y un solo arranque con %i asientos', async count => {
    const { room, players, clients, tick, start, readyAll } = lobby(count);
    if (count === 2) {
      readyAll();
      expect(room.state.countdown).toBe(-1);
      expect(start).not.toHaveBeenCalled();
      room.state.isFirstGame = false;
      room.cleanupRound(); // El cierre de un chico no conserva "listo".
    }
    players[count - 1].chips = room.state.minPique - 1;
    readyAll();
    expect(players[count - 1].isReady).toBe(false);
    expect(room.state.countdown).toBe(-1);
    players[count - 1].chips += 1;
    readyAll();
    readyAll();
    expect(room.state.countdown).toBe(5);
    expect(tick).toHaveBeenCalledTimes(1);
    handleToggleReady(room, clients[count - 1], { isReady: false });
    expect(room.state.countdown).toBe(-1);
    readyAll();
    tick.mock.calls[0][0](); // El timer cancelado no toca el nuevo.
    expect(room.state.countdown).toBe(5);
    for (let i = 0; i < 4; i++) tick.mock.calls[1][0]();
    expect(room.state.countdown).toBe(1);
    expect(start).not.toHaveBeenCalled();
    await tick.mock.calls[1][0]();
    await tick.mock.calls[1][0]();
    expect(start).toHaveBeenCalledTimes(1);
    expect(room.state.phase).toBe(count === 2 ? 'BARAJANDO' : 'STARTING');
    expect(players.every(p => p.cards === '')).toBe(true);
    if (count === 2) expectInventarioCompleto(room);
    expectNoMoneyMoved(room, players, players.map((_, i) => i === count - 1 ? 500_000 : 1_000_000));
    room.clock.clear();
  });

  it('bloquea la cuenta atrás durante la espera de recarga', () => {
    const { room, players, tick, start, readyAll } = lobby(3);
    room.state.rechargeWaitVoting = true;
    readyAll();
    expect(room.state.countdown).toBe(-1);
    expect(tick).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(room.deck).toEqual([]);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
  });

  it('impide iniciar una mano nueva si el servidor ya no controla todos los asientos', async () => {
    const { room, players, tick, start, readyAll } = lobby(3);
    readyAll();
    vi.mocked(SupabaseService.renewTableSeats).mockResolvedValueOnce(false);
    for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
    expect(start).not.toHaveBeenCalled();
    expect(room.state.countdown).toBe(-1);
    expect(players.every(player => !player.isReady)).toBe(true);
  });

  it.each([
    { primera: true, resultado: 'rechazo' },
    { primera: false, resultado: 'rechazo' },
    { primera: true, resultado: 'error' },
    { primera: false, resultado: 'error' },
    { primera: true, resultado: 'confirmada' },
    { primera: false, resultado: 'confirmada' },
  ])('espera el alta de la mano antes de repartir (primera=$primera, $resultado)', async ({ primera, resultado }) => {
    const { room, players, tick, readyAll } = lobby(3);
    room.state.isFirstGame = primera;
    const creation = Promise.withResolvers<boolean>();
    vi.mocked(SupabaseService.createGameSession).mockReturnValueOnce(creation.promise);
    const timeout = vi.spyOn(room.clock, 'setTimeout');
    readyAll();
    for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
    if (primera) timeout.mock.calls[0][0](); // La campaña estaba abierta al comenzar la intro.
    expect(SupabaseService.createGameSession).toHaveBeenCalledTimes(1);
    const shuffle = timeout.mock.calls.find(([, ms]) => ms === 12_000)![0];
    const deal = shuffle();
    expect(room.state.phase).toBe('BARAJANDO');
    expect(tick).toHaveBeenCalledTimes(1); // Aún no hay intervalo de reparto.
    if (resultado === 'error') creation.reject(new Error('Sin respuesta'));
    else creation.resolve(resultado === 'confirmada');
    await deal;
    await shuffle(); // Un temporizador antiguo no puede reanudar la mano.
    if (resultado === 'confirmada') {
      expect(room.state.phase).toBe(primera ? 'SORTEO_MANO' : 'PIQUE_DEAL');
      expect(tick).toHaveBeenCalledTimes(2);
      expect(AlertService.recoveryManualReview).not.toHaveBeenCalled();
    } else {
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.isFirstGame).toBe(primera);
      expect(players.every(p => !p.isReady)).toBe(true);
      expect(tick).toHaveBeenCalledTimes(1);
      expect(room.broadcast).toHaveBeenCalledWith('error', { message: expect.stringContaining('Beta 1') });
      expect(AlertService.recoveryManualReview).toHaveBeenCalledExactlyOnceWith(room.currentGameId, room.roomId);
    }
    expect(players.every(p => !p.cards && !p.cardCount)).toBe(true);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    room.clock.clear();
  });

  it('sale del barajado si la base no contesta y descarta un éxito tardío', async () => {
    vi.useFakeTimers();
    const { room, players, tick, readyAll } = lobby(3);
    try {
      const opening = Promise.withResolvers<boolean>();
      vi.mocked(SupabaseService.createGameSession).mockReturnValueOnce(opening.promise);
      room.state.isFirstGame = false;
      readyAll();
      for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
      expect(room.state.phase).toBe('BARAJANDO');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(room.state.phase).toBe('LOBBY');
      opening.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(room.state.phase).toBe('LOBBY');
      expect(AlertService.recoveryManualReview).toHaveBeenCalledTimes(1);
      expect(SupabaseService.saveRecoveryCheckpoint).not.toHaveBeenCalled();
      expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    } finally {
      room.clock.clear();
      vi.useRealTimers();
    }
  });

  it('no arranca si el saldo cae entre el último tick y el comienzo', () => {
    const { room, players, tick, start, readyAll } = lobby(3);
    readyAll();
    for (let i = 0; i < 4; i++) tick.mock.calls[0][0]();
    expect(room.state.countdown).toBe(1);
    const balanceAfterExternalMovement = room.state.minPique - 1;
    players[2].chips = balanceAfterExternalMovement;
    tick.mock.calls[0][0]();
    expect(room.state.countdown).toBe(-1);
    expect(start).not.toHaveBeenCalled();
    expect(room.deck).toEqual([]);
    expectNoMoneyMoved(room, players, [1_000_000, 1_000_000, balanceAfterExternalMovement]);
  });

  it('no aplica un empate ni un voto duplicado y descarta la propuesta al arrancar', async () => {
    const { room, players, clients, tick, start, readyAll } = lobby(3);
    handleProposePique(room, clients[0], { amount: 750_000 });
    handleVotePique(room, clients[1], { approve: true });
    handleVotePique(room, clients[1], { approve: true });
    handleVotePique(room, clients[2], { approve: false });
    expect([room.state.piqueVotesFor, room.state.piqueVotesAgainst]).toEqual([1, 1]);
    expect([room.state.minPique, room.state.proposedPique]).toEqual([500_000, 750_000]);
    readyAll();
    for (let i = 0; i < 6; i++) await tick.mock.calls[0][0]();
    expect(start).toHaveBeenCalledTimes(1);
    expect([room.state.minPique, room.state.proposedPique]).toEqual([500_000, 0]);
    expect(room.deck).toEqual([]);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    room.clock.clear();
  });

  it('cancela la cuenta atrás si la votación sube el pique por encima del saldo de un listo', () => {
    const { room, players, clients, tick, start, readyAll } = lobby(3);
    readyAll();
    expect(room.state.countdown).toBe(5);
    handleProposePique(room, clients[0], { amount: 1_500_000 });
    handleVotePique(room, clients[1], { approve: true });
    handleVotePique(room, clients[2], { approve: true });
    expect(room.state.minPique).toBe(1_500_000);
    expect(room.state.countdown).toBe(-1);
    tick.mock.calls[0][0]();
    expect(room.state.phase).toBe('LOBBY');
    expect(room.state.isFirstGame).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(room.deck).toEqual([]);
    expectNoMoneyMoved(room, players, [1_000_000, 1_000_000, 1_000_000]);
  });

  it.each([true, false])('el checkpoint de PIQUE no incluye al dealer ya desconectado (primer chico: %s)', async isFirstGame => {
    const { room, players, tick, start, readyAll } = lobby(4);
    room.state.isFirstGame = isFirstGame;
    room.state.dealerId = players[3].id;
    const timeouts = vi.spyOn(room.clock, 'setTimeout');
    vi.spyOn(room, 'shuffleDeck').mockImplementation(() => {
      const gold = room.deck.shift()!;
      room.deck.push(gold);
    });
    readyAll();
    players[3].connected = false;
    room.checkStartCountdown();
    for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
    expect(start).toHaveBeenCalledTimes(1);
    expect(room.state.phase).toBe(isFirstGame ? 'STARTING' : 'BARAJANDO');
    expect(room.recoveryRosterUserIds).toEqual(players.slice(0, 3).map(p => p.supabaseUserId));
    expect(players[3].isWaiting).toBe(true);
    expect(players[3].cards).toBe('');
    if (isFirstGame) {
      timeouts.mock.calls[0][0](); // intro, crea sesión
      await timeouts.mock.calls[1][0](); // barajado inicial y confirmación de la partida
      tick.mock.calls[1][0](); // primer Oro en el primer asiento elegible
      tick.mock.calls[1][0]();
      timeouts.mock.calls[2][0](); // nuevo mazo para pique
    }
    const index = isFirstGame ? 3 : 0;
    await timeouts.mock.calls[index][0]();
    for (let i = 0; i < 4; i++) tick.mock.calls[isFirstGame ? 2 : 1][0]();
    timeouts.mock.calls[index + 1][0](); // entra PIQUE
    await vi.mocked(SupabaseService.createGameSession).mock.results[0].value;
    expect(await room.persistRecoveryCheckpoint()).toBe(true);
    const checkpoint = vi.mocked(SupabaseService.saveRecoveryCheckpoint).mock.lastCall![0];
    expect(isRecoverySnapshotV1(checkpoint.privateState)).toBe(true);
    expect(checkpoint.privateState).toMatchObject({
      gameState: { phase: 'PIQUE', dealerId: players[0].id, activeManoId: players[0].id },
      rosterUserIds: players.slice(0, 3).map(p => p.supabaseUserId),
      seatOrder: players.slice(0, 3).map(p => p.id),
    });
    expect(players[3].cards).toBe('');
    expectInventarioCompleto(room);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    room.clock.clear();
  });

  it('si se cancela la intro, quien vuelve de la gracia puede quedar listo en lobby', async () => {
    const { room, players, clients, tick, start, readyAll } = lobby(5);
    players[4].isWaiting = true;
    players[4].lobbyStatus = 'recharge_pending';
    let rejoin!: (client: Client) => void;
    const reconnection = new Promise<Client>(resolve => { rejoin = resolve; });
    vi.spyOn(room, 'allowReconnection').mockReturnValue(reconnection as ReturnType<MesaRoom['allowReconnection']>);
    readyAll();
    const grace = handleConnectionLeave(room, clients[3], 1006);
    for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
    expect(room.state.phase).toBe('STARTING');
    expect(players[3].isWaiting).toBe(true);
    handleAbandon(room, clients[1]);
    expect(room.state.phase).toBe('LOBBY');
    rejoin(clients[3]);
    await grace;
    expect(players[3].connected).toBe(true);
    expect(players[3].isWaiting).toBe(false);
    expect(players[4].isWaiting).toBe(true);
    readyAll();
    expect(room.state.countdown).toBe(5);
    expect(start).toHaveBeenCalledTimes(1);
    expect(room.deck).toEqual([]);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    room.clock.clear();
  });
});

describe('QA Lote 1: sorteo, rotación y oráculo de evaluación', () => {
  const sorteos = [3, 4, 5, 6, 7].flatMap(count => [
    { count, winnerSeat: 0 }, { count, winnerSeat: count - 1 },
  ]);

  it.each(sorteos)('reparte sin perder cartas: $count asientos y Oro en asiento $winnerSeat (base 0)', async ({ count, winnerSeat }) => {
    const { room, players, tick, readyAll } = lobby(count);
    const timeout = vi.spyOn(room.clock, 'setTimeout');
    const suitDraws = createDeck().filter(card => !card.endsWith('-O'));
    const draws = [...suitDraws.slice(0, count + winnerSeat), '1-O'];
    vi.spyOn(room, 'shuffleDeck').mockImplementationOnce(() => {
      room.deck = [...room.deck.filter(card => !draws.includes(card)), ...draws.slice().reverse()];
    }).mockImplementationOnce(() => {});
    readyAll();
    for (let i = 0; i < 5; i++) await tick.mock.calls[0][0]();
    timeout.mock.calls[0][0](); // STARTING → BARAJANDO
    await timeout.mock.calls[1][0](); // BARAJANDO → SORTEO_MANO
    expectInventarioCompleto(room);
    const sorteoTick = tick.mock.calls[1][0];
    for (const card of draws) {
      sorteoTick();
      expectInventarioCompleto(room);
      expect(room.deck).not.toContain(card);
    }
    sorteoTick();
    sorteoTick(); // El intervalo terminado no asigna otra Mano ni agenda otro reparto.
    expect(room.state.dealerId).toBe(players[winnerSeat].id);
    expect(timeout).toHaveBeenCalledTimes(3);
    timeout.mock.calls[2][0](); // Nuevo mazo para pique, no la cola del sorteo.
    expect(room.deck).toEqual(createDeck());
    expect(players.every(p => p.cards === '' && p.revealedCards === '')).toBe(true);
    timeout.mock.calls[3][0]();
    const repartoTick = tick.mock.calls[2][0];
    const expected = createDeck();
    for (let i = 0; i < count; i++) {
      repartoTick();
      expect(players[(winnerSeat + i) % count].cards).toBe(`${expected.pop()},${expected.pop()}`);
      expectInventarioCompleto(room);
    }
    repartoTick();
    repartoTick();
    expect(timeout).toHaveBeenCalledTimes(5);
    const end = timeout.mock.calls[4][0];
    end();
    end();
    expect(room.state.phase).toBe('PIQUE');
    expect(room.state.turnPlayerId).toBe(players[winnerSeat].id);
    expect(SupabaseService.createGameSession).toHaveBeenCalledTimes(1);
    expectInventarioCompleto(room);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
    room.clock.clear();
  });

  it.each([2, 3, 4, 5, 6, 7])('transfiere y rota desde el último asiento con %i; solo la Mano activa desempata', count => {
    const { room, players } = lobby(count);
    const dealer = players[count - 1];
    const rival = count === 2 ? dealer : players[1];
    room.state.isFirstGame = false;
    room.state.dealerId = dealer.id;
    room.state.activeManoId = dealer.id;
    dealer.isFolded = true;
    room.transferMano();
    expect(room.state.activeManoId).toBe(players[0].id);
    expect(room.state.dealerId).toBe(dealer.id);
    room.setPlayerCards(players[0].id, '1-O,2-O,3-O,4-O');
    room.setPlayerCards(rival.id, '1-C,2-C,3-C,4-C');
    const contenders = [rival, players[0]];
    for (const p of players) {
      if (!contenders.includes(p)) {
        const available = createDeck().filter(card => players.every(player => !player.cards.split(',').includes(card)));
        room.setPlayerCards(p.id, available.slice(0, 4).join(','));
      }
    }
    room.deck = createDeck().filter(card => players.every(p => !p.cards.split(',').includes(card)));
    expectInventarioCompleto(room);
    for (const seating of [contenders, contenders.slice().reverse()]) {
      for (let i = 0; i < 2; i++) expect(resolveHandWinners(seating, room.state.activeManoId)).toEqual([players[0].id]);
    }
    for (const p of contenders) expect(evaluateHand(p.cards)).toEqual({ type: 'SEGUNDA', points: 55 });
    room.cleanupRound();
    expect(room.state.dealerId).toBe(players[0].id);
    expect(room.state.phase).toBe('LOBBY');
    expectInventarioCompleto(room);
    expectNoMoneyMoved(room, players, players.map(() => 1_000_000));
  });
});

function startFirstGame() {
  vi.mocked(SupabaseService.createGameSession).mockClear();
  const room = new MesaRoom();
  room.setState(new GameState());
  Object.defineProperty(room, 'metadata', { value: { tableName: 'Sorteo' } });
  vi.spyOn(room, 'updateLobbyMetadata').mockImplementation(() => {});
  for (const id of ['a', 'b', 'c']) {
    const player = Object.assign(new Player(), { id, supabaseUserId: id, isReady: true, chips: 1_000_000 });
    room.state.players.set(id, player);
    room.seatOrder.push(id);
  }
  const client = { sessionId: 'a', send: vi.fn() } as unknown as Client;
  room.state.dealerId = client.sessionId;
  const intro = vi.spyOn(room.clock, 'setTimeout');
  room.startNewGame();
  expect(room.state.phase).toBe('STARTING');
  expect([room.state.pot, room.state.piquePot, room.state.currentMaxBet]).toEqual([0, 0, 0]);
  expect(room.piqueContributions.size).toBe(0);
  for (const p of room.state.players.values()) {
    expect([p.roundBet, p.totalMainBet, p.cardCount, p.cards, p.revealedCards]).toEqual([0, 0, 0, '', '']);
  }
  return { room, client, introCallback: intro.mock.calls[0][0] };
}

describe('Abandono durante la introducción del sorteo', () => {
  it('devuelve al lobby tras un arranque limpio sin RPC pendiente', async () => {
    const { room, client, introCallback } = startFirstGame();
    expect(SupabaseService.createGameSession).not.toHaveBeenCalled();
    handleAbandon(room, client);
    expect(room.financialReviewLocked).toBe(false);
    expect(room.state.players.has(client.sessionId)).toBe(false);
    expect(room.state.phase).toBe('LOBBY');
    expect(room.state.isFirstGame).toBe(true);
    introCallback();
    expect(SupabaseService.createGameSession).not.toHaveBeenCalled();
    expect(room.state.phase).toBe('LOBBY');
    expect(room.state.countdown).toBe(-1);
  });

  it('preserva el asiento si el alta durable aún no respondió al cierre consentido', async () => {
    let confirm!: (created: boolean) => void;
    vi.mocked(SupabaseService.createGameSession).mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
    const { room, client, introCallback } = startFirstGame();
    introCallback();
    expect(SupabaseService.createGameSession).toHaveBeenCalledTimes(1);
    await handleConnectionLeave(room, client, 4000);
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.has(client.sessionId)).toBe(true);
    confirm(true);
    await room.actionQueue;
    expect(room.financialReviewLocked).toBe(true);
  });

  it('rechaza transferencias de un jugador del reparto en curso', async () => {
    const { room, client } = startFirstGame();
    const sender = room.state.players.get(client.sessionId)!;
    await handleTransfer(room, client, {
      operationId: '11111111-1111-4111-8111-111111111111',
      recipientUserId: '00000000-0000-4000-8000-0000000000b2',
      amountCents: 100_000,
    });
    expect(SupabaseService.transferFromTable).not.toHaveBeenCalled();
    expect(client.send).toHaveBeenCalledWith('transfer-result', expect.objectContaining({
      success: false, error: 'Podrás transferir cuando termine la mano',
    }));
    expect(sender.chips).toBe(1_000_000);
  });
});
