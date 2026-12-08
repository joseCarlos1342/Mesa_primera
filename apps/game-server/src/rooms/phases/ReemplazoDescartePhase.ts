/**
 * Fase 4.4 — COMPLETAR_DESCARTE.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhaseReemplazoDescarte`.
 */
import type { IGamePhase } from "./IGamePhase";
import { Player } from "../../schemas/GameState";

import type { MesaRoom } from "../MesaRoom";
import {
  finishDeal, isDealGeneration, lockInterruptedDeal, registerDeal, resolveDealParticipant, startDealGeneration,
} from '../core/DealParticipants';
type Ctx = MesaRoom;

export const reemplazoDescartePhase: IGamePhase = {
  id: "COMPLETAR_DESCARTE",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    if (r.financialReviewLocked || r.recoveryLocked) return;
    const generation = startDealGeneration(r);
    r.state.phase = "COMPLETAR_DESCARTE";
    console.log(`[MesaRoom] Repartiendo reemplazos por bloque desde el fondo del mazo...`);

    // Ordered by seatOrder starting from activeManoId
    const manoSeatIdx = r.seatOrder.indexOf(r.state.activeManoId);
    const startIdx = manoSeatIdx >= 0 ? manoSeatIdx : 0;
    const playersNeedingCards: Player[] = [];
    for (let i = 0; i < r.seatOrder.length; i++) {
      const idx = (startIdx + i) % r.seatOrder.length;
      const sessionId = r.seatOrder[idx];
      const p = r.state.players.get(sessionId);
      if (!p || p.isFolded || p.isWaiting) continue;
      if (!hasValidReplacementCount(p)) {
        lockInterruptedDeal(r);
        return;
      }
      if (p.pendingDiscardCards.length > 0) playersNeedingCards.push(p);
    }

    if (playersNeedingCards.length === 0) {
      r.startPhaseRevealBottomCard();
      return;
    }
    const needed = playersNeedingCards.reduce((sum, player) => sum + player.pendingDiscardCards.length, 0);
    if (r.deck.length < needed) {
      lockInterruptedDeal(r);
      return;
    }
    const participants = registerDeal(r, "COMPLETAR_DESCARTE", playersNeedingCards);

    // Block dealing: all pending cards for current player, then next player
    let currentPlayerIdx = 0;
    let finished = false;

    const dealInterval = r.clock.setInterval(() => {
      if (finished) return;
      if (!isDealGeneration(r, generation)) {
        finished = true;
        dealInterval.clear();
        return;
      }
      if (r.financialReviewLocked) {
        finished = true;
        dealInterval.clear();
        return;
      }
      if (r.recoveryLocked) return;
      if (r.state.phase !== "COMPLETAR_DESCARTE") {
        finished = true;
        dealInterval.clear();
        return;
      }
      const player = resolveDealParticipant(r, participants[currentPlayerIdx]);
      if (!player || (!player.isFolded && !hasValidReplacementCount(player))) {
        // Sin destinatario inequívoco no se extrae ninguna carta ni se avanza.
        finished = true;
        dealInterval.clear();
        lockInterruptedDeal(r);
        return;
      }
      // Durante la gracia se conserva el turno y se espera al jugador.
      if (!player.connected && !player.isFolded && player.pendingDiscardCards.length > 0) return;

      if (!player.isFolded && player.pendingDiscardCards.length > 0) {
        // Deal 1 card from bottom of deck
        const card = r.deck[0];
        if (!card) {
          finished = true;
          dealInterval.clear();
          lockInterruptedDeal(r);
          return;
        }
        r.deck.shift();
        const newCards = player.cards ? player.cards + "," + card : card;
        r.setPlayerCards(player.id, newCards);
        player.pendingDiscardCards = player.pendingDiscardCards.slice(1);

        // If this player got all their cards, move to next player
        if (player.pendingDiscardCards.length === 0) {
          currentPlayerIdx++;
        }
      } else {
        // Player already done, skip to next
        currentPlayerIdx++;
      }

      // Check if all done
      if (currentPlayerIdx >= participants.length) {
        finished = true;
        dealInterval.clear();
        finishDeal(r, participants);
        r.startPhaseRevealBottomCard();
      }
    }, 800); // 800ms between each individual card
  },
};

function hasValidReplacementCount(player: Player): boolean {
  return player.cards.split(',').filter(Boolean).length + player.pendingDiscardCards.length === 4;
}
