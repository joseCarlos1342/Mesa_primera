import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MesaRoom } from '../../MesaRoom';
import {
  handleDeclararJuego,
  handleDismissShowdown,
  handleShowMuck,
  handleDismissReveal,
  handleJuegoValidationResponse,
  handleLlevoJuego,
  handlePasoJuegoResponse,
} from '../ShowdownCommand';

vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    awardPot: vi.fn().mockResolvedValue(undefined),
  },
}));

function player(overrides: Record<string, any> = {}) {
  return {
    id: 'p1',
    nickname: 'P1',
    cards: '1O,2O,3O,4O',
    chips: 1000,
    handBetCents: 0,
    connected: true,
    isFolded: false,
    hasActed: false,
    passedWithJuego: false,
    revealedCards: '',
    supabaseUserId: 'user-1',
    ...overrides,
  };
}

function room(overrides: Record<string, any> = {}) {
  const players = new Map<string, any>();
  players.set('p1', player());
  players.set('p2', player({ id: 'p2', nickname: 'P2', cards: '5O,6O,7O,10O' }));

  return {
    state: {
      phase: 'DESCARTE',
      turnPlayerId: 'p1',
      activeManoId: 'p1',
      pot: 0,
      piquePot: 1000,
      minPique: 200,
      lastAction: '',
      players,
    },
    deck: [] as string[],
    seatOrder: ['p1', 'p2'],
    currentGameId: 'game-1',
    clearTurnTimer: vi.fn(),
    clearShowdownAutoTimer: vi.fn(),
    pendingPiqueWinnerIds: [] as string[],
    forcedShowdownRevealWinnerId: '',
    spectators: new Set<string>(),
    awardPot: vi.fn(),
    lockForFinancialReview: vi.fn(),
    lockForUnpayablePot: vi.fn(),
    endHandEarlyAfterFoldOut: vi.fn(),
    advanceTurnDeclarar: vi.fn(),
    startTurnTimer: vi.fn(),
    getRngState: vi.fn(() => 'rng-state'),
    recordEvent: vi.fn(),
    broadcast: vi.fn(),
    setPlayerCards: vi.fn((id: string, cards: string) => {
      players.get(id).cards = cards;
    }),
    collectPlayerCards: vi.fn(),
    attemptManoRotation: vi.fn(),
    transferMano: vi.fn(),
    advanceTurnPhaseDescarte: vi.fn(),
    advanceTurnPhase2: vi.fn(),
    advanceTurnBetting: vi.fn(),
    finishApuesta4WithoutOpponents: vi.fn(),
    getNextPhaseCallback: vi.fn((phase: string) => `callback:${phase}`),
    cleanupRound: vi.fn(),
    clock: {
      setTimeout: vi.fn((callback: () => void) => callback()),
    },
    juegoValidationCallerId: '',
    juegoValidationEffectiveBet: 0,
    juegoValidationPendingIds: new Set<string>(),
    juegoValidationPlayersWithJuego: [] as string[],
    juegoValidationResponses: new Map<string, any>(),
    pendingPiqueWinnerId: '',
    pendingLlevoJuegoPlayerId: '',
    pendingPasoJuegoPlayerId: '',
    pendingPasoJuegoPhase: '',
    phaseBeforePiqueReveal: '',
    resolveJuegoValidation: vi.fn(),
    ...overrides,
  };
}

function client(sessionId = 'p1') {
  return { sessionId, send: vi.fn() } as any;
}

