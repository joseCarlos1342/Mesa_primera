import { describe, expect, it } from 'vitest';
import { Player } from '../../../schemas/GameState';
import { availableBet, commitBet, remainingHandBudget } from '../hand-budget';

describe('Presupuesto de la mano en Beta 1', () => {
  it('agotarlo conserva la billetera y no se repone al devolver un aporte o ganar el pique', () => {
    const player = Object.assign(new Player(), { chips: 3_200_000_000 });
    expect(player.handBetCents).toBe(0);
    commitBet(player, 500_000);
    expect(player.isAllIn).toBe(false);
    player.chips += 500_000;
    expect(availableBet(player)).toBe(9_500_000);
    commitBet(player, 9_500_000);
    expect(player.chips).toBe(3_190_500_000);
    expect(player.isAllIn).toBe(true);
    player.chips += 100_000;
    expect(remainingHandBudget(player)).toBe(0);
    expect(availableBet(player)).toBe(0);
  });

  it('respeta un saldo menor y no mezcla el pozo con el cupo', () => {
    const player = Object.assign(new Player(), { chips: 75_000, handBetCents: 9_900_000 });
    expect(availableBet(player)).toBe(75_000);
    commitBet(player, 75_000);
    expect(player.isAllIn).toBe(true);
    expect(remainingHandBudget(player)).toBe(25_000);
    expect(player.totalMainBet).toBe(0);
  });

  it.each([-1, 0, 0.25, Infinity, NaN, 100_001])('no contabiliza un importe inválido %s', amount => {
    const player = Object.assign(new Player(), { chips: 5_000_000, handBetCents: 9_900_000 });
    expect(() => commitBet(player, amount)).toThrow('Apuesta fuera del presupuesto de la mano');
    expect([player.chips, player.handBetCents]).toEqual([5_000_000, 9_900_000]);
  });
});

it.each([-1, 0.25, NaN, Infinity])('impide comprometer fichas si el gasto previo es %s', spent => {
  const player = Object.assign(new Player(), {chips:100,handBetCents:spent})
  expect(remainingHandBudget(player)).toBe(0)
  expect(() => commitBet(player,1)).toThrow(RangeError)
  expect(player.chips).toBe(100)
})
