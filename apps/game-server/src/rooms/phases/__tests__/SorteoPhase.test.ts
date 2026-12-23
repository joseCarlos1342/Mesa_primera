import { describe, expect, it, vi } from 'vitest';
import { Player } from '../../../schemas/GameState';
import { piquePhase, sorteoPhase } from '../SorteoPhase';
import { activeDealContains, transferDealParticipant } from '../../core/DealParticipants';

type SorteoRoom = Parameters<typeof sorteoPhase.enter>[0];
type PiqueRoom = Parameters<typeof piquePhase.enter>[0];

interface IntervalHandle {
  clear: ReturnType<typeof vi.fn>;
}

interface TestRoom {
  deck: string[];
  seatOrder: string[];
  state: {
    phase: string;
    dealerId: string;
    activeManoId: string;
    lastAction: string;
    currentMaxBet: number;
    players: Map<string, Player>;
  };
  piquePassPlayerIds: Set<string>;
  canDealOpening: boolean;
  piqueRoundNo: number;
  piqueContributions: Map<string, number>;
  piqueStaked: Map<string, number>;
  piquePreBetPasserIds: Set<string>;
  piqueReopenActive: boolean;
  piqueReopenPendingIds: Set<string>;
  clearTurnTimer: ReturnType<typeof vi.fn>;
  createDeck: ReturnType<typeof vi.fn>;
  shuffleDeck: ReturnType<typeof vi.fn>;
  setPlayerCards: ReturnType<typeof vi.fn>;
  assignTurnOrders: ReturnType<typeof vi.fn>;
  transferMano: ReturnType<typeof vi.fn>;
  advanceTurnPhase2: ReturnType<typeof vi.fn>;
  clock: {
    setTimeout: ReturnType<typeof vi.fn>;
    setInterval: ReturnType<typeof vi.fn>;
  };
  timeouts: Array<() => void>;
  intervalTick?: () => void;
  intervalHandle: IntervalHandle;
}

function makePlayer(id: string, nickname: string) {
  const p = new Player();
  p.id = id;
  p.nickname = nickname;
  p.connected = true;
  p.isFolded = false;
  p.cards = '';
  p.revealedCards = 'visible';
  p.hasActed = true;
  return p;
}

function room(overrides: Partial<TestRoom> = {}): TestRoom {
  const players = new Map([
    ['p1', makePlayer('p1', 'Player 1')],
    ['p2', makePlayer('p2', 'Player 2')],
  ]);
  const intervalHandle = { clear: vi.fn() };
  const r: TestRoom = {
    deck: [],
    seatOrder: ['p1', 'p2'],
    state: {
      phase: 'LOBBY',
      dealerId: 'p1',
      activeManoId: '',
      lastAction: '',
      currentMaxBet: 500,
      players,
    },
    piquePassPlayerIds: new Set(['old-pass']),
    canDealOpening: true,
    piqueRoundNo: 0,
    piqueContributions: new Map<string, number>(),
    piqueStaked: new Map<string, number>(),
    piquePreBetPasserIds: new Set(['old-pre-pass']),
    piqueReopenActive: true,
    piqueReopenPendingIds: new Set(['old-reopen']),
    clearTurnTimer: vi.fn(),
    createDeck: vi.fn(),
    shuffleDeck: vi.fn(),
    setPlayerCards: vi.fn((sessionId: string, cards: string) => {
      const player = players.get(sessionId);
      if (player) player.cards = cards;
    }),
    assignTurnOrders: vi.fn(),
    transferMano: vi.fn(),
    advanceTurnPhase2: vi.fn(),
    timeouts: [],
    intervalHandle,
    clock: {
      setTimeout: vi.fn((callback: () => void) => {
        r.timeouts.push(callback);
        return { clear: vi.fn() };
      }),
      setInterval: vi.fn((callback: () => void) => {
        r.intervalTick = callback;
        return intervalHandle;
      }),
    },
    ...overrides,
  };

  return r;
}

function enterSorteo(r: TestRoom) {
  sorteoPhase.enter(r as unknown as SorteoRoom);
}

async function enterPique(r: TestRoom, opts?: { skipAnte?: boolean }) {
  await piquePhase.enter(r as unknown as PiqueRoom, opts);
}

