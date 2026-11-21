/** Referencia durable del aporte de pique de un jugador en una ronda (game_id + número de reparto). */
export function piqueBetReference(gameId: string, roundNo: number): string {
  return `pique:${gameId}:${roundNo}:bet`;
}
