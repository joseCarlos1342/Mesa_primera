import { describe, expect, it, vi } from 'vitest';
import { revealBottomCardPhase } from '../RevealBottomCardPhase';

type PhaseRoom = Parameters<typeof revealBottomCardPhase.enter>[0];

interface TestRoom {
  deck: string[];
  state: {
    phase: string;
    bottomCard: string;
  };
  clearTurnTimer: ReturnType<typeof vi.fn>;
  clock: {
    setTimeout: ReturnType<typeof vi.fn>;
  };
  startPhase5Guerra: ReturnType<typeof vi.fn>;
}

function room(deck: string[]): TestRoom {
  return {
    deck,
    state: {
      phase: 'COMPLETAR_DESCARTE',
      bottomCard: 'previous-bottom',
    },
    clearTurnTimer: vi.fn(),
    clock: {
      setTimeout: vi.fn((callback: () => void) => callback()),
    },
    startPhase5Guerra: vi.fn(),
  };
}

function enter(r: TestRoom) {
  revealBottomCardPhase.enter(r as unknown as PhaseRoom);
}

describe('RevealBottomCardPhase', () => {
  it('mantiene la carta inferior previa cuando el mazo está vacío y agenda guerra', () => {
    const r = room([]);

    enter(r);

    expect(r.clearTurnTimer).toHaveBeenCalledTimes(1);
    expect(r.state.phase).toBe('REVELAR_CARTA');
    expect(r.state.bottomCard).toBe('previous-bottom');
    expect(r.clock.setTimeout).toHaveBeenCalledWith(expect.any(Function), 3000);
    expect(r.startPhase5Guerra).toHaveBeenCalledTimes(1);
  });

  it.each(['LOBBY', 'financialReviewLocked', 'recoveryLocked'])('no inicia guerra si el reloj llega tras %s', (reason) => {
    const r = room(['1-O']);
    r.clock.setTimeout.mockImplementation(() => undefined);
    enter(r);
    const tick = r.clock.setTimeout.mock.calls[0][0] as () => void;
    if (reason === 'LOBBY') r.state.phase = 'LOBBY';
    else Object.assign(r, { [reason]: true });
    tick();
    expect(r.startPhase5Guerra).not.toHaveBeenCalled();
  });

  it('no extrae dos cartas por entrada repetida ni inicia dos veces por callback repetido', () => {
    const r = room(['1-O', '2-O']);
    r.clock.setTimeout.mockImplementation(() => undefined);
    enter(r); enter(r);
    const tick = r.clock.setTimeout.mock.calls[0][0] as () => void;
    expect(r.deck).toEqual(['2-O']);
    expect(r.state.bottomCard).toBe('1-O');
    tick(); tick();
    expect(r.clock.setTimeout).toHaveBeenCalledTimes(1);
    expect(r.startPhase5Guerra).toHaveBeenCalledTimes(1);
  });

  it('ignora la revelación de otra generación aunque la fase vuelva a coincidir', () => {
    const r = room(['1-O']);
    r.clock.setTimeout.mockImplementation(() => undefined);
    enter(r);
    const old = r.clock.setTimeout.mock.calls[0][0] as () => void;
    r.state.phase = 'COMPLETAR_DESCARTE';
    r.deck = ['2-O'];
    enter(r);
    const current = r.clock.setTimeout.mock.calls[1][0] as () => void;
    old();
    expect(r.startPhase5Guerra).not.toHaveBeenCalled();
    current();
    expect(r.startPhase5Guerra).toHaveBeenCalledTimes(1);
  });
});
