import { describe, expect, it, vi } from 'vitest';
import { Player } from '../../../schemas/GameState';
import { piquePhase, sorteoPhase } from '../SorteoPhase';
import { AlertService } from '../../../services/AlertService';
import { completarPhase } from '../CompletarPhase';
import {
  activeDealContains, discardDepartureRequiresReview, finishDeal, hasActiveDeal, lockInterruptedDeal,
  registerDeal, startDealGeneration, transferDealParticipant, updateDealPhase,
} from '../../core/DealParticipants';

vi.mock('../../../services/AlertService', () => ({
  AlertService: { recoveryManualReview: vi.fn().mockResolvedValue(undefined) },
}));

type SorteoRoom = Parameters<typeof sorteoPhase.enter>[0];
type PiqueRoom = Parameters<typeof piquePhase.enter>[0];

interface IntervalHandle {
  clear: ReturnType<typeof vi.fn>;
}

interface TestRoom {
  financialReviewLocked?: boolean;
  autoDispose?: boolean;
  afterPiqueResolution: ReturnType<typeof vi.fn>;
  deck: string[];
  seatOrder: string[];
  state: {
    phase: string;
    turnPlayerId: string;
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
      turnPlayerId: 'p1',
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
    afterPiqueResolution: vi.fn(),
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

describe('Continuidad del reparto y protección de los asientos', () => {
  function draw(deck: string[]) {
    const r = room({ deck });
    enterSorteo(r);
    r.timeouts.shift()!();
    r.timeouts.shift()!();
    return r;
  }

  function complete(deck = ['3-O', '3-C', '4-O', '4-C']) {
    const r = room({ deck });
    r.state.players.get('p1')!.cards = '1-O,2-O';
    r.state.players.get('p2')!.cards = '1-C,2-C';
    completarPhase.enter(r as unknown as SorteoRoom);
    return r;
  }

  function blocked(r: TestRoom) {
    expect(r.financialReviewLocked).toBe(true);
    expect(r.autoDispose).toBe(false);
    expect(r.state.turnPlayerId).toBe('');
    expect(r.state.lastAction).toContain('revisión manual');
    expect(r.timeouts).toHaveLength(0);
    expect(r.advanceTurnPhase2).not.toHaveBeenCalled();
    expect(r.afterPiqueResolution).not.toHaveBeenCalled();
  }

  it('congela la extracción y la asignación de Mano durante la gracia del ganador', () => {
    const r = draw(['5-E', '1-O', '2-C']);
    const p2 = r.state.players.get('p2')!;
    r.intervalTick!();
    p2.connected = false;
    r.intervalTick!();
    expect(r.deck).toEqual(['5-E', '1-O']);
    expect(p2.cards).toBe('');
    p2.connected = true;
    r.intervalTick!();
    expect(p2.cards).toBe('1-O');
    p2.connected = false;
    r.intervalTick!();
    expect(r.assignTurnOrders).not.toHaveBeenCalled();
    expect(r.state.dealerId).toBe('p1');
    expect(r.timeouts).toHaveLength(0);
    p2.connected = true;
    r.intervalTick!();
    r.intervalTick!();
    expect(r.state.dealerId).toBe('p2');
    expect(r.assignTurnOrders).toHaveBeenCalledTimes(1);
    expect(r.deck).toEqual(['5-E']);
    expect(r.timeouts).toHaveLength(1);
  });

  it('no asigna la Mano a quien ocupa el lugar del ganador sin heredar su sesión', () => {
    const r = draw(['4-C', '1-O']);
    r.intervalTick!();
    r.state.players.set('p1', makePlayer('p1', 'Otro'));
    r.intervalTick!();
    r.intervalTick!();
    blocked(r);
    expect(r.deck).toEqual(['4-C']);
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.assignTurnOrders).not.toHaveBeenCalled();
  });

  it.each(['sorteo', 'pique', 'completar'])('%s no inicia otra fase si se pierde un asiento tras la última carta', async phase => {
    const r = phase === 'completar' ? complete() : phase === 'sorteo' ? draw(['1-O']) : room({ deck: ['3-B', '2-E', '6-C', '7-C'] });
    if (phase === 'pique') { await enterPique(r); r.timeouts.shift()!(); }
    const ticks = phase === 'sorteo' ? 2 : phase === 'pique' ? 3 : 5;
    for (let i = 0; i < ticks; i++) r.intervalTick!();
    const original = r.state.players.get('p2')!;
    r.state.players.set('p2', Object.assign(makePlayer('p2', 'Otra sesión'), { supabaseUserId: original.supabaseUserId }));
    r.timeouts.shift()!();
    blocked(r);
    expect(r.state.players.get('p2')!.cards).toBe('');
  });

  it('el timeout del sorteo invalidado no altera el mazo ni inicia PIQUE', () => {
    const r = draw(['2-B', '1-O']);
    r.intervalTick!();
    r.intervalTick!();
    const stale = r.timeouts.shift()!;
    startDealGeneration(r as unknown as SorteoRoom);
    stale();
    expect(r.state.phase).toBe('SORTEO_MANO');
    expect(r.deck).toEqual(['2-B']);
    expect(r.createDeck).toHaveBeenCalledTimes(1);
    expect(r.timeouts).toHaveLength(0);
  });

  it('el sorteo conserva el asiento tras reingresar aunque cambie el orden del mapa', () => {
    const r = room({ deck: ['5-E', '1-O', '2-C'], seatOrder: ['p1','p4','p3'] });
    r.state.players.delete('p2');
    r.state.players.set('p3',makePlayer('p3','Tercero'));
    r.state.players.set('p4',makePlayer('p4','Reconectado'));
    enterSorteo(r);
    r.timeouts.shift()!();
    r.timeouts.shift()!();
    r.intervalTick!();
    r.intervalTick!();
    r.intervalTick!();
    expect(r.state.dealerId).toBe('p4');
    expect(r.state.players.get('p3')!.cards).toBe('');
    expect(r.state.players.get('p4')!.cards).toBe('1-O');
    expect(r.deck).toEqual(['5-E']);
  });

  it('el pique no abre apuestas si dos jugadores reciben la misma carta', async () => {
    const r = room({ deck: ['2-C','1-O','3-B','1-O'] });
    await enterPique(r);
    r.timeouts.shift()!();
    r.intervalTick!();
    r.intervalTick!();
    r.intervalTick!();
    r.timeouts.shift()!();
    blocked(r);
  });

  it('COMPLETAR reconoce la nueva sesión al terminar la gracia y deja sin efecto el timeout usado', () => {
    const r = complete();
    const ctx = r as unknown as SorteoRoom;
    for (let i = 0; i < 5; i++) r.intervalTick!();
    const original = r.state.players.get('p2')!;
    original.connected = false;
    r.timeouts.shift()!();
    const replacement = Object.assign(makePlayer('nueva', 'Segundo'), { cards: original.cards });
    transferDealParticipant(ctx, original, replacement);
    r.state.players.delete('p2');
    r.state.players.set('nueva', replacement);
    r.seatOrder[1] = 'nueva';
    const resume = r.timeouts.shift()!;
    resume();
    resume();
    expect(r.afterPiqueResolution).toHaveBeenCalledTimes(1);
    expect(replacement.cards).toBe('1-C,2-C,3-C,4-C');
    expect(r.deck).toHaveLength(0);
    expect(hasActiveDeal(ctx)).toBe(false);
  });

  it('COMPLETAR tampoco avanza si falta una carta que se perdió durante la espera', () => {
    const r = complete();
    for (let i = 0; i < 5; i++) r.intervalTick!();
    r.state.players.get('p1')!.cards = '1-O,2-O,3-O';
    r.timeouts.shift()!();
    blocked(r);
  });

  it('el sorteo no asigna la carta siguiente a otro jugador tras una extracción vacía', () => {
    const r = draw(['1-O', '']);
    r.intervalTick!();
    r.intervalTick!();
    expect(r.deck).toEqual(['1-O']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    blocked(r);
  });

  it('un pique incompleto conserva la carta entregada y no abre apuestas', async () => {
    const r = room({ deck: ['6-B', '4-C', '7-O'] });
    await enterPique(r);
    r.timeouts.shift()!();
    r.intervalTick!();
    r.intervalTick!();
    r.intervalTick!();
    expect(r.state.players.get('p1')!.cards).toBe('7-O,4-C');
    expect(r.state.players.get('p2')!.cards).toBe('6-B');
    r.timeouts.shift()?.();
    blocked(r);
  });

  it('el bloqueo impide recuperar descartes e iniciar COMPLETAR', () => {
    const r = room({ deck: ['1-C'], financialReviewLocked: true });
    const p = r.state.players.get('p1')!;
    p.cards = '2-B';
    p.isFolded = true;
    completarPhase.enter(r as unknown as SorteoRoom);
    expect(r.state.phase).toBe('LOBBY');
    expect(p.cards).toBe('2-B');
    expect(r.deck).toEqual(['1-C']);
    expect(r.clock.setInterval).not.toHaveBeenCalled();
  });

  it('detiene una sola vez el intervalo de COMPLETAR invalidado', () => {
    const r = complete();
    startDealGeneration(r as unknown as SorteoRoom);
    r.intervalTick!();
    r.intervalTick!();
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.deck).toEqual(['3-O', '3-C', '4-O', '4-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
  });

  it('COMPLETAR conserva el orden de reparto y espera al desconectado antes de avanzar', () => {
    const r = complete();
    const p1 = r.state.players.get('p1')!;
    p1.connected = false;
    r.intervalTick!();
    expect(r.deck).toHaveLength(4);
    p1.connected = true;
    for (let i = 0; i < 5; i++) r.intervalTick!();
    expect(p1.cards).toBe('1-O,2-O,3-O,4-O');
    expect(r.state.players.get('p2')!.cards).toBe('1-C,2-C,3-C,4-C');
    p1.connected = false;
    r.timeouts.shift()!();
    expect(r.afterPiqueResolution).not.toHaveBeenCalled();
    expect(hasActiveDeal(r as unknown as SorteoRoom)).toBe(true);
    p1.connected = true;
    r.timeouts.shift()!();
    expect(r.afterPiqueResolution).toHaveBeenCalledTimes(1);
    expect(hasActiveDeal(r as unknown as SorteoRoom)).toBe(false);
  });

  it('un asiento sin mano inicial conserva lo extraído y deja el reparto en revisión', () => {
    const r = complete();
    const player = r.state.players.get('p1')!;
    player.cards = '';
    for (let i = 0; i < 5; i++) r.intervalTick!();
    r.timeouts.shift()!();
    expect(player.cards).toBe('3-O,4-O');
    expect(r.state.players.get('p2')!.cards).toBe('1-C,2-C,3-C,4-C');
    expect(r.deck).toHaveLength(0);
    blocked(r);
  });

  it('COMPLETAR con mazo insuficiente no abre apuestas ni reparte una carta ficticia', () => {
    const r = complete(['3-O']);
    r.intervalTick!();
    r.intervalTick!();
    expect(r.setPlayerCards).toHaveBeenCalledExactlyOnceWith('p1', '1-O,2-O,3-O');
    blocked(r);
  });

  it('el cierre y cambio de fase del reparto anterior no desprotegen el nuevo', () => {
    const r = room();
    const ctx = r as unknown as SorteoRoom;
    const p1 = r.state.players.get('p1')!;
    const p2 = r.state.players.get('p2')!;
    const old = registerDeal(ctx, 'LOBBY', [p1]);
    const current = registerDeal(ctx, 'LOBBY', [p2]);
    updateDealPhase(ctx, old, 'PIQUE');
    finishDeal(ctx, old);
    expect(activeDealContains(ctx, p1)).toBe(false);
    expect(activeDealContains(ctx, p2)).toBe(true);
    updateDealPhase(ctx, current, 'COMPLETAR_DESCARTE');
    expect(hasActiveDeal(ctx)).toBe(false);
    r.state.phase = 'COMPLETAR_DESCARTE';
    p2.pendingDiscardCards = ['5-O'];
    expect(hasActiveDeal(ctx)).toBe(true);
    p2.pendingDiscardCards = [];
    expect(hasActiveDeal(ctx)).toBe(false);
    finishDeal(ctx, current);
    expect(hasActiveDeal(ctx)).toBe(false);
  });

  it('un descarte antiguo sin lista pendiente sigue protegido si aportó al pozo', () => {
    const r = room();
    r.state.phase = 'DESCARTE';
    const p1 = r.state.players.get('p1')!;
    Reflect.deleteProperty(p1, 'pendingDiscardCards');
    expect(discardDepartureRequiresReview(r as unknown as SorteoRoom, p1)).toBe(false);
    p1.totalMainBet = 40;
    expect(discardDepartureRequiresReview(r as unknown as SorteoRoom, p1)).toBe(true);
  });

  it('un fallo del aviso de revisión no reabre la mesa ni duplica la alerta', async () => {
    const r = Object.assign(room(), { currentGameId: 'partida', roomId: 'mesa' });
    const alert = vi.mocked(AlertService.recoveryManualReview).mockClear().mockRejectedValueOnce(new Error('sin red'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      lockInterruptedDeal(r as unknown as SorteoRoom);
      lockInterruptedDeal(r as unknown as SorteoRoom);
      await Promise.resolve();
      blocked(r);
      expect(r.clearTurnTimer).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledExactlyOnceWith('partida', 'mesa');
      expect(error).toHaveBeenCalledExactlyOnceWith('[MesaRoom] No se pudo registrar la alerta del reparto interrumpido.');
    } finally {
      error.mockRestore();
    }
  });
});
