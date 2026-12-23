import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { evaluateHand } from "../combinations";

/**
 * ShowdownCommand — handlers de fase final y revelación: Fase 2.4.
 * Agrupa: `dismiss-showdown`, `show-muck`, `declarar-juego`, `dismiss-reveal`,
 * `llevo-juego`, `paso-juego-response`. Comportamiento idéntico al original.
 */

type RoomCtx = MesaRoom;

interface ShowMuckPayload { action?: "show" | "hide" | "muck" }
interface DeclararJuegoPayload { tiene?: boolean }
interface PasoJuegoResponsePayload { llevaJuego?: boolean }

export function handleDismissShowdown(room: MesaRoom, client?: Client): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "SHOWDOWN" || r.apuesta4DismissBlocked || r.closingAwardsInFlight || r.financialReviewLocked || r.recoveryLocked) return;
  if (client) {
    if (r.spectators?.has(client.sessionId)) return;
    const sender = r.state.players.get(client.sessionId);
    if (!sender || sender.isWaiting) return;
  }

  r.clearTurnTimer();
  r.clearShowdownAutoTimer();

  if (r.pendingPiqueWinnerIds.length > 0) {
    void r.finalizeApuesta4PiqueShowdown();
    return;
  }

  // Caso 1: Showdown del pique (después de completar 4 cartas)
  if (r.pendingPiqueWinnerId) {
    void r.awardPiqueAndContinue(r.pendingPiqueWinnerId);
    return;
  }

  // Caso 2: Showdown de un solo jugador sin pendingShowdownData
  if (!r.pendingShowdownData) {
    r.state.players.forEach((p: Player) => { p.revealedCards = ""; });
    const winner = r.state.players.get(r.forcedShowdownRevealWinnerId || r.state.turnPlayerId);
    if (winner && !winner.isWaiting && !winner.isFolded && r.state.pot > 0) {
      r.awardPot(winner.id);
    } else if (r.forcedShowdownRevealWinnerId && (r.state.pot > 0 || r.state.piquePot > 0)) {
      r.lockForFinancialReview('Mesa bloqueada: no se pudo verificar al ganador de la muestra obligatoria.');
    } else {
      // pot=0 o sin ganador: nada que entregar, ir a LOBBY directamente
      r.endHandEarlyAfterFoldOut();
    }
    return;
  }

  // Caso 3: Showdown multi-jugador — payout already persisted, just cleanup
  const { overallWinnerId, potWinners, totalPayout, totalRake, activePlayers } = r.pendingShowdownData;
  r.pendingShowdownData = null;
  r.finalizeShowdown(overallWinnerId, potWinners, totalPayout, totalRake, activePlayers);
}

export function handleShowMuck(room: MesaRoom, client: Client, message: ShowMuckPayload): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "SHOWDOWN_WAIT" || r.apuesta4DismissBlocked || r.closingAwardsInFlight
      || r.financialReviewLocked || r.recoveryLocked) return;
  const player = r.state.players.get(client.sessionId);
  // Solo el ganador puede decidir
  if (!player?.connected || client.sessionId !== r.state.turnPlayerId) return;
  if (!message || message.action !== 'show' && message.action !== 'hide' && message.action !== 'muck') return;
  r.clearTurnTimer();
  r.clearShowdownAutoTimer();

  // Check if this is a pique show/muck or main pot show/muck
  if (r.pendingPiqueWinnerId) {
    if (message.action === "show") {
      r.state.lastAction = `${player.nickname} muestra sus cartas del Pique`;
      player.revealedCards = player.cards;
      r.state.phase = "SHOWDOWN";
      r.state.showdownTimer = 0;
      // Sin timer — esperar "dismiss-showdown"
    } else {
      r.state.lastAction = `${player.nickname} no muestra las cartas`;
      r.awardPiqueAndContinue(client.sessionId);
    }
    return;
  }

  if (message.action === "show") {
    r.state.lastAction = `${player.nickname} muestra sus cartas`;
    player.revealedCards = player.cards;
    if (r.state.pot > 0) r.forcedShowdownRevealWinnerId = player.id;
    // Mostrar cartas sin timer automático — esperar "dismiss-showdown"
    r.state.phase = "SHOWDOWN";
    r.state.showdownTimer = 0;
  } else {
    r.state.lastAction = `${player.nickname} no muestra las cartas`;
    r.awardPot(client.sessionId);
  }
}