describe('SorteoPhase branch behavior', () => {
  it('espera a todos los jugadores durante gracia antes de iniciar PIQUE', async () => {
    const r = room({ deck: ['1-O', '2-C', '3-E', '4-B'] });
    await enterPique(r); r.timeouts.shift()!();
    r.intervalTick!(); r.intervalTick!(); r.intervalTick!();
    r.state.players.get('p1')!.connected = false;
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('PIQUE_DEAL');
    expect(r.advanceTurnPhase2).not.toHaveBeenCalled();
    r.state.players.get('p1')!.connected = true;
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('PIQUE');
    expect(r.advanceTurnPhase2).toHaveBeenCalledTimes(1);
  });

  it('sorteo espera al participante desconectado antes de iniciar el pique siguiente', () => {
    const r = room({ deck: ['1-O'] });
    enterSorteo(r); r.timeouts.shift()!(); r.timeouts.shift()!();
    r.intervalTick!(); r.intervalTick!();
    r.state.players.get('p2')!.connected = false;
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('SORTEO_MANO');
    r.state.players.get('p2')!.connected = true;
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('BARAJANDO');
  });
  it.each(['sorteo', 'pique'])('%s no inicia ni altera estado con bloqueo de revisión', async (fase) => {
    const r = room({ deck: ['1-O', '2-C'] });
    Object.assign(r, { financialReviewLocked: true });
    if (fase === 'sorteo') enterSorteo(r); else await enterPique(r);
    expect(r.state.phase).toBe('LOBBY');
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.createDeck).not.toHaveBeenCalled();
    expect(r.timeouts).toHaveLength(0);
  });
  it('mantiene protegido al participante tras su última carta hasta entrar a PIQUE', async () => {
    const r = room({ deck: ['1-O', '2-C', '3-E', '4-B'] });
    const player = r.state.players.get('p1')!;
    await enterPique(r); r.timeouts.shift()!();
    r.intervalTick!(); r.intervalTick!();
    expect(activeDealContains(r as unknown as PiqueRoom, player)).toBe(true);
    r.intervalTick!();
    expect(activeDealContains(r as unknown as PiqueRoom, player)).toBe(true);
    r.timeouts.shift()!();
    expect(activeDealContains(r as unknown as PiqueRoom, player)).toBe(false);
  });
  it('ignora timeout de pique anterior cuando otro pique también está barajando', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    await enterPique(r);
    const stale = r.timeouts.shift()!;
    await enterPique(r);
    stale();
    expect(r.state.phase).toBe('BARAJANDO');
    expect(r.intervalTick).toBeUndefined();
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('PIQUE_DEAL');
  });

  it('ignora timeout de sorteo anterior cuando pique está barajando', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    enterSorteo(r); r.timeouts.shift()!();
    const stale = r.timeouts.shift()!;
    await enterPique(r);
    stale();
    expect(r.state.phase).toBe('BARAJANDO');
    expect(r.intervalTick).toBeUndefined();
  });
  it.each(['sorteo', 'pique'])('%s no extrae ni avanza desde un intervalo obsoleto', async (fase) => {
    const r = room({ deck: ['1-O', '2-C'] });
    if (fase === 'sorteo') { enterSorteo(r); r.timeouts.shift()!(); r.timeouts.shift()!(); }
    else { await enterPique(r); r.timeouts.shift()!(); }
    r.setPlayerCards.mockClear();
    r.state.phase = 'LOBBY';
    r.intervalTick!(); r.intervalTick!();
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.timeouts).toHaveLength(0);
  });

  it('sorteo no reanuda desde timeout bloqueado durante la introducción', () => {
    const r = room({ deck: ['1-O'] });
    enterSorteo(r);
    Object.assign(r, { financialReviewLocked: true });
    r.timeouts.shift()!();
    expect(r.state.phase).toBe('STARTING');
    expect(r.createDeck).not.toHaveBeenCalled();
    expect(r.timeouts).toHaveLength(0);
  });
  it('pique espera sin extraer si el jugador conserva asiento pero está desconectado', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    await enterPique(r); r.timeouts.shift()!();
    r.state.players.get('p1')!.connected = false;
    r.setPlayerCards.mockClear();
    r.intervalTick!();
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    r.state.players.get('p1')!.connected = true;
    r.intervalTick!();
    expect(r.state.players.get('p1')!.cards).toBe('2-C,1-O');
  });

  it('pique no confunde reingreso esperando con continuidad del participante retirado', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    await enterPique(r); r.timeouts.shift()!();
    r.state.players.delete('p1'); r.seatOrder.shift();
    const fresh = makePlayer('p3', 'Player 1'); fresh.supabaseUserId = 'u1'; fresh.isWaiting = true;
    r.state.players.set('p3', fresh);
    r.setPlayerCards.mockClear(); r.intervalTick!();
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
  });

  it('pique no acepta otra incorporación con el mismo userId sin transferencia de continuidad', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    await enterPique(r); r.timeouts.shift()!();
    r.state.players.delete('p1');
    const fresh = makePlayer('p3', 'Player 1'); fresh.supabaseUserId = 'u1';
    r.state.players.set('p3', fresh); r.seatOrder[0] = 'p3';
    r.setPlayerCards.mockClear(); r.intervalTick!();
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
  });
  it('sorteo conserva la mano si el ganador reconecta tras sacar oro', () => {
    const r = room({ deck: ['1-O'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    enterSorteo(r);
    r.timeouts.shift()!(); r.timeouts.shift()!();
    r.intervalTick!();
    const replacement = makePlayer('p3', 'Player 1');
    replacement.supabaseUserId = 'u1';
    replacement.cards = '1-O';
    transferDealParticipant(r as unknown as SorteoRoom, r.state.players.get('p1')!, replacement);
    r.state.players.delete('p1'); r.state.players.set('p3', replacement);
    r.seatOrder[0] = 'p3';
    r.intervalTick!();
    expect(r.state.dealerId).toBe('p3');
  });

  it.each(['sorteo', 'pique'])('%s pausa sin extraer si falta el destinatario', async (fase) => {
    const r = room({ deck: ['1-O', '2-C'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    if (fase === 'sorteo') { enterSorteo(r); r.timeouts.shift()!(); r.timeouts.shift()!(); }
    else { await enterPique(r); r.timeouts.shift()!(); }
    r.setPlayerCards.mockClear();
    r.state.players.delete('p1');
    r.seatOrder = ['p2'];
    r.intervalTick!();
    expect(r.deck).toEqual(['1-O', '2-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.intervalHandle.clear).toHaveBeenCalled();
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
  });

  it('pique entrega las dos cartas a la sesión reconectada', async () => {
    const r = room({ deck: ['1-O', '2-C'] });
    r.state.players.get('p1')!.supabaseUserId = 'u1';
    await enterPique(r); r.timeouts.shift()!();
    const replacement = makePlayer('p3', 'Player 1'); replacement.supabaseUserId = 'u1';
    transferDealParticipant(r as unknown as PiqueRoom, r.state.players.get('p1')!, replacement);
    r.state.players.delete('p1'); r.state.players.set('p3', replacement); r.seatOrder[0] = 'p3';
    r.intervalTick!();
    expect(replacement.cards).toBe('2-C,1-O');
  });
  it('avanza al pique sin asignar nueva mano cuando el mazo se agota sin oro', () => {
    const r = room({ deck: ['7-C'] });

    enterSorteo(r);
    r.timeouts.shift()!();
    r.timeouts.shift()!();
    r.intervalTick!();
    r.intervalTick!();

    expect(r.setPlayerCards).toHaveBeenCalledWith('p1', '7-C', true);
    expect(r.assignTurnOrders).not.toHaveBeenCalled();
    expect(r.state.dealerId).toBe('p1');
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.timeouts).toHaveLength(1);
  });

  it('asigna La Mano cuando un jugador saca oro', () => {
    const r = room({ deck: ['1-O'] });

    enterSorteo(r);
    r.timeouts.shift()!();
    r.timeouts.shift()!();
    r.intervalTick!();
    r.intervalTick!();

    expect(r.state.dealerId).toBe('p1');
    expect(r.state.lastAction).toBe('¡Player 1 sacó ORO y es La Mano!');
    expect(r.assignTurnOrders).toHaveBeenCalledTimes(1);
  });

  it('pique usa el primer asiento si la mano activa no está en seatOrder', async () => {
    const r = room({ deck: ['2-C', '3-E'], seatOrder: ['p1', 'p2'] });
    r.state.dealerId = 'missing-dealer';

    await enterPique(r, { skipAnte: true });
    r.timeouts.shift()!();
    r.intervalTick!();

    expect(r.state.activeManoId).toBe('missing-dealer');
    expect(r.setPlayerCards).toHaveBeenLastCalledWith('p1', '3-E,2-C');
    expect(r.state.lastAction).toBe('');
  });

  it('pique conserva la segunda carta si la primera extracción no devuelve carta', async () => {
    const r = room();
    const pop = vi.fn()
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce('5-O');
    r.deck = { pop } as unknown as string[];

    await enterPique(r);
    r.timeouts.shift()!();
    r.intervalTick!();

    expect(r.setPlayerCards).toHaveBeenLastCalledWith('p1', '5-O');
    expect(r.state.lastAction).toBe('Nueva mano iniciada.');
  });
});
