import { describe, it, expect } from 'vitest';
import { evaluateHand, compareHands, HandEvaluation, evaluateHandWithManoBonus, resolveHandWinners, splitAmount } from '../combinations';

it('sin candidatos no existe un ganador ni siquiera por la ventaja de la Mano', () => {
  expect(resolveHandWinners([], 'p1')).toEqual([]);
});

it('los palos por nombre y los códigos cortos conservan la misma puntuación', () => {
  expect(evaluateHand('1-Oros,6-Oros,7-Oros,2-Copas')).toEqual({type:'CHIVO',points:55});
  expect(evaluateHand('1-Oros,6-Oros,7-Oros,2-Copas')).toEqual(evaluateHand('1-O,6-O,7-O,2-C'));
});

it('un rango sin valor en la tabla no aporta puntos al palo ni a la suma de Primera', () => {
  expect(evaluateHand('8-O,6-O')).toEqual({type:'NINGUNA',points:18});
  expect(evaluateHand('8-O,1-C,2-E,7-B')).toEqual({type:'PRIMERA',points:49});
});

describe('Combinations & Hand Evaluation', () => {
  it.each([
    { rank: 1, points: 16 }, { rank: 2, points: 12 }, { rank: 3, points: 13 },
    { rank: 4, points: 14 }, { rank: 5, points: 15 }, { rank: 6, points: 18 },
    { rank: 7, points: 21 },
  ])('valora el rango $rank en $points en cada palo', ({ rank, points }) => {
    for (const suit of ['O', 'C', 'E', 'B']) {
      expect(evaluateHand(`${rank}-${suit}`)).toEqual({ type: 'NINGUNA', points });
    }
  });

  it.each([
    { cards: '1-O,7-B', type: 'NINGUNA', points: 21 },
    { cards: '1-O,7-O,2-B,6-B', type: 'NINGUNA', points: 37 },
    { cards: '7-O,7-C,7-E,7-B', type: 'PRIMERA', points: 84 },
    { cards: '1-O,6-O,7-O,7-B', type: 'CHIVO', points: 55 },
    { cards: '1-O,6-O,7-O,2-O', type: 'SEGUNDA', points: 67 },
  ])('evalúa $cards como $type de $points', ({ cards, type, points }) => {
    expect(evaluateHand(cards)).toEqual({ type, points });
  });

  it('la categoría prima sobre los puntos, incluso con bono de Mano', () => {
    const primera = evaluateHandWithManoBonus('7-O,7-C,5-E,7-B', true);
    const chivo = evaluateHand('1-E,6-E,7-E,1-B');
    expect(primera).toEqual({ type: 'PRIMERA', points: 79 });
    expect(chivo.points).toBe(55);
    expect(compareHands(chivo, primera)).toBeGreaterThan(0);
  });

  it('identificats NINGUNA for empty or insufficient cards', () => {
    expect(evaluateHand('').type).toBe('NINGUNA');
    expect(evaluateHand('1-O,7-C').type).toBe('NINGUNA');
  });

  it('identifies SEGUNDA correctly (4 cards same suit)', () => {
    // 1 de Oros, 3 de Oros, 6 de Oros, 7 de Oros
    const result = evaluateHand('1-O,3-O,6-O,7-O');
    expect(result.type).toBe('SEGUNDA');
    expect(result.points).toBeGreaterThan(0);
  });

  it('identifies CHIVO correctly (As, 6, 7 of same suit)', () => {
    // As de Copas, 6 de Copas, 7 de Copas, and any other card
    const result = evaluateHand('1-C,6-C,7-C,4-E');
    expect(result.type).toBe('CHIVO');
  });

  it('identifies PRIMERA correctly (4 cards of different suits)', () => {
    // 1 de Oros, 2 de Copas, 3 de Espadas, 4 de Bastos
    const result = evaluateHand('1-O,2-C,3-E,4-B');
    expect(result.type).toBe('PRIMERA');
  });

  it('identifies NINGUNA correctly (4 cards, no special combo)', () => {
    // 1 de Oros, 2 de Oros, 3 de Espadas, 4 de Bastos
    // Not 4 different suits (2 Oros), not all same (Segunda), no As+6+7 of same suit (Chivo)
    const result = evaluateHand('1-O,2-O,3-E,4-B');
    expect(result.type).toBe('NINGUNA');
  });

  describe('compareHands', () => {
    it('ranks SEGUNDA over CHIVO', () => {
      const segunda = evaluateHand('1-O,3-O,6-O,7-O'); // SEGUNDA
      const chivo = evaluateHand('1-C,6-C,7-C,4-E');   // CHIVO
      expect(compareHands(segunda, chivo)).toBeGreaterThan(0); // segunda wins
    });

    it('ranks CHIVO over PRIMERA', () => {
      const chivo = evaluateHand('1-C,6-C,7-C,4-E');   // CHIVO
      const primera = evaluateHand('1-O,2-C,3-E,4-B'); // PRIMERA
      expect(compareHands(chivo, primera)).toBeGreaterThan(0); // chivo wins
    });

    it('ranks PRIMERA over NINGUNA', () => {
      const primera = evaluateHand('1-O,2-C,3-E,4-B'); // PRIMERA
      const ninguna = evaluateHand('1-O,2-O,3-E,4-B'); // NINGUNA
      expect(compareHands(primera, ninguna)).toBeGreaterThan(0); // primera wins
    });

    it('breaks ties by points if hand types are equal', () => {
      // Both Ninguna, but different points
      const handA = evaluateHand('7-O,6-O,5-E,1-B'); // Not Primera, 2 Oros
      const handB = evaluateHand('2-O,3-O,4-E,4-B'); // 12 + 13 + 14 + 14 = 53 points
      
      expect(handA.type).toBe('NINGUNA');
      expect(handB.type).toBe('NINGUNA');
      expect(compareHands(handA, handB)).toBeGreaterThan(0); // handA wins due to points
      expect(compareHands(handB, handA)).toBeLessThan(0); // handB loses
    });
  });

  describe('Sin juego / Points-based resolution with Mano bonus', () => {
    it.each([2, 3])('devuelve %i ganadores no Mano en el orden suministrado', tied => {
      const winners = ['O', 'C', 'E'].slice(0, tied).map(suit => Object.freeze({
        id: suit, cards: [1, 2, 3, 4].map(rank => `${rank}-${suit}`).join(','),
      }));
      const mano = Object.freeze({ id: 'mano', cards: '2-B,3-B,4-B,5-B' }); // 54 + 1 = 55
      const lowMano = Object.freeze({ ...mano, cards: '1-B,6-B,7-B,5-E' }); // categoría menor
      for (const order of [winners, winners.slice().reverse()]) {
        const table = Object.freeze([lowMano, ...order]);
        for (let i = 0; i < 2; i++) expect(resolveHandWinners(table, 'mano')).toEqual(order.map(p => p.id));
      }
      expect(resolveHandWinners([mano, ...winners], 'mano')).toEqual(['mano', ...winners.map(p => p.id)]);
      expect(evaluateHand(mano.cards)).toEqual({ type: 'SEGUNDA', points: 54 });
    });

    it('un punto no alcanza para empatar si la diferencia base es dos', () => {
      const players = [
        { id: 'mano', cards: '1-O,2-O,3-O,4-O' },
        { id: 'rival', cards: '1-C,2-C,4-C,5-C' },
      ];
      expect(resolveHandWinners(players, 'mano')).toEqual(['rival']);
    });

    it('La Mano wins a NINGUNA vs NINGUNA tie with +1 point bonus', () => {
      // Same NINGUNA hand — Mano should win with the +1 bonus
      const handA = evaluateHand('7-O,6-O,5-E,1-B'); // NINGUNA
      const handB = evaluateHand('7-C,6-C,5-B,1-E'); // NINGUNA — same points, different suits

      expect(handA.type).toBe('NINGUNA');
      expect(handB.type).toBe('NINGUNA');
      expect(handA.points).toBe(handB.points); // tied on points

      // Simulate Mano bonus for handA
      const handAWithBonus: HandEvaluation = { ...handA, points: handA.points + 1 };
      expect(compareHands(handAWithBonus, handB)).toBeGreaterThan(0); // Mano wins
    });

    it('higher NINGUNA points beat La Mano bonus', () => {
      // Player 2 has clearly more points than Mano even with +1
      const manoHand = evaluateHand('2-O,3-O,4-E,4-B'); // NINGUNA — lower points
      const otherHand = evaluateHand('7-O,6-O,5-E,1-B'); // NINGUNA — higher points

      expect(manoHand.type).toBe('NINGUNA');
      expect(otherHand.type).toBe('NINGUNA');

      const manoWithBonus: HandEvaluation = { ...manoHand, points: manoHand.points + 1 };
      expect(compareHands(otherHand, manoWithBonus)).toBeGreaterThan(0); // Other player wins
    });

    it('NINGUNA hands are comparable for sin-juego resolution', () => {
      // All three players have NINGUNA — ensure they can be sorted
      const hand1 = evaluateHand('1-O,2-O,3-E,4-B'); // NINGUNA
      const hand2 = evaluateHand('7-O,6-O,5-E,1-B'); // NINGUNA
      const hand3 = evaluateHand('5-C,4-C,3-O,2-E'); // NINGUNA

      expect(hand1.type).toBe('NINGUNA');
      expect(hand2.type).toBe('NINGUNA');
      expect(hand3.type).toBe('NINGUNA');

      // Should produce deterministic ordering
      const sorted = [hand1, hand2, hand3].sort((a, b) => compareHands(b, a));
      expect(sorted[0].points).toBeGreaterThanOrEqual(sorted[1].points);
      expect(sorted[1].points).toBeGreaterThanOrEqual(sorted[2].points);
    });

    it('returns both players when two non-Mano hands remain exactly tied', () => {
      const players = [
        { id: 'player-a', cards: '1-O,2-O,3-O,4-O' },
        { id: 'player-b', cards: '1-C,2-C,3-C,4-C' },
        { id: 'mano', cards: '1-E,6-E,7-E,2-B' },
      ];

      expect(resolveHandWinners(players, 'mano')).toEqual(['player-a', 'player-b']);
    });

    it('keeps a residual tie when La Mano reaches the rival after +1', () => {
      const players = [
        { id: 'mano', cards: '1-O,2-O,3-O,4-O' },
        { id: 'player-b', cards: '1-C,2-C,3-C,5-C' },
      ];

      expect(resolveHandWinners(players, 'mano')).toEqual(['mano', 'player-b']);
    });

    it('uses the Mano bonus to break an otherwise equal hand', () => {
      const players = [
        { id: 'mano', cards: '1-O,2-C,3-E,4-B' },
        { id: 'player-b', cards: '2-O,3-C,4-E,1-B' },
      ];

      expect(resolveHandWinners(players, 'mano')).toEqual(['mano']);
    });

    it('splits a pot evenly and assigns indivisible units deterministically', () => {
      expect(splitAmount(100, ['player-a', 'player-b', 'player-c'])).toEqual([
        { playerId: 'player-a', amount: 34 },
        { playerId: 'player-b', amount: 33 },
        { playerId: 'player-c', amount: 33 },
      ]);
    });
  });
});

describe('Reparto de importes en centésimas', () => {
  it.each([-1, 1.25, NaN, Infinity])('rechaza el importe inválido %s incluso sin ganadores', amount => {
    expect(() => splitAmount(amount, [])).toThrow('El importe a dividir debe ser un entero no negativo')
  })

  it('sin destinatarios no fabrica asientos y con cero conserva a todos los ganadores', () => {
    expect(splitAmount(8, [])).toEqual([])
    expect(splitAmount(0, ['b', 'a'])).toEqual([{playerId:'b', amount:0}, {playerId:'a', amount:0}])
  })
})
