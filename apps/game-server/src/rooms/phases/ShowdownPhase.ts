/**
 * Fase 4.11 — SHOWDOWN.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhase6Showdown`.
 * `persistShowdownResults`, `calculateSidePots`, `endHandEarlyAfterFoldOut`,
 * `notifyInsufficientBalance`, `promoteWaitingPlayers`, `recordEvent`, `getRngState`,
 * `snapshotBuilder` y `pendingShowdownData` permanecen como miembros de MesaRoom.
 */
import type { IGamePhase, PhaseContext } from "./IGamePhase";
import { Player } from "../../schemas/GameState";
import { evaluateHand, resolveHandWinners } from "../combinations";
import { planPotAwards, winnerStakeAtLevel } from "../core/PotManager";
import { MAX_LEDGER_ENTRY_CENTS } from "../core/constants";

import type { MesaRoom } from "../MesaRoom";
type Ctx = MesaRoom;

export const showdownPhase: IGamePhase = {
  id: "SHOWDOWN",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    if (!r.ensureMainPotReconciled() || !r.ensurePiqueResolvedForClose()) return;
    const onlyDeclarants = r.state.phase === 'GUERRA_JUEGO';

    // Include isAllIn players (they stay to compete) + non-folded connected
    const activePlayers = (Array.from(r.state.players.values()) as Player[])
      .filter((p: Player) => !p.isFolded && !p.isWaiting && (p.connected || p.isAllIn)
        && (!onlyDeclarants || p.declaredJuego === true));
    const sidePots = r.calculateSidePots(activePlayers);
    if (!r.ensureShowdownPotsHaveEligiblePlayers(sidePots)) return;
    const manoId = r.state.activeManoId || r.state.dealerId;
    const levels = r.mainPotLevels();
    const plans = [];
    const grossByWinner = new Map<string, number>();
    for (const [index, pot] of sidePots.entries()) {
      const eligible = activePlayers.filter(player => pot.eligiblePlayerIds.includes(player.id));
      const winnerIds = resolveHandWinners(eligible, manoId);
      const staked = winnerStakeAtLevel(levels, index, winnerIds.length)
        + (index === 0 ? winnerIds.reduce((sum, id) => sum + (r.piqueStaked.get(id) ?? 0), 0) : 0);
      const awards = planPotAwards(pot.amount, winnerIds, r.seatOrder, staked);
      if (!awards) return r.lockForUnpayablePot();
      for (const { winnerId, payout, rake } of awards) {
        const gross = (grossByWinner.get(winnerId) ?? 0) + payout + rake;
        if (gross > MAX_LEDGER_ENTRY_CENTS) return r.lockForUnpayablePot();
        grossByWinner.set(winnerId, gross);
      }
      plans.push({ winnerIds: awards.map(award => award.winnerId), awards });
    }
    r.state.phase = "SHOWDOWN";
    console.log(`[MesaRoom] Iniciando Fase 6: Showdown`);

    if (activePlayers.length === 0) {
      r.state.pot = 0;
      r.state.piquePot = 0;
      r.promoteWaitingPlayers();
      r.state.phase = "LOBBY";
      r.notifyInsufficientBalance();
      return;
    }

    if (activePlayers.length === 1) {
      const winner = activePlayers[0];
      if (r.forcedShowdownRevealWinnerId === winner.id) {
        console.log(`[MesaRoom] ${winner.nickname} debe mostrar obligatorio por juego declarado`);
        winner.revealedCards = winner.cards;
        r.state.lastAction = `¡${winner.nickname} gana con ${evaluateHand(winner.cards).type}!`;
        r.state.turnPlayerId = winner.id;
        r.state.showdownTimer = 0;
        r.clearTurnTimer();
        r.startShowdownAutoTimer();
        return;
      }

      if (r.state.pot === 0) {
        // Pot=0 (apuesta devuelta) pero queda un ganador con cartas:
        // Revelar obligatoriamente su mano antes de cerrar.
        if (winner.cards) {
          console.log(`[MesaRoom] Solo queda ${winner.nickname} con pot=0 — revelación obligatoria de mano`);
          winner.revealedCards = winner.cards;
          r.state.lastAction = `¡${winner.nickname} gana! (${evaluateHand(winner.cards).type})`;
          r.state.showdownTimer = 0;
          // ── No awardPot ni stats para pot=0 (victoria fantasma) ──
          r.recordEvent({ event: 'end', winner: winner.id, pot: 0, payout: 0, rake: 0, time: Date.now(), rng_state: r.getRngState() });
          // Auto-avance a LOBBY tras timeout
          r.startShowdownAutoTimer();
          return;
        }
        // Sin cartas: nada que mostrar, cerrar directamente
        console.log(`[MesaRoom] Solo queda ${winner.nickname} con pot=0 y sin cartas — terminando`);
        r.endHandEarlyAfterFoldOut();
        return;
      }
      r.state.lastAction = `¡${winner.nickname} gana!`;
      // Dar opción de mostrar o no mostrar cartas (sin timer automático)
      r.state.phase = "SHOWDOWN_WAIT";
      r.state.turnPlayerId = winner.id;
      r.state.showdownTimer = 0;
      r.clearTurnTimer();
      // Auto-avance si no hay respuesta del cliente
      r.startShowdownAutoTimer();
      return;
    }

    // Revelar cartas de TODOS los jugadores activos (obligatorio cuando 2+ compiten).
    activePlayers.forEach((p: Player) => {
      p.revealedCards = p.cards;
    });
    console.log(`[MesaRoom] Showdown: revelando cartas de ${activePlayers.length} jugadores activos`);

    // Award each side pot to its best eligible hand
    let overallWinnerId = "";
    let totalPayout = 0;
    let totalRake = 0;
    let lastPotWinnerCount = 0;
    const potWinners: { winnerId: string; potAmount: number; payout: number; rake: number }[] = [];

    for (const { winnerIds, awards } of plans) {
      lastPotWinnerCount = winnerIds.length;
      for (const award of awards) {
        const winner = r.state.players.get(award.winnerId);
        if (winner) winner.chips += award.payout;
        totalPayout += award.payout;
        totalRake += award.rake;
        potWinners.push(award);
      }

      overallWinnerId = winnerIds[0] ?? overallWinnerId;
    }

    // Determine overall winner for display (last/largest pot winner)
    const mainWinner = r.state.players.get(overallWinnerId);
    if (mainWinner) {
       const bestHand = evaluateHand(mainWinner.cards);
       r.state.lastAction = lastPotWinnerCount > 1
         ? `¡Pozo dividido entre ${lastPotWinnerCount} jugadores!`
         : `¡${mainWinner.nickname} gana con ${bestHand.type}! (${bestHand.points} pts)`;
    }

    // Sin timer automático — se espera "dismiss-showdown" de cualquier jugador
    r.state.showdownTimer = 0;
    r.clearTurnTimer();
    // Auto-avance a LOBBY si nadie envía dismiss-showdown en 30s
    r.startShowdownAutoTimer();
    // Guardar datos del showdown para finalizar cuando alguien cierre
    r.pendingShowdownData = { overallWinnerId, potWinners, totalPayout, totalRake, activePlayers };

    // Persist payout immediately — don't wait for dismiss
    r.persistShowdownResults(overallWinnerId, potWinners, totalPayout, totalRake, activePlayers);
  },
};
