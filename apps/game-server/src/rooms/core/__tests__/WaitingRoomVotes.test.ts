import { describe, it, expect } from 'vitest';
import { resolveRechargeWaitVote, resolveSpectatorVote, type RechargeWaitBallot } from '../WaitingRoomVotes';

const ballot = (voterId: string, choice: 'wait' | 'no_wait', at: number, minutes?: 5 | 10 | 15): RechargeWaitBallot =>
  ({ voterId, choice, at, minutes });

describe('resolveRechargeWaitVote', () => {
  const eligible = ['p1', 'p2', 'p4'];

  it('una opción desconocida no consume el primer voto válido del jugador', () => {
    const invalid = {...ballot('p1','wait',1,15),choice:'quizá'} as unknown as RechargeWaitBallot;
    expect(resolveRechargeWaitVote(eligible, [invalid,ballot('p1','wait',2,5)])).toEqual({decision:'wait',minutes:5});
  });

  it('gana esperar por mayoría y usa el tiempo del primero que votó esperar', () => {
    expect(resolveRechargeWaitVote(eligible, [
      ballot('p2', 'wait', 20, 5), ballot('p1', 'wait', 10, 15), ballot('p4', 'no_wait', 30),
    ])).toEqual({ decision: 'wait', minutes: 15 });
  });

  it('gana no esperar por mayoría', () => {
    expect(resolveRechargeWaitVote(eligible, [
      ballot('p1', 'wait', 10, 10), ballot('p2', 'no_wait', 20), ballot('p4', 'no_wait', 30),
    ])).toEqual({ decision: 'no_wait' });
  });

  it('en empate gana no esperar', () => {
    expect(resolveRechargeWaitVote(['p1', 'p2'], [ballot('p1', 'wait', 1, 10), ballot('p2', 'no_wait', 2)]))
      .toEqual({ decision: 'no_wait' });
  });

  it('quien no vota no cuenta: 1 contra 1 es empate', () => {
    expect(resolveRechargeWaitVote(eligible, [ballot('p1', 'wait', 1, 5), ballot('p2', 'no_wait', 2)]))
      .toEqual({ decision: 'no_wait' });
  });

  it('un solo voto de esperar sin oposición gana esperar', () => {
    expect(resolveRechargeWaitVote(eligible, [ballot('p4', 'wait', 1, 10)])).toEqual({ decision: 'wait', minutes: 10 });
  });

  it('si nadie vota no se espera', () => {
    expect(resolveRechargeWaitVote(eligible, [])).toEqual({ decision: 'no_wait' });
  });

  it('ignora votos de no elegibles, duplicados posteriores y tiempos inválidos', () => {
    expect(resolveRechargeWaitVote(eligible, [
      ballot('p3', 'wait', 1, 15), // el propio jugador sin saldo no vota
      ballot('p1', 'no_wait', 2),
      ballot('p1', 'wait', 3, 15), // segundo voto del mismo jugador: se ignora
      { voterId: 'p2', choice: 'wait', at: 4, minutes: 7 as never }, // tiempo no permitido
    ])).toEqual({ decision: 'no_wait' });
  });
});

describe('resolveSpectatorVote', () => {
  const eligible = ['p1', 'p2', 'p4'];

  it('aprueba solo con unanimidad de los elegibles', () => {
    expect(resolveSpectatorVote(eligible, new Map([['p1', true], ['p2', true], ['p4', true]]), false)).toBe('approved');
  });

  it('un rechazo basta para rechazar sin esperar al resto', () => {
    expect(resolveSpectatorVote(eligible, new Map([['p1', false]]), false)).toBe('rejected');
  });

  it('mientras falten votos sigue pendiente', () => {
    expect(resolveSpectatorVote(eligible, new Map([['p1', true]]), false)).toBe('pending');
  });

  it('al vencer el plazo, no votar cuenta como rechazo', () => {
    expect(resolveSpectatorVote(eligible, new Map([['p1', true], ['p2', true]]), true)).toBe('rejected');
  });

  it('sin jugadores elegibles no puede aprobarse', () => {
    expect(resolveSpectatorVote([], new Map(), false)).toBe('rejected');
  });
});
