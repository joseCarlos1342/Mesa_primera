import type { Player } from '../../schemas/GameState';

/** Beta 1. Los premios y las devoluciones no reponen el cupo de la mano. */
export const HAND_LIMIT_CENTS = 10_000_000;

export function remainingHandBudget(player: Player): number {
  const spent = player.handBetCents;
  return Number.isSafeInteger(spent) && spent >= 0 ? Math.max(0, HAND_LIMIT_CENTS - spent) : 0;
}

export function availableBet(player: Player): number {
  return Math.min(player.chips, remainingHandBudget(player));
}

/** Aplicar solo después del recibo. El llamador asigna el aporte al pozo que corresponde. */
export function commitBet(player: Player, cents: number): void {
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > availableBet(player)) {
    throw new RangeError('Apuesta fuera del presupuesto de la mano');
  }
  player.chips -= cents;
  player.handBetCents += cents;
  player.isAllIn = availableBet(player) === 0;
}
