/**
 * PotManager — cálculo puro de side pots para Mesa Primera.
 *
 * Extraído desde MesaRoom (Fase 1.2 del refactor). La función `calculateSidePots`
 * no depende del estado Colyseus ni de servicios de red: opera solamente sobre
 * el campo `totalMainBet` y el `id` de cada jugador.
 *
 * Algoritmo (idéntico al original):
 *  1. Ordenar jugadores por `totalMainBet` ascendente.
 *  2. Calcular niveles únicos de apuesta.
 *  3. Por cada nivel, generar un pot por la diferencia con el nivel previo
 *     multiplicado por la cantidad de jugadores que llegaron al menos a ese
 *     nivel; los elegibles a ese pot son justamente esos jugadores.
 */

import { splitAmount } from '../combinations';
import { MAX_LEDGER_ENTRY_CENTS } from './constants';

export interface SidePotPlayer {
  id: string;
  totalMainBet: number;
  /** false para contribuyentes retirados: pagan el pozo, pero no lo ganan. */
  eligible?: boolean;
}

export interface SidePot {
  amount: number;
  eligiblePlayerIds: string[];
}

/**
 * Comisión del 5 % sobre lo ganado (bruto menos lo que los ganadores aportaron
 * al pozo), redondeada una sola vez hacia arriba al peso (100 centavos).
 * `staked` debe ser el aporte exacto y verificable de los ganadores a ese pozo.
 */
export function planPotAwards(amount: number, winnerIds: readonly string[], seatOrder = winnerIds, staked = 0) {
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(staked) || staked < 0 || winnerIds.length === 0) return null;
  const orderedWinnerIds = winnerIds.length === 1 ? winnerIds : seatOrder.filter(id => winnerIds.includes(id));
  if (orderedWinnerIds.length !== winnerIds.length || new Set(orderedWinnerIds).size !== winnerIds.length) return null;
  // Un aporte mayor que el pozo es un dato inconsistente: fail-closed, no recortar en silencio.
  if (staked > amount) return null;
  const won = amount - staked;
  const rake = won > 0 ? Math.ceil(won / 2000) * 100 : 0;
  const net = amount - rake;
  // La RPC de premios solo acepta créditos positivos; no inventar un reparto
  // ni cobrar la comisión sola si alguno de los ganadores no tiene premio.
  if (net < orderedWinnerIds.length) return null;
  const fees = splitAmount(rake, orderedWinnerIds);
  const awards = splitAmount(net, orderedWinnerIds).map((share, index) => ({
    winnerId: share.playerId, potAmount: amount, payout: share.amount, rake: fees[index].amount,
  }));
  return awards.some(award => award.payout + award.rake > MAX_LEDGER_ENTRY_CENTS) ? null : awards;
}

/** Niveles de aporte distintos, en orden ascendente; define qué hay en cada pozo. */
export function contributionLevels(bets: readonly number[]): number[] {
  return [...new Set(bets.filter(bet => bet > 0))].sort((a, b) => a - b);
}

/** Aporte exacto de cada ganador a un pozo: ancho del nivel por número de ganadores. */
export function winnerStakeAtLevel(levels: readonly number[], index: number, winnerCount: number): number {
  const level = levels[index];
  if (level === undefined) return 0;
  return (level - (levels[index - 1] ?? 0)) * winnerCount;
}

/** En estas fases aún no se puede desprender del roster un aporte confirmado. */
export function mainDepartureRequiresReview(
  state: { phase: string; pot: number }, player: { totalMainBet: number }, mainPendingInShowdown = false,
): boolean {
  return state.pot > 0 && player.totalMainBet > 0
    && (['APUESTA_4_CARTAS', 'JUEGO_VALIDACION', 'PIQUE_REVEAL', 'REVELAR_CARTA', 'SHOWDOWN_WAIT'].includes(state.phase)
      || (state.phase === 'SHOWDOWN' && mainPendingInShowdown));
}

/**
 * Devuelve los side pots derivados de las apuestas totales (`totalMainBet`)
 * de los jugadores activos. La función es pura y no muta sus argumentos.
 */
export function calculateSidePots(activePlayers: ReadonlyArray<SidePotPlayer>): SidePot[] {
  const sorted = [...activePlayers].sort((a, b) => a.totalMainBet - b.totalMainBet);
  const sidePots: SidePot[] = [];
  let prevLevel = 0;

  // Get unique bet levels
  const levels = contributionLevels(sorted.map((p) => p.totalMainBet));

  for (const level of levels) {
    const contributors = sorted.filter((p) => p.totalMainBet >= level);
    const eligible = contributors.filter((p) => p.eligible !== false);
    const potAmount = (level - prevLevel) * contributors.length;
    if (potAmount > 0) {
      sidePots.push({
        amount: potAmount,
        eligiblePlayerIds: eligible.map((p) => p.id),
      });
    }
    prevLevel = level;
  }

  return sidePots;
}
