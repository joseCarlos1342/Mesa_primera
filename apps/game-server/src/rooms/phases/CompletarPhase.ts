/**
 * Fase 4.5 — COMPLETAR.
 *
 * Lift-and-shift verbatim de `MesaRoom.startPhase3CompletarMano`.
 */
import type { IGamePhase, PhaseContext } from "./IGamePhase";
import { Player } from "../../schemas/GameState";

import type { MesaRoom } from "../MesaRoom";
import { registerDeal, resolveDealParticipant, finishDeal, startDealGeneration, isDealGeneration } from '../core/DealParticipants';
type Ctx = MesaRoom;

export const completarPhase: IGamePhase = {
  id: "COMPLETAR",
  enter(ctx: Ctx) {
    const r: Ctx = ctx;
    if (r.financialReviewLocked || r.recoveryLocked) return;
    const generation = startDealGeneration(r);
    r.clearTurnTimer();
    r.state.phase = "COMPLETAR";
    console.log(`[MesaRoom] Iniciando Fase 3: Completar`);

    // Collect cards from folded players back onto the top of the deck
    for (const id of r.seatOrder) {
      const p = r.state.players.get(id);
      if (p && p.isFolded && p.cards) {
        for (const card of p.cards.split(',').filter(Boolean)) {
          r.deck.push(card);
        }
        r.setPlayerCards(id, "");
      }
    }

    // Build ordered active players starting from La Mano
    const dealerSeatIdx = r.seatOrder.indexOf(r.state.activeManoId);
    const startIdx = dealerSeatIdx >= 0 ? dealerSeatIdx : 0;
    const orderedActivePlayers: { player: Player; sessionId: string }[] = [];
    for (let i = 0; i < r.seatOrder.length; i++) {
      const idx = (startIdx + i) % r.seatOrder.length;
      const sessionId = r.seatOrder[idx];
      const p = r.state.players.get(sessionId);
      if (p && !p.isFolded && !p.isWaiting) {
        orderedActivePlayers.push({ player: p, sessionId });
      }
    }

    if (orderedActivePlayers.length === 0) {
      r.afterPiqueResolution();
      return;
    }

    let currentPlayerIndex = 0;
    let roundsDealt = 0;
    let finished = false;
    const participants = registerDeal(r, 'COMPLETAR', orderedActivePlayers.map(entry => entry.player));

    const dealInterval = r.clock.setInterval(() => {
      if (finished) return;
      if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'COMPLETAR') {
        finished = true;
        dealInterval.clear();
        return;
      }
      if (roundsDealt >= 2) {
        finished = true;
        dealInterval.clear();
        r.clock.setTimeout(() => {
          if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'COMPLETAR') return;
          finishDeal(r, participants);
          r.afterPiqueResolution();
        }, 1000);
        return;
      }

      const player = resolveDealParticipant(r, participants[currentPlayerIndex]);
      if (!player) {
        finished = true;
        dealInterval.clear();
        r.financialReviewLocked = true;
        r.autoDispose = false;
        r.state.turnPlayerId = '';
        r.state.lastAction = 'Mesa bloqueada: reparto requiere revisión manual.';
        return;
      }
      if (!player.connected) return;
      const sessionId = player.id;
      const currentCardsCount = player.cards ? player.cards.split(',').filter(Boolean).length : 0;

      if (currentCardsCount < 4) {
        // Repartir desde el fondo del mazo para evitar dar las cartas
        // recién devueltas por jugadores que pasaron (están en el tope)
        const card = r.deck.shift();
        if (card) {
          const newCards = player.cards ? player.cards + "," + card : card;
          r.setPlayerCards(sessionId, newCards);
        }
      }

      currentPlayerIndex++;
      if (currentPlayerIndex >= orderedActivePlayers.length) {
        currentPlayerIndex = 0;
        roundsDealt++;
      }
    }, 3000);
  },
};