describe('ShowdownCommand branch behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it.each(['SHOWDOWN','PIQUE_REVEAL'])('impide que un espectador o un asiento en espera cierre %s', phase => {
    const r = room();
    r.state.phase = phase;
    const dismiss = phase === 'SHOWDOWN' ? handleDismissShowdown : handleDismissReveal;
    const ctx = r as unknown as MesaRoom;
    r.spectators.add('p1');
    r.state.players.get('p2').isWaiting = true;
    for (const id of ['p1','p2','sin-asiento']) dismiss(ctx, client(id));
    expect(r.clearTurnTimer).not.toHaveBeenCalled();
    expect(r.state.phase).toBe(phase);
    expect(r.awardPot).not.toHaveBeenCalled();
    expect(r.advanceTurnPhase2).not.toHaveBeenCalled();
    r.spectators.clear();
    dismiss(ctx, client());
    expect(r.clearTurnTimer).toHaveBeenCalledTimes(1);
  });

  it.each([[300,0],[0,500],[0,0]])('una muestra sin ganador verificable protege el principal %i y el pique %i', (pot, piquePot) => {
    const r = room();
    Object.assign(r.state,{phase:'SHOWDOWN',pot,piquePot});
    r.forcedShowdownRevealWinnerId = 'ausente';
    handleDismissShowdown(r as unknown as MesaRoom);
    expect(r.awardPot).not.toHaveBeenCalled();
    expect(r.lockForFinancialReview).toHaveBeenCalledTimes(pot || piquePot ? 1 : 0);
    expect(r.endHandEarlyAfterFoldOut).toHaveBeenCalledTimes(pot || piquePot ? 0 : 1);
    expect(r.state).toMatchObject({pot,piquePot});
  });

  it('solo el ganador conectado decide la muestra y un mensaje inválido no consume el turno', () => {
    const r = room();
    const ctx = r as unknown as MesaRoom;
    Object.assign(r.state,{phase:'SHOWDOWN_WAIT',pot:300});
    const actor = r.state.players.get('p1');
    actor.connected = false;
    handleShowMuck(ctx,client(),{action:'hide'});
    actor.connected = true;
    handleShowMuck(ctx,client('p2'),{action:'show'});
    for (const message of [null,undefined,{},false,7,{action:'call'}]) {
      handleShowMuck(ctx,client(),message as Parameters<typeof handleShowMuck>[2]);
    }
    expect(r.clearTurnTimer).not.toHaveBeenCalled();
    expect(r.awardPot).not.toHaveBeenCalled();
    expect(actor.revealedCards).toBe('');
    expect(r.state.phase).toBe('SHOWDOWN_WAIT');
    handleShowMuck(ctx,client(),{action:'show'});
    expect(actor.revealedCards).toBe(actor.cards);
    expect(r.state.phase).toBe('SHOWDOWN');
    expect(r.forcedShowdownRevealWinnerId).toBe('p1');
    handleDismissShowdown(ctx);
    expect(r.awardPot).toHaveBeenCalledExactlyOnceWith('p1');
    expect(actor.revealedCards).toBe('');
  });

  it.each([{connected:false},{isWaiting:true},{isFolded:true},{hasActed:true}])(
    'no admite otra declaración de un asiento no habilitado %j', flags => {
      const r = room();
      r.state.phase = 'DECLARAR_JUEGO';
      Object.assign(r.state.players.get('p1'),flags);
      handleDeclararJuego(r as unknown as MesaRoom,client(),{tiene:true});
      expect(r.clearTurnTimer).not.toHaveBeenCalled();
      expect(r.recordEvent).not.toHaveBeenCalled();
      expect(r.advanceTurnDeclarar).not.toHaveBeenCalled();
    },
  );

  it('si desaparece quien pidió la validación, conserva la apuesta de los demás', () => {
    const r = room();
    Object.assign(r.state,{phase:'PIQUE_REVEAL',pot:1200});
    r.juegoValidationCallerId = 'ausente';
    handleDismissReveal(r as unknown as MesaRoom);
    expect(r.state.phase).toBe('APUESTA_4_CARTAS');
    expect(r.state.pot).toBe(1200);
    expect(r.advanceTurnBetting).toHaveBeenCalledExactlyOnceWith(undefined, 'callback:APUESTA_4_CARTAS');
    expect(r.finishApuesta4WithoutOpponents).not.toHaveBeenCalled();
  });

  it.each([0,200])('sin titular para Llevo Juego solo continúa si no hay pique (%i)', piquePot => {
    const r = room();
    Object.assign(r.state,{phase:'PIQUE_REVEAL',piquePot});
    r.pendingLlevoJuegoPlayerId = 'ausente';
    handleDismissReveal(r as unknown as MesaRoom);
    expect(r.lockForUnpayablePot).toHaveBeenCalledTimes(piquePot ? 1 : 0);
    expect(r.pendingLlevoJuegoPlayerId).toBe(piquePot ? 'ausente' : '');
    expect(r.state.phase).toBe(piquePot ? 'PIQUE_REVEAL' : 'DESCARTE');
    expect(r.advanceTurnPhaseDescarte).toHaveBeenCalledTimes(piquePot ? 0 : 1);
    expect(r.state.piquePot).toBe(piquePot);
  });

  it('la Mano que pasa con Chivo sin haber aportado cede el turno sin revelar sus cartas', () => {
    const r = room();
    const ctx = r as unknown as MesaRoom;
    const actor = r.state.players.get('p1');
    Object.assign(actor,{cards:'01-O,06-O,07-O,03-C',totalMainBet:0});
    r.state.phase = r.pendingPasoJuegoPhase = 'APUESTA_4_CARTAS';
    r.pendingPasoJuegoPlayerId = 'p1';
    handlePasoJuegoResponse(ctx,client(),{});
    expect(r.clearTurnTimer).not.toHaveBeenCalled();
    expect(r.pendingPasoJuegoPlayerId).toBe('p1');
    handlePasoJuegoResponse(ctx,client(),{llevaJuego:false});
    expect(actor).toMatchObject({isFolded:true,declinedApuesta4Bet:true,revealedCards:'',cards:'01-O,06-O,07-O,03-C'});
    expect(r.transferMano).toHaveBeenCalledTimes(1);
    expect(r.state.lastAction).not.toMatch(/chivo|01-O/i);
    expect(r.broadcast).not.toHaveBeenCalled();
    expect(r.advanceTurnBetting).toHaveBeenCalledTimes(1);
  });

  it('la validación conserva el voto pendiente ante mensajes nulos y acciones desconocidas', () => {
    const r = room();
    r.state.phase = 'JUEGO_VALIDACION';
    r.juegoValidationPendingIds.add('p1');
    for (const message of [null,undefined,{},0,'call',{action:'fold'}]) {
      handleJuegoValidationResponse(r as unknown as MesaRoom,client(),message as Parameters<typeof handleJuegoValidationResponse>[2]);
    }
    expect(r.juegoValidationPendingIds.has('p1')).toBe(true);
    expect(r.juegoValidationResponses.size).toBe(0);
    expect(r.resolveJuegoValidation).not.toHaveBeenCalled();
  });

  it('dismiss-reveal returns caller with juego to APUESTA_4_CARTAS when multiple players remain', () => {
    const r = room({
      state: { ...room().state, phase: 'PIQUE_REVEAL', pot: 1000 },
      juegoValidationCallerId: 'p1',
      juegoValidationEffectiveBet: 500,
      pendingPiqueWinnerId: 'p1',
    });
    r.state.players.get('p1').revealedCards = '1O,2O,3O,4O';

    handleDismissReveal(r as any, client());

    expect(r.juegoValidationCallerId).toBe('');
    expect(r.juegoValidationEffectiveBet).toBe(0);
    expect(r.pendingPiqueWinnerId).toBe('');
    expect(r.state.players.get('p1').revealedCards).toBe('');
    expect(r.state.phase).toBe('APUESTA_4_CARTAS');
    expect(r.advanceTurnBetting).toHaveBeenCalledWith(undefined, 'callback:APUESTA_4_CARTAS');
  });

  it('dismiss-reveal delegates the payout for the only remaining caller', () => {
    const r = room({ state: { ...room().state, phase: 'PIQUE_REVEAL', pot: 1200 } });
    r.juegoValidationCallerId = 'p1';
    r.state.players.get('p2').isFolded = true;

    handleDismissReveal(r as any, client());

    expect(r.finishApuesta4WithoutOpponents).toHaveBeenCalledWith([r.state.players.get('p1')], 'refund-caller-solo');
    expect(r.state.players.get('p1').chips).toBe(1000);
    expect(r.state.pot).toBe(1200);
    expect(r.cleanupRound).not.toHaveBeenCalled();
  });

  it('rechazar Llevo Juego sin haber pasado con juego conserva el vencimiento del turno', () => {
    const r = room();
    handleLlevoJuego(r as unknown as MesaRoom, client());
    expect(r.clearTurnTimer).not.toHaveBeenCalled();
    expect(r.state.phase).toBe('DESCARTE');
    expect(r.recordEvent).not.toHaveBeenCalled();
    expect(r.broadcast).not.toHaveBeenCalled();
    expect(r.state.players.get('p1').revealedCards).toBe('');
  });

  it('llevo-juego in DESCARTE reveals cards, moves to PIQUE_REVEAL and arms backup turn timer (H9)', () => {
    const r = room();
    r.state.players.get('p1').passedWithJuego = true;

    handleLlevoJuego(r as any, client('p1'));

    expect(r.state.players.get('p1').hasActed).toBe(true);
    expect(r.state.players.get('p1').revealedCards).toBe('1O,2O,3O,4O');
    expect(r.pendingLlevoJuegoPlayerId).toBe('p1');
    expect(r.phaseBeforePiqueReveal).toBe('DESCARTE');
    expect(r.state.phase).toBe('PIQUE_REVEAL');
    expect(r.startTurnTimer).toHaveBeenCalledTimes(1);
    expect(r.broadcast).toHaveBeenCalledWith('pique-fold-reveal', {
      playerId: 'p1',
      llevaJuego: true,
      cards: '1O,2O,3O,4O',
    });
  });

  it('paso-juego-response in GUERRA/CANTICOS with juego enters PIQUE_REVEAL and arms backup turn timer (H9)', () => {
    for (const phase of ['GUERRA', 'CANTICOS'] as const) {
      const r = room({ state: { ...room().state, phase, turnPlayerId: 'p1' } });
      r.state.players.get('p1').cards = '1-O,2-O,3-O,4-O';
      r.pendingPasoJuegoPlayerId = 'p1';
      r.pendingPasoJuegoPhase = phase;

      handlePasoJuegoResponse(r as any, client('p1'), { llevaJuego: true });

      expect(r.state.phase).toBe('PIQUE_REVEAL');
      expect(r.pendingLlevoJuegoPlayerId).toBe('p1');
      expect(r.phaseBeforePiqueReveal).toBe(phase);
      expect(r.startTurnTimer).toHaveBeenCalledTimes(1);
      expect(r.broadcast).toHaveBeenCalledWith('pique-fold-reveal', {
        playerId: 'p1',
        llevaJuego: true,
        cards: '1-O,2-O,3-O,4-O',
      });
    }
  });

  it('paso-juego-response folds and advances betting when server detects no juego', () => {
    const r = room({ state: { ...room().state, phase: 'APUESTA_4_CARTAS', activeManoId: 'p1' } });
    r.state.players.get('p1').cards = '1-O,2-O,3-C,4-C';
    r.pendingPasoJuegoPlayerId = 'p1';
    r.pendingPasoJuegoPhase = 'APUESTA_4_CARTAS';

    handlePasoJuegoResponse(r as any, client('p1'), { llevaJuego: true });

    expect(r.pendingPasoJuegoPlayerId).toBe('');
    expect(r.pendingPasoJuegoPhase).toBe('');
    expect(r.state.players.get('p1').isFolded).toBe(true);
    expect(r.collectPlayerCards).toHaveBeenCalledWith('p1', false);
    expect(r.transferMano).toHaveBeenCalled();
    expect(r.advanceTurnBetting).toHaveBeenCalledWith(undefined, 'callback:APUESTA_4_CARTAS');
    expect(r.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ serverOverride: true, action: 'no-llevo-juego' }));
  });

  it('juego-validation-response ignores invalid claims and resolves when all pending players respond', () => {
    const r = room({ state: { ...room().state, phase: 'JUEGO_VALIDACION' } });
    r.juegoValidationPendingIds = new Set(['p1']);
    r.juegoValidationPlayersWithJuego = ['p1'];

    handleJuegoValidationResponse(r as any, client('p2'), { action: 'pass' });
    handleJuegoValidationResponse(r as any, client('p1'), { action: 'call', amount: 100 });
    expect(r.juegoValidationPendingIds.has('p1')).toBe(true);

    handleJuegoValidationResponse(r as any, client('p1'), { action: 'claim-juego' });

    expect(r.juegoValidationResponses.get('p1')).toEqual({ action: 'claim-juego', amount: undefined, userId: 'user-1' });
    expect(r.juegoValidationPendingIds.size).toBe(0);
    expect(r.resolveJuegoValidation).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'p1' })]),
      [expect.objectContaining({ id: 'p1' })],
    );
  });
});