export function handleDeclararJuego(room: MesaRoom, client: Client, message: DeclararJuegoPayload): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "DECLARAR_JUEGO" || r.recoveryLocked || r.financialReviewLocked) return;
  if (r.state.turnPlayerId !== client.sessionId) return;

  const player = r.state.players.get(client.sessionId);
  if (!player || !player.connected || player.isWaiting || player.isFolded || player.hasActed) return;

  const hand = evaluateHand(player.cards);
  const tiene = hand.type !== 'NINGUNA';
  const manualAllIn = player.isAllIn && player.chips === 0 && tiene;
  if (manualAllIn && message?.tiene !== true) return;
  r.clearTurnTimer();

  player.hasActed = true;
  player.declaredJuego = tiene;
  if (manualAllIn) player.revealedCards = player.cards;
  r.recordEvent({ event: 'declarar_juego', player: client.sessionId, tiene, clientClaimed: message?.tiene, serverOverride: message?.tiene !== tiene, time: Date.now(), rng_state: r.getRngState() });

  if (tiene) {
    r.state.lastAction = `${player.nickname} declara: ¡Tengo ${hand.type}!`;
    console.log(`[MesaRoom] ${player.nickname} declara tener juego (${hand.type}, ${hand.points} pts)`);
  } else {
    r.state.lastAction = `${player.nickname} declara: No tengo juego`;
    console.log(`[MesaRoom] ${player.nickname} declara no tener juego`);
  }

  r.advanceTurnDeclarar();
}

export function handleDismissReveal(room: MesaRoom, client?: Client, nextPiqueSeat?: string): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "PIQUE_REVEAL" || r.apuesta4CleanupPending || r.closingAwardsInFlight
      || r.financialReviewLocked || r.recoveryLocked) return;
  if (client) {
    if (r.spectators?.has(client.sessionId)) return;
    const sender = r.state.players.get(client.sessionId);
    if (!sender || sender.isWaiting) return;
  }

  r.clearTurnTimer();

  // ── Caso B: Caller con juego en JUEGO_VALIDACION (muestra/oculta cartas, sigue en el pot) ──
  if (r.juegoValidationCallerId) {
    const callerId = r.juegoValidationCallerId;
    r.juegoValidationCallerId = "";
    r.juegoValidationEffectiveBet = 0;
    r.pendingPiqueWinnerId = "";

    const caller = r.state.players.get(callerId);
    if (caller) {
      caller.revealedCards = "";
    }

    // Verificar cuántos quedan activos
    const remaining = Array.from(r.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && !p.isWaiting);

    if (remaining.length <= 1) {
      void r.finishApuesta4WithoutOpponents(remaining, 'refund-caller-solo');
      return;
    }

    // 2+ jugadores → reabrir APUESTA_4_CARTAS (P1 y P3 deben igualar o pasar)
    r.state.phase = "APUESTA_4_CARTAS";
    const nextPhaseCallback = r.getNextPhaseCallback("APUESTA_4_CARTAS");
    r.advanceTurnBetting(undefined, nextPhaseCallback);
    return;
  }

  // ── Caso: Llevo Juego durante DESCARTE (o cualquier fase de apuestas) ──
  if (r.pendingLlevoJuegoPlayerId) {
    const playerId = r.pendingLlevoJuegoPlayerId;
    const player = r.state.players.get(playerId);
    if (!player && r.state.piquePot > 0) return r.lockForUnpayablePot();

    const resume = (recipient?: Player) => {
      r.pendingLlevoJuegoPlayerId = "";
      if (recipient) {
        recipient.revealedCards = "";
        // Barajar cartas del jugador y ponerlas encima del naipe.
        const playerCards = recipient.cards.split(',').filter(Boolean);
        for (let i = playerCards.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [playerCards[i], playerCards[j]] = [playerCards[j], playerCards[i]];
        }
        r.deck.push(...playerCards);
        r.setPlayerCards(recipient.id, "");
        recipient.isFolded = true;
        if (recipient.id === r.state.activeManoId) r.transferMano();
      }

      const returnPhase = r.phaseBeforePiqueReveal || "DESCARTE";
      r.phaseBeforePiqueReveal = "";
      r.state.phase = returnPhase;
      if (returnPhase === "DESCARTE") {
        r.advanceTurnPhaseDescarte();
      } else {
        void r.advanceTurnBetting(undefined, r.getNextPhaseCallback(returnPhase));
      }
    };
    if (player) void r.confirmClaimedPique(player, 'pique-showdown', resume);
    else resume();
    return;
  }

  // ── Caso original: reveal durante PIQUE ──
  const revealedPlayer = Array.from(r.state.players.values() as IterableIterator<Player>)
    .find((p: Player) => p.revealedCards && p.isFolded);
  if (revealedPlayer) {
    revealedPlayer.revealedCards = "";
  }
  // Restaurar la fase PIQUE y continuar el turno
  r.state.phase = "PIQUE";
  r.advanceTurnPhase2(nextPiqueSeat);
}

