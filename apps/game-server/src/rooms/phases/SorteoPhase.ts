import type { IGamePhase, PhaseContext } from "./IGamePhase";
import type { Player } from "../../schemas/GameState";
import { registerDeal, resolveDealParticipant, finishDeal, startDealGeneration, isDealGeneration, updateDealPhase, type DealParticipant } from '../core/DealParticipants';

import type { MesaRoom } from "../MesaRoom";
type Ctx = MesaRoom;

/**
 * Fase 1: Sorteo de La Mano
 * STARTING (5s intro) → BARAJANDO (12s shuffle) → SORTEO_MANO (3s/carta hasta encontrar oro)
 * → encadenado a startPhase2Pique tras 3s.
 */
export const sorteoPhase: IGamePhase = {
  id: "STARTING",
  enter(ctx: PhaseContext, opts?: { afterIntro?: () => void }) {
    const r: Ctx = ctx;
    if (r.financialReviewLocked || r.recoveryLocked) return;
    const generation = startDealGeneration(r);

    r.clearTurnTimer();
    r.state.phase = "STARTING";
    const playerIds = Array.from(r.state.players.keys()) as string[];
    const hostIdx = playerIds.indexOf(r.state.dealerId) >= 0 ? playerIds.indexOf(r.state.dealerId) : 0;
    const orderedPlayers: Player[] = [];
    for (let i = 0; i < playerIds.length; i++) {
      const player = r.state.players.get(playerIds[(hostIdx + i) % playerIds.length]);
      if (player && !player.isFolded && !player.isWaiting) orderedPlayers.push(player);
    }
    const participants = registerDeal(r, 'STARTING', orderedPlayers);
    console.log(`[MesaRoom] Fase STARTING: mostrando intro animación...`);

    r.clock.setTimeout(() => {
      if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'STARTING') return;
      r.state.phase = "BARAJANDO";
      opts?.afterIntro?.();
      updateDealPhase(r, participants, 'BARAJANDO');
      console.log(`[MesaRoom] Barajando para Sorteo Mano...`);

      r.createDeck();
      r.shuffleDeck();

      r.clock.setTimeout(async () => {
        const opening = r.pendingGameCreation;
        if (opening) await opening;
        if (!isDealGeneration(r, generation) || !r.canDealOpening || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'BARAJANDO') return;
        r.state.phase = "SORTEO_MANO";
        updateDealPhase(r, participants, 'SORTEO_MANO');
        console.log(`[MesaRoom] Fase 1: Sorteo de La Mano buscando un Oro...`);

        let manoParticipant: DealParticipant | undefined;

        let currentPlayerIndex = 0;
        let finished = false;

        const dealInterval = r.clock.setInterval(() => {
          if (finished) return;
          if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'SORTEO_MANO') {
            finished = true;
            dealInterval.clear();
            return;
          }
          if (manoParticipant || r.deck.length === 0) {
            const winner = manoParticipant && resolveDealParticipant(r, manoParticipant);
            if (manoParticipant && !winner) {
              finished = true;
              dealInterval.clear();
              r.financialReviewLocked = true;
              r.autoDispose = false;
              r.state.turnPlayerId = '';
              r.state.lastAction = 'Mesa bloqueada: reparto requiere revisión manual.';
              return;
            }
            if (winner && !winner.connected) return;
            finished = true;
            dealInterval.clear();
            if (winner) {
              r.state.dealerId = winner.id;
              r.state.lastAction = `¡${winner.nickname} sacó ORO y es La Mano!`;
              r.assignTurnOrders();
            }

            const continueWhenConnected = () => {
              if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'SORTEO_MANO') return;
              const roster = participants.map(participant => resolveDealParticipant(r, participant));
              if (roster.some(player => !player)) {
                r.financialReviewLocked = true;
                r.autoDispose = false;
                r.state.turnPlayerId = '';
                r.state.lastAction = 'Mesa bloqueada: reparto requiere revisión manual.';
                return;
              }
              if (roster.some(player => !player!.connected)) {
                r.clock.setTimeout(continueWhenConnected, 1000);
                return;
              }
              finishDeal(r, participants);
              piquePhase.enter(r);
            };
            r.clock.setTimeout(continueWhenConnected, 3000);
            return;
          }

          const player = participants[currentPlayerIndex] && resolveDealParticipant(r, participants[currentPlayerIndex]);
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
          const card = r.deck.pop();

          if (card) {
            const newCards = player.cards ? player.cards + "," + card : card;
            r.setPlayerCards(sessionId, newCards, true);

            const suit = card.split('-')[1];
            if (suit === 'O') {
              manoParticipant = participants[currentPlayerIndex];
            }
          }

          currentPlayerIndex = (currentPlayerIndex + 1) % participants.length;
        }, 3000);
      }, 12000);
    }, 5000);
  },
};

