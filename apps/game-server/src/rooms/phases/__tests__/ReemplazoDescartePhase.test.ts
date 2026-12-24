import { describe, expect, it, vi } from 'vitest';
import { Player } from '../../../schemas/GameState';
import { reemplazoDescartePhase } from '../ReemplazoDescartePhase';
import { transferDealParticipant } from '../../core/DealParticipants';

vi.mock('../../../services/AlertService', () => ({
  AlertService: { recoveryManualReview: vi.fn().mockResolvedValue(undefined) },
}));

type PhaseRoom = Parameters<typeof reemplazoDescartePhase.enter>[0];

interface IntervalHandle {
  clear: ReturnType<typeof vi.fn>;
}

interface TestRoom {
  state: {
    phase: string;
    activeManoId: string;
    players: Map<string, Player>;
  };
  seatOrder: string[];
  deck: string[];
  clock: {
    setInterval: ReturnType<typeof vi.fn>;
  };
  setPlayerCards: ReturnType<typeof vi.fn>;
  startPhaseRevealBottomCard: ReturnType<typeof vi.fn>;
  intervalHandle: IntervalHandle;
  intervalTick?: () => void;
  financialReviewLocked: boolean;
  clearTurnTimer: ReturnType<typeof vi.fn>;
}

function makePlayer(id: string, pendingDiscardCards: string[], cards = '') {
  const p = new Player();
  p.id = id;
  p.connected = true;
  p.isFolded = false;
  p.cards = cards;
  p.pendingDiscardCards = pendingDiscardCards;
  return p;
}

function room(players: Map<string, Player>, deck: string[] = ['7-O']): TestRoom {
  const intervalHandle = { clear: vi.fn() };
  const r: TestRoom = {
    state: {
      phase: 'DESCARTE',
      activeManoId: 'p1',
      players,
    },
    seatOrder: Array.from(players.keys()),
    deck,
    clock: {
      setInterval: vi.fn((tick: () => void) => {
        r.intervalTick = tick;
        return intervalHandle;
      }),
    },
    setPlayerCards: vi.fn((sessionId: string, cards: string) => {
      const player = players.get(sessionId);
      if (player) player.cards = cards;
    }),
    startPhaseRevealBottomCard: vi.fn(),
    intervalHandle,
    financialReviewLocked: false,
    clearTurnTimer: vi.fn(),
  };

  return r;
}

function enter(r: TestRoom) {
  reemplazoDescartePhase.enter(r as unknown as PhaseRoom);
}

