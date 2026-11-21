/**
 * Fase 4.4 — COMPLETAR_DESCARTE.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhaseReemplazoDescarte`.
 */
import type { IGamePhase, PhaseContext } from "./IGamePhase";
import { Player } from "../../schemas/GameState";

import type { MesaRoom } from "../MesaRoom";
import { startDealGeneration, isDealGeneration } from '../core/DealParticipants';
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
    const playersNeedingCards: { player: Player; sessionId: string; userId: string }[] = [];
    for (let i = 0; i < r.seatOrder.length; i++) {
      const idx = (startIdx + i) % r.seatOrder.length;
      const sessionId = r.seatOrder[idx];
      const p = r.state.players.get(sessionId);
      if (p && !p.isFolded && p.pendingDiscardCards.length > 0) {
        playersNeedingCards.push({ player: p, sessionId, userId: p.supabaseUserId });
      }
    }

    if (playersNeedingCards.length === 0) {
      r.startPhaseRevealBottomCard();
      return;
    }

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
      if (currentPlayerIdx >= playersNeedingCards.length) {
        finished = true;
        dealInterval.clear();
        r.startPhaseRevealBottomCard();
        return;
      }

      const original = playersNeedingCards[currentPlayerIdx];
      const candidates = Array.from(r.state.players.entries()).filter(([id, player]) => {
        if (original.userId) return player.supabaseUserId === original.userId;
        return id === original.sessionId && player === original.player;
      });
      if (candidates.length !== 1) {
        // Sin destinatario inequívoco no se extrae ninguna carta ni se avanza.
        finished = true;
        dealInterval.clear();
        r.financialReviewLocked = true;
        r.autoDispose = false;
        r.state.turnPlayerId = "";
        r.state.lastAction = "Mesa bloqueada: reparto requiere revisión manual.";
        return;
      }
      const [sessionId, player] = candidates[0];
      // Durante la gracia se conserva el turno y se espera al jugador.
      if (!player.connected) return;

      if (player.pendingDiscardCards.length > 0) {
        // Deal 1 card from bottom of deck
        const card = r.deck.shift();
        if (card) {
          const newCards = player.cards ? player.cards + "," + card : card;
          r.setPlayerCards(sessionId, newCards);
        }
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
      if (currentPlayerIdx >= playersNeedingCards.length) {
        finished = true;
        dealInterval.clear();
        r.startPhaseRevealBottomCard();
      }
    }, 800); // 800ms between each individual card
  },
};