export function handleLlevoJuego(room: MesaRoom, client: Client): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "DESCARTE") return;
  if (r.state.turnPlayerId !== client.sessionId) return;

  const player = r.state.players.get(client.sessionId);
  if (!player || !player.passedWithJuego) return;
  r.clearTurnTimer();

  player.hasActed = true;
  player.revealedCards = player.cards;
  r.state.lastAction = `¡${player.nickname} lleva juego!`;
  console.log(`[MesaRoom] ${player.nickname} declara Llevo Juego en DESCARTE`);

  r.recordEvent({ event: 'action', phase: 'DESCARTE', player: client.sessionId, action: 'llevo-juego', time: Date.now(), rng_state: r.getRngState() });

  // Guardar referencia para procesar en dismiss-reveal
  r.pendingLlevoJuegoPlayerId = client.sessionId;
  r.phaseBeforePiqueReveal = "DESCARTE";

  // Cambiar a PIQUE_REVEAL para mostrar las cartas
  r.state.phase = "PIQUE_REVEAL";
  r.state.turnPlayerId = client.sessionId;

  r.broadcast("pique-fold-reveal", {
    playerId: client.sessionId,
    llevaJuego: true,
    cards: player.cards
  });
  r.startTurnTimer();
}

export function handlePasoJuegoResponse(room: MesaRoom, client: Client, message: PasoJuegoResponsePayload): void {
  const r: RoomCtx = room;
  if (r.pendingPasoJuegoPlayerId !== client.sessionId) return;
  const resolvePhase = r.pendingPasoJuegoPhase;
  if (r.state.phase !== resolvePhase) return;
  if (resolvePhase === 'APUESTA_4_CARTAS' && typeof message?.llevaJuego !== 'boolean') return;

  r.clearTurnTimer();
  const player = r.state.players.get(client.sessionId);
  if (!player) return;

  const hand = evaluateHand(player.cards);
  const manual = resolvePhase === 'APUESTA_4_CARTAS';
  const llevaJuego = hand.type !== 'NINGUNA' && (!manual || message.llevaJuego === true);
  r.pendingPasoJuegoPlayerId = "";
  r.pendingPasoJuegoPhase = "";

  r.recordEvent({ event: 'action', phase: resolvePhase, player: client.sessionId, action: llevaJuego ? 'llevo-juego-inmediato' : 'no-llevo-juego', clientClaimed: message?.llevaJuego, serverOverride: message?.llevaJuego !== llevaJuego, time: Date.now(), rng_state: r.getRngState() });

  // Callback de siguiente fase según la fase actual
  const nextPhaseCallback = r.getNextPhaseCallback(resolvePhase);

  if (manual && !llevaJuego && hand.type === 'CHIVO') {
    player.hasActed = true;
    player.declinedApuesta4Bet = true;
    if (player.totalMainBet === 0) {
      // Conserva sus cartas, pero sin aporte al principal no disputa ese pozo.
      const wasMano = player.id === r.state.activeManoId;
      player.isFolded = true;
      r.attemptManoRotation(client.sessionId, "Mano pasa sin aporte");
      if (wasMano) r.transferMano();
    }
    r.state.lastAction = `${player.nickname} pasa sin igualar`;
    // No publicar ni el tipo de mano ni las cartas al ejercer la excepción.
    void r.advanceTurnBetting(undefined, nextPhaseCallback);
    return;
  }

  if (llevaJuego) {
    player.hasActed = true;
    player.passedWithJuego = true;

    if (resolvePhase === 'APUESTA_4_CARTAS') {
      // En APUESTA_4_CARTAS: sale del pozo principal, compite solo por pique (diferido)
      player.isFolded = true;
      player.revealedCards = player.cards;
      r.state.lastAction = `¡${player.nickname} lleva juego!`;
      console.log(`[MesaRoom] ${player.nickname} lleva juego en APUESTA_4_CARTAS — sale del pozo principal, pique diferido`);

      r.broadcast("pique-fold-reveal", {
        playerId: client.sessionId,
        llevaJuego: true,
        cards: player.cards
      });

      r.attemptManoRotation(client.sessionId, "Lleva juego — sale del pozo principal");
      if (player.id === r.state.activeManoId) r.transferMano();

      // Continuar la ronda de apuestas (pique se resuelve al final)
      r.advanceTurnBetting(undefined, nextPhaseCallback);
    } else {
      // Otras fases: revelar cartas, resolver pique inmediatamente via PIQUE_REVEAL
      player.revealedCards = player.cards;
      r.state.lastAction = `¡${player.nickname} lleva juego!`;
      console.log(`[MesaRoom] ${player.nickname} lleva juego inmediatamente en ${resolvePhase}`);

      r.pendingLlevoJuegoPlayerId = client.sessionId;
      r.phaseBeforePiqueReveal = resolvePhase;

      r.state.phase = "PIQUE_REVEAL";
      r.state.turnPlayerId = client.sessionId;

      r.broadcast("pique-fold-reveal", {
        playerId: client.sessionId,
        llevaJuego: true,
        cards: player.cards
      });
      r.startTurnTimer();
    }
  } else {
    // No lleva juego: fold y devolver cartas al mazo
    player.isFolded = true;
    player.hasActed = true;
    r.state.lastAction = `${player.nickname} no lleva juego — se bota`;
    console.log(`[MesaRoom] ${player.nickname} no lleva juego — fold inmediato en ${resolvePhase}`);

    const wasMano = player.id === r.state.activeManoId;
    r.collectPlayerCards(client.sessionId, resolvePhase === 'APUESTA_4_CARTAS' && wasMano && r.seatOrder.length === 7);

    r.attemptManoRotation(client.sessionId, "Mano no lleva juego");
    if (wasMano) r.transferMano();

    // Continuar la ronda de apuestas con el callback correcto
    r.advanceTurnBetting(undefined, nextPhaseCallback);
  }
}