describe('ReemplazoDescartePhase', () => {
  it.each(['financialReviewLocked','recoveryLocked'])('con %s no mueve cartas ni programa reemplazos', lock => {
    const actor = makePlayer('p1',['01-C'],'02-O,03-O,04-O');
    const table = Object.assign(room(new Map([['p1',actor]])),{[lock]:true});
    reemplazoDescartePhase.enter(table as unknown as PhaseRoom);
    expect(table.state.phase).toBe('DESCARTE');
    expect(table.deck).toEqual(['7-O']);
    expect(actor.pendingDiscardCards).toEqual(['01-C']);
    expect(table.clock.setInterval).not.toHaveBeenCalled();
    expect(table.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });
  it('un naipe globalmente corto bloquea antes de entregar la primera carta', () => {
    const mano = makePlayer('p1', ['4-O'], '1-O,2-O,3-O');
    const next = makePlayer('p2', ['4-C'], '1-C,2-C,3-C');
    const r = room(new Map([['p1', mano], ['p2', next]]), ['4-O']);
    enter(r);
    r.intervalTick?.();
    expect(r.financialReviewLocked).toBe(true);
    expect(r.deck).toEqual(['4-O']);
    expect(mano.pendingDiscardCards).toEqual(['4-O']);
    expect(next.pendingDiscardCards).toEqual(['4-C']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('si falta una carta entre ticks, conserva el pendiente y no revela el fondo', () => {
    const mano = makePlayer('p1', ['3-O', '4-O'], '1-O,2-O');
    const r = room(new Map([['p1', mano]]), ['3-O', '4-O']);
    enter(r);
    r.intervalTick!();
    r.deck.length = 0;
    r.intervalTick!(); r.intervalTick!();
    expect(r.financialReviewLocked).toBe(true);
    expect(mano.cards).toBe('1-O,2-O,3-O');
    expect(mano.pendingDiscardCards).toEqual(['4-O']);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('no da por completa una mano si el pendiente y las cartas no suman cuatro', () => {
    const mano = makePlayer('p1', ['4-O'], '1-O,2-O');
    const r = room(new Map([['p1', mano]]), ['4-O']);
    enter(r);
    r.intervalTick?.();
    expect(r.financialReviewLocked).toBe(true);
    expect(r.deck).toEqual(['4-O']);
    expect(mano.pendingDiscardCards).toEqual(['4-O']);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('no revela el fondo si una mano activa tiene tres cartas y perdió su pendiente', () => {
    const active = makePlayer('p1', [], '1-O,2-O,3-O');
    const r = room(new Map([['p1', active]]), ['4-O']);
    enter(r);
    expect(r.financialReviewLocked).toBe(true);
    expect(r.deck).toEqual(['4-O']);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('una incorporación distinta con el mismo userId no hereda las reposiciones', () => {
    const original = makePlayer('p1', ['4-O'], '1-O,2-O,3-O');
    original.supabaseUserId = 'same-user';
    const players = new Map([['p1', original]]);
    const r = room(players, ['4-O']);
    enter(r);
    const unverified = makePlayer('p2', ['4-O'], '1-O,2-O,3-O');
    unverified.supabaseUserId = 'same-user';
    players.delete('p1');
    players.set('p2', unverified);
    r.seatOrder[0] = 'p2';
    r.intervalTick!();
    expect(r.financialReviewLocked).toBe(true);
    expect(r.deck).toEqual(['4-O']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
  });

  it('ignora intervalo anterior si comienza una nueva generación en la misma fase', () => {
    const player = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    const r = room(new Map([['p1', player]]), ['7-O']);
    enter(r);
    const oldTick = r.intervalTick!;
    enter(r);
    const newTick = r.intervalTick!;
    oldTick();
    expect(r.deck).toEqual(['7-O']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    newTick();
    expect(player.cards).toBe('1-O,2-O,3-O,7-O');
  });
  it.each(['financialReviewLocked', 'recoveryLocked', 'fase'])('no modifica ni avanza tras bloqueo o cambio de %s', (caso) => {
    const player = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    const r = room(new Map([['p1', player]]), ['7-O']);
    enter(r);
    if (caso === 'fase') r.state.phase = 'LOBBY';
    else Object.assign(r, { [caso]: true });
    r.intervalTick!();
    expect(r.deck).toEqual(['7-O']);
    expect(player.pendingDiscardCards).toEqual(['old-card']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('detiene el intervalo ante bloqueo financiero sin finalizar la fase', () => {
    const player = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    const r = room(new Map([['p1', player]]), ['7-O']);
    enter(r);
    Object.assign(r, { financialReviewLocked: true });
    r.intervalTick!(); r.intervalTick!();
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.deck).toEqual(['7-O']);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('espera al jugador desconectado en gracia y reparte tras reconectar', () => {
    const player = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    player.supabaseUserId = 'u1';
    player.connected = false;
    const players = new Map([['p1', player]]);
    const r = room(players, ['7-O']);
    enter(r);
    expect(r.intervalTick).toBeDefined();
    r.intervalTick!();
    expect(r.deck).toEqual(['7-O']);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
    const replacement = makePlayer('p3', ['old-card'], '1-O,2-O,3-O');
    replacement.supabaseUserId = 'u1';
    transferDealParticipant(r as unknown as PhaseRoom, player, replacement);
    players.delete('p1'); players.set('p3', replacement); r.seatOrder[0] = 'p3';
    r.intervalTick!();
    expect(replacement.cards).toBe('1-O,2-O,3-O,7-O');
    expect(r.startPhaseRevealBottomCard).toHaveBeenCalledTimes(1);
  });

  it('al vencer la gracia bloquea sin consumir carta ni completar la fase', () => {
    const player = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    player.supabaseUserId = 'u1'; player.connected = false;
    const players = new Map([['p1', player]]);
    const r = room(players, ['7-O']);
    enter(r);
    r.intervalTick!();
    players.delete('p1'); r.seatOrder = [];
    r.intervalTick!();
    r.intervalTick!();
    expect(r.deck).toEqual(['7-O']);
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('no entrega cartas a una identidad anónima distinta con el mismo deviceId', () => {
    const original = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    original.deviceId = 'device';
    const players = new Map([['p1', original]]);
    const r = room(players, ['7-O']);
    enter(r);
    players.delete('p1');
    const attacker = makePlayer('p3', ['old-card'], '1-O,2-O,3-O');
    attacker.deviceId = 'device';
    players.set('p3', attacker); r.seatOrder[0] = 'p3';
    r.intervalTick!();
    expect(r.deck).toEqual(['7-O']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
  });

  it('entrega el reemplazo a la sesión vigente tras reconexión entre ticks', () => {
    const original = makePlayer('p1', ['a', 'b'], '1-O,2-O');
    original.supabaseUserId = 'user-1';
    const players = new Map([['p1', original]]);
    const r = room(players, ['7-O', '6-O']);
    enter(r);
    r.intervalTick!();
    const replacement = makePlayer('p3', [...original.pendingDiscardCards], original.cards);
    replacement.supabaseUserId = 'user-1';
    transferDealParticipant(r as unknown as PhaseRoom, original, replacement);
    players.delete('p1');
    players.set('p3', replacement);
    r.seatOrder[0] = 'p3';
    r.intervalTick!();
    expect(replacement.cards).toBe('1-O,2-O,7-O,6-O');
    expect(replacement.pendingDiscardCards).toEqual([]);
    expect(r.deck).toEqual([]);
  });

  it('pausa para revisión sin extraer carta si el jugador fue retirado', () => {
    const original = makePlayer('p1', ['a'], '1-O,2-O,3-O');
    original.supabaseUserId = 'user-1';
    const players = new Map([['p1', original]]);
    const r = room(players, ['7-O']);
    enter(r);
    players.delete('p1');
    r.seatOrder = [];
    r.intervalTick!();
    expect(r.deck).toEqual(['7-O']);
    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.intervalHandle.clear).toHaveBeenCalled();
    expect((r as unknown as { financialReviewLocked: boolean }).financialReviewLocked).toBe(true);
    expect(r.startPhaseRevealBottomCard).not.toHaveBeenCalled();
  });

  it('protege el intervalo si vuelve a ejecutarse después de completar el reparto', () => {
    const players = new Map([['p1', makePlayer('p1', ['old-card'], '1-O,2-O,3-O')]]);
    const r = room(players, ['7-O']);

    enter(r);
    r.intervalTick!();
    r.intervalTick!();

    expect(r.setPlayerCards).toHaveBeenCalledWith('p1', '1-O,2-O,3-O,7-O');
    expect(players.get('p1')!.pendingDiscardCards).toEqual([]);
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.startPhaseRevealBottomCard).toHaveBeenCalledTimes(1);
  });

  it('salta un jugador si ya no tiene cartas pendientes al ejecutarse su tick', () => {
    const p1 = makePlayer('p1', ['old-card'], '1-O,2-O,3-O');
    const players = new Map([['p1', p1]]);
    const r = room(players, ['7-O']);

    enter(r);
    p1.cards += ',4-O';
    p1.pendingDiscardCards = [];
    r.intervalTick!();

    expect(r.setPlayerCards).not.toHaveBeenCalled();
    expect(r.intervalHandle.clear).toHaveBeenCalledTimes(1);
    expect(r.startPhaseRevealBottomCard).toHaveBeenCalledTimes(1);
  });
});