/**
 * Fase 2: El Pique
 * BARAJANDO (12s) → PIQUE_DEAL (2 cartas/jugador, 3s entre cada uno)
 * → PIQUE (turnos de apuesta) iniciado en advanceTurnPhase2
 *
 * opts.skipAnte: si true, no muestra "Nueva mano iniciada" (usado en restartPique).
 */
export const piquePhase: IGamePhase = {
  id: "PIQUE",
  async enter(ctx: PhaseContext, opts?: { skipAnte?: boolean }) {
    const r: Ctx = ctx;
    if (r.financialReviewLocked || r.recoveryLocked) return;
    // Cada reparto de pique es una ronda con identidad durable propia.
    r.piqueRoundNo += 1;
    r.piqueContributions.clear();
    r.piqueStaked.clear();
    const generation = startDealGeneration(r);
    const skipAnte = opts?.skipAnte === true;

    r.state.phase = "BARAJANDO";
    console.log(`[MesaRoom] Barajando para el Pique...`);

    r.piquePassPlayerIds.clear();
    r.piquePreBetPasserIds.clear();
    r.piqueReopenActive = false;
    r.piqueReopenPendingIds.clear();

    r.state.currentMaxBet = 0;

    r.createDeck();
    r.shuffleDeck();
    r.state.players.forEach((p: Player, sessionId: string) => {
      r.setPlayerCards(sessionId, "");
      p.revealedCards = "";
      p.isAllIn = false;
    });

    r.state.activeManoId = r.state.dealerId;

    const dealerPlayer = r.state.players.get(r.state.activeManoId);
    if (dealerPlayer && (!dealerPlayer.connected || dealerPlayer.isWaiting)) {
      console.log(`[MesaRoom] startPhase2Pique: dealer ${dealerPlayer.nickname} no está disponible, transfiriendo mano activa...`);
      r.transferMano();
    }

    for (const [, p] of r.state.players) {
      (p as Player).isFolded = (p as Player).isWaiting;
    }
    if (!skipAnte) {
      r.state.lastAction = `Nueva mano iniciada.`;
    }

    const dealerSeatIdx = r.seatOrder.indexOf(r.state.activeManoId);
    const startIdx = dealerSeatIdx >= 0 ? dealerSeatIdx : 0;
    const orderedPlayers: Player[] = [];
    for (let i = 0; i < r.seatOrder.length; i++) {
      const player = r.state.players.get(r.seatOrder[(startIdx + i) % r.seatOrder.length]);
      if (player && !player.isFolded && !player.isWaiting) orderedPlayers.push(player);
    }
    const participants = registerDeal(r, 'BARAJANDO', orderedPlayers);

    r.clock.setTimeout(async () => {
      const opening = r.pendingGameCreation;
      if (opening) await opening;
      if (!isDealGeneration(r, generation) || !r.canDealOpening || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'BARAJANDO') return;
      r.state.phase = "PIQUE_DEAL";
      updateDealPhase(r, participants, 'PIQUE_DEAL');
      console.log(`[MesaRoom] Repartiendo 2 cartas de pique por jugador...`);

      let currentPlayerIndex = 0;
      let finished = false;

      const dealInterval = r.clock.setInterval(() => {
        if (finished) return;
        if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'PIQUE_DEAL') {
          finished = true;
          dealInterval.clear();
          return;
        }
        if (currentPlayerIndex >= participants.length) {
          finished = true;
          dealInterval.clear();
          const continueWhenConnected = () => {
            if (!isDealGeneration(r, generation) || r.financialReviewLocked || r.recoveryLocked || r.state.phase !== 'PIQUE_DEAL') return;
            const roster = participants.map(participant => resolveDealParticipant(r, participant));
            if (roster.some(player => !player)) {
              r.financialReviewLocked = true;
              r.autoDispose = false;
              r.state.turnPlayerId = '';
              r.state.lastAction = 'Mesa bloqueada: reparto requiere revisión manual.';
              return;
            }
            if (roster.some(player => !player!.connected)) {
              r.clock.setTimeout(continueWhenConnected, 1000);
              return;
            }
            finishDeal(r, participants);
            r.state.phase = "PIQUE";
            r.state.players.forEach((p: Player) => { p.hasActed = false; });
            r.advanceTurnPhase2(r.state.activeManoId);
          };
          r.clock.setTimeout(continueWhenConnected, 1000);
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
        const card1 = r.deck.pop();
        const card2 = r.deck.pop();
        let newCards = "";
        if (card1) newCards = card1;
        if (card2) newCards = newCards ? newCards + "," + card2 : card2;
        r.setPlayerCards(sessionId, newCards);

        currentPlayerIndex++;
      }, 3000);
    }, 12000);
  },
};
