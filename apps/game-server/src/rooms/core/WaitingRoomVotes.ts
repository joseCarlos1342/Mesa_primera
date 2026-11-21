/**
 * Reglas de votación de la sala de espera (lógica pura, sin estado de sala).
 *
 * Espera por recarga en revisión: votan los jugadores activos. Gana la opción
 * con más votos; en empate gana "no esperar". Quien no vota no cuenta. El
 * tiempo de espera es el del primer voto "esperar" válido.
 *
 * Quedarse como espectador sin saldo: unanimidad de los activos; un rechazo
 * basta y, al vencer el plazo, no votar cuenta como rechazo.
 */

export const RECHARGE_WAIT_MINUTES = [5, 10, 15] as const;
export type RechargeWaitMinutes = typeof RECHARGE_WAIT_MINUTES[number];

export interface RechargeWaitBallot {
  voterId: string;
  choice: "wait" | "no_wait";
  /** Momento del voto según el reloj de la sala; decide quién votó primero. */
  at: number;
  minutes?: RechargeWaitMinutes;
}

export type RechargeWaitDecision = { decision: "wait"; minutes: RechargeWaitMinutes } | { decision: "no_wait" };

export function isRechargeWaitMinutes(value: unknown): value is RechargeWaitMinutes {
  return (RECHARGE_WAIT_MINUTES as readonly unknown[]).includes(value);
}

/** Primer voto válido de cada jugador elegible, en orden de llegada. */
function validBallots(eligibleVoterIds: readonly string[], ballots: readonly RechargeWaitBallot[]): RechargeWaitBallot[] {
  const eligible = new Set(eligibleVoterIds);
  const seen = new Set<string>();
  const result: RechargeWaitBallot[] = [];
  for (const ballot of [...ballots].sort((a, b) => a.at - b.at)) {
    if (!eligible.has(ballot.voterId) || seen.has(ballot.voterId)) continue;
    if (ballot.choice === "wait" && !isRechargeWaitMinutes(ballot.minutes)) continue;
    if (ballot.choice !== "wait" && ballot.choice !== "no_wait") continue;
    seen.add(ballot.voterId);
    result.push(ballot);
  }
  return result;
}

export function resolveRechargeWaitVote(
  eligibleVoterIds: readonly string[],
  ballots: readonly RechargeWaitBallot[],
): RechargeWaitDecision {
  const valid = validBallots(eligibleVoterIds, ballots);
  const waits = valid.filter((b) => b.choice === "wait");
  const noWaits = valid.length - waits.length;
  if (waits.length > noWaits) return { decision: "wait", minutes: waits[0].minutes! };
  return { decision: "no_wait" };
}

/** Si ya no puede cambiar el resultado aunque voten los que faltan. */
export function isRechargeWaitVoteSettled(eligibleVoterIds: readonly string[], ballots: readonly RechargeWaitBallot[]): boolean {
  return validBallots(eligibleVoterIds, ballots).length >= new Set(eligibleVoterIds).size;
}

export type SpectatorVoteOutcome = "approved" | "rejected" | "pending";

export function resolveSpectatorVote(
  eligibleVoterIds: readonly string[],
  votes: ReadonlyMap<string, boolean>,
  deadlinePassed: boolean,
): SpectatorVoteOutcome {
  const eligible = [...new Set(eligibleVoterIds)];
  if (eligible.length === 0) return "rejected";
  if (eligible.some((id) => votes.get(id) === false)) return "rejected";
  if (eligible.every((id) => votes.get(id) === true)) return "approved";
  return deadlinePassed ? "rejected" : "pending";
}