// ── JUEGO_VALIDACION: respuesta de un jugador en la re-pregunta tras all-check ──

interface JuegoValidationResponsePayload { action?: string; amount?: number }

export function handleJuegoValidationResponse(room: MesaRoom, client: Client, message: JuegoValidationResponsePayload): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "JUEGO_VALIDACION" || r.apuesta4DismissBlocked || r.financialReviewLocked || r.recoveryLocked) return;

  const playerId = client.sessionId;
  if (!r.juegoValidationPendingIds.has(playerId)) return; // Ya respondió o no es parte

  const { action, amount } = message ?? {};
  if (!['pass', 'call', 'claim-juego'].includes(action || '')) return;

  // Validar: solo jugadores con juego pueden elegir "claim-juego"
  if (action === 'claim-juego' && !r.juegoValidationPlayersWithJuego.includes(playerId)) {
    return; // Ignorar claim de quien no tiene juego
  }

  // Validar monto mínimo para "call"
  if (action === 'call') {
    const betAmount = amount ?? r.state.minPique;
    if (!Number.isSafeInteger(betAmount) || betAmount < r.state.minPique) return; // No puede apostar menos del mínimo
  }

  const userId = r.state.players.get(playerId)?.supabaseUserId;
  if (!userId?.trim()) return;
  r.juegoValidationResponses.set(playerId, { action: action!, amount, userId });
  r.juegoValidationPendingIds.delete(playerId);

  console.log(`[MesaRoom] JUEGO_VALIDACION: ${r.state.players.get(playerId)?.nickname} → ${action}${amount ? ` $${amount}` : ''}`);

  // Si todos respondieron → resolver
  if (r.juegoValidationPendingIds.size === 0) {
    const activePlayers = Array.from(r.state.players.values() as IterableIterator<Player>)
      .filter(p => !p.isFolded && p.connected);
    const playersWithJuego = r.juegoValidationPlayersWithJuego
      .map(id => r.state.players.get(id))
      .filter(Boolean) as Player[];

    r.resolveJuegoValidation(activePlayers, playersWithJuego);
  }
}
