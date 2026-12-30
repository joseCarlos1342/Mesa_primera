import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import { evaluateHand } from "../combinations";
import { SupabaseService } from "../../services/SupabaseService";
import { AlertService } from "../../services/AlertService";
import type { Player } from "../../schemas/GameState";
import { piqueBetReference } from "../../services/pique-references";
import { MAX_LEDGER_ENTRY_CENTS } from "../core/constants";

/**
 * PlayerActionCommand — handler unificado del mensaje "action" extraído de MesaRoom.
 * Cubre acciones del jugador en fases PIQUE, DESCARTE, APUESTA_4_CARTAS, GUERRA,
 * CANTICOS y GUERRA_JUEGO. Lift-and-shift verbatim (Fase 2.5).
 */

type RoomCtx = MesaRoom;

export function validateDroppedCards(hand: string, droppedCards: unknown): droppedCards is string[] {
  if (droppedCards === undefined || droppedCards === null) return true;
  if (!Array.isArray(droppedCards) || droppedCards.length > 4) return false;

  const handCards = hand.split(',').filter(Boolean);
  const uniqueDroppedCards = new Set(droppedCards);
  return uniqueDroppedCards.size === droppedCards.length
    && droppedCards.every((card): card is string => typeof card === 'string' && handCards.includes(card));
}

export function validateBetAmount(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0;
}

/** Solo las apuestas libres o un precio que agota las fichas admiten Saldos. */
export function canBetAll(room: MesaRoom, player: Player): boolean {
  const { phase, turnPlayerId, activeManoId, currentMaxBet, minPique, adminPaused } = room.state;
  if (adminPaused || room.recoveryLocked || room.financialReviewLocked || room.pendingPasoJuegoPlayerId
      || !player.supabaseUserId || turnPlayerId !== player.id || !player.connected
      || player.isWaiting || player.isFolded || player.isAllIn || !Number.isSafeInteger(player.chips)
      || player.chips <= 0 || player.chips > MAX_LEDGER_ENTRY_CENTS) return false;

  switch (phase) {
    case 'PIQUE':
      if (player.hasActed) return false;
      return !currentMaxBet && activeManoId === player.id
        ? player.chips >= minPique : player.chips <= (currentMaxBet || minPique);
    case 'APUESTA_4_CARTAS': return !player.declinedApuesta4Bet;
    case 'GUERRA':
    case 'CANTICOS': return true;
    case 'GUERRA_JUEGO': return player.declaredJuego === true && !player.declinedGuerraJuegoBet;
    case 'GUERRA_LATERAL':
      return !!room.state.lateralDecision && room.isDeclarationLateralContender(player)
        && !player.declinedGuerraJuegoBet
        && room.state.pot - room.state.reservedMainPot + player.chips <= MAX_LEDGER_ENTRY_CENTS;
    default: return false;
  }
}

export async function handlePlayerAction(room: MesaRoom, client: Client, message: any): Promise<void> {
  if (!message || typeof message.action !== 'string') return;
  const phase = room.state.phase;
  const game = room.currentGameId;
  const turn = room.state.turnPlayerId;
  const transport = room.clientMap.get(client.sessionId);
  const lateralDecision = phase === 'GUERRA_LATERAL' ? room.state.lateralDecision : null;
  // La reapertura puede devolverle el turno al mismo asiento inmediatamente.
  // Un mensaje en cola de la vuelta anterior no es una decisión de la nueva.
  const pique = room.state.phase === "PIQUE" ? {
    roundNo: room.piqueRoundNo, reopened: room.piqueReopenActive,
  } : null;
  const operation = room.actionQueue.then(async () => {
    if (room.state.adminPaused || room.recoveryLocked || room.financialReviewLocked) return;
    // Descartar decisiones pendientes del transporte anterior antes del primer débito.
    if (transport !== room.clientMap.get(client.sessionId)) return;
    // Una decisión solo vale para la partida, fase y turno en que llegó.
    if (room.isDisposedForJoin || game !== room.currentGameId || phase !== room.state.phase
        || turn !== client.sessionId || room.state.turnPlayerId !== turn) return;
    if (lateralDecision !== null && (!lateralDecision || message?.lateralDecision !== lateralDecision
        || room.state.lateralDecision !== lateralDecision)) return;
    if (pique && (pique.roundNo !== room.piqueRoundNo || pique.reopened !== room.piqueReopenActive)) return;
    if (message?.action === 'saldos') {
      const player = room.state.players.get(client.sessionId);
      if (!player || !room.turnTimer?.active || !room.state.saldosDecision || message.decision !== room.state.saldosDecision
          || player.chips !== message.amount || room.clientMap.get(player.id) !== client
          || !canBetAll(room, player)) {
        client.send('error', { message: 'Cambió el turno o el saldo. Revisa la apuesta.' });
        return;
      }
      // Normalizar dentro de la cola, antes del registro de débitos en vuelo.
      message = phase === 'PIQUE' ? { action: 'voy', amount: player.chips } : { action: 'resto' };
    }
    const oldTurn = room.state.turnPlayerId;
    const gameId = room.currentGameId;
    const eventCount = room.currentTimeline.length;
    try {
      await handlePlayerActionUnlocked(room, client, message);
    } finally {
      // La cola retiene al titular hasta publicar el resultado, incluido el
      // reintento de una misma operación si se perdió el primer recibo.
      if (room.openingBetInFlightUserId) {
        room.ledgerWritesInFlight -= 1;
        room.openingBetInFlightUserId = '';
      }
    }
    if (!room.isDisposedForJoin) await room.recordCompletedRecoveryTurn(gameId, oldTurn, eventCount);
  });
  room.actionQueue = operation.then(() => undefined, () => undefined);
  await operation;
}

// Marcar solo al iniciar el cobro. Una salida entre el rechazo de la
// entrada y la liberación de la cola no deja dinero por conciliar.
function beginOpeningDebit(room: MesaRoom, userId: string) {
  room.openingBetInFlightUserId = userId;
  room.ledgerWritesInFlight += 1;
}

/** Confirma un único aporte de este asiento y reparto antes de cambiar la mesa. */
async function handlePiqueBet(room: MesaRoom, client: Client, player: Player, amount?: number): Promise<boolean> {
  const price = room.state.currentMaxBet || room.state.minPique;
  const maySetPrice = !room.state.currentMaxBet && player.id === room.state.activeManoId;
  const actualBet = Math.min(amount ?? price, player.chips);
  if (actualBet > MAX_LEDGER_ENTRY_CENTS) {
    client.send("error", { message: "El importe de la apuesta excede el máximo permitido" });
    return false;
  }
  if (maySetPrice && actualBet > 0 && actualBet < price) {
    client.send("error", { message: `El pique mínimo es $${(price / 100).toLocaleString()}` });
    return false;
  }
  if (!maySetPrice && (actualBet > price || (actualBet > 0 && actualBet < price && actualBet !== player.chips))) {
    client.send("error", { message: `Debes apostar $${(price / 100).toLocaleString()} (lo que picó La Mano)` });
    return false;
  }

  room.clearTurnTimer();
  let insufficient = false;
  let actor = player;
  const userId = player.supabaseUserId;
  if (actualBet > 0) {
    const gameId = room.currentGameId;
    const roundNo = room.piqueRoundNo;
    const meta = { recoveryWriter: room.recoveryWriter, roomId: room.roomId, tableName: room.metadata?.tableName, phase: 'PIQUE', operationId: piqueBetReference(gameId, roundNo) };
    // Esperar directamente la promesa de la RPC. Otra microtarea entre el acuse
    // y la publicación permitiría procesar una baja antes de registrar el aporte.
    beginOpeningDebit(room, userId);
    const submit = () => SupabaseService.recordBet(userId, actualBet, gameId, undefined, meta);
    const lostReceipt = (cause: unknown) => ({ success: false, uncertain: true, error: String(cause) });
    const actingSeat = () => {
      if (room.currentGameId !== gameId || room.state.phase !== "PIQUE" || room.piqueRoundNo !== roundNo) return;
      const turn = room.state.players.get(room.state.turnPlayerId);
      // La reconexión verificada conserva el turno, aunque cambie la sesión.
      if (turn?.supabaseUserId === userId && !turn.isWaiting && !turn.isFolded && !turn.hasActed
          && room.seatOrder.includes(turn.id)) return turn;
    };

    let result: Awaited<ReturnType<typeof SupabaseService.recordBet>>;
    try {
      result = await submit();
    } catch (cause) {
      result = lostReceipt(cause);
    }
    // Moderación espera esta cola; su RPC concilia el ledger aunque el acuse se haya perdido.
    if (room.isDisposedForJoin || room.hasPendingHandCancellation()) return false;
    const uncertain = result.uncertain === true;
    if (uncertain && actingSeat() && !room.financialReviewLocked && !room.recoveryLocked) {
      try {
        result = await submit();
      } catch (cause) {
        result = lostReceipt(cause);
      }
    }
    if (room.isDisposedForJoin || room.hasPendingHandCancellation()) return false;
    const current = actingSeat();
    if (result.requiresReview || (uncertain && !result.success) || (result.success && (!current || actualBet > current.chips))) {
      if (room.currentGameId === gameId && !room.financialReviewLocked) room.lockForFinancialReview('Mesa bloqueada: no se pudo conciliar la apuesta de pique.');
      void AlertService.recoveryManualReview(gameId, room.roomId).catch(() => undefined);
      return false;
    }
    if (!current || room.financialReviewLocked || room.recoveryLocked) return false;
    actor = current;
    insufficient = result.isBalanceError === true;
    if (!result.success && !insufficient) {
      room.startTurnTimer();
      (room.clientMap.get(actor.id) ?? client).send("error", { message: "No se pudo registrar tu apuesta. Intenta de nuevo." });
      return false;
    }
  }

  room.piqueReopenPendingIds.delete(actor.id);
  actor.hasActed = true;
  if (actualBet <= 0 || insufficient) {
    actor.isFolded = true;
    room.state.lastAction = insufficient ? `${actor.nickname} se bota (fondos insuficientes)` : `${actor.nickname} no tiene fichas y se bota`;
    if (actor.id === room.state.activeManoId) room.transferMano();
  } else {
    if (!room.state.currentMaxBet) room.state.currentMaxBet = maySetPrice ? actualBet : price;
    actor.chips -= actualBet;
    actor.isAllIn = actor.chips === 0;
    room.state.piquePot += actualBet;
    room.piqueContributions.set(actor.id, actualBet);
    room.piqueStaked.set(actor.id, (room.piqueStaked.get(actor.id) ?? 0) + actualBet);
    room.state.lastAction = `${actor.nickname} va $${(actualBet / 100).toLocaleString()} para Pique`;
  }
  return true;
}

async function handlePlayerActionUnlocked(room: MesaRoom, client: Client, message: any): Promise<void> {
  const r: RoomCtx = room;
  // El único llamador comprueba el turno dentro de la cola antes de entrar.
  const actor = r.state.players.get(client.sessionId);
  if (!actor) return;
  if (['voy', 'igualar', 'resto'].includes(message.action) && !actor.supabaseUserId?.trim()) {
    client.send('error', { message: 'No pudimos verificar tu cuenta para apostar.' });
    return;
  }
  let player = actor;

  if (r.state.phase === "PIQUE") {
    const { action } = message; // "voy" o "paso"

    if (action !== "paso" && action !== "voy") {
      console.log(`[MesaRoom] Acción inválida '${action}' de ${player.nickname} en fase PIQUE. Rechazada.`);
      return;
    }
    if (message.amount !== undefined && !validateBetAmount(message.amount)) {
      client.send('error', { message: 'El importe de la apuesta no es válido' });
      return;
    }

    // Guard contra doble procesamiento (race condition con async handler)
    if (player.hasActed) {
      console.warn(`[MesaRoom] ${player.nickname} ya actuó en esta ronda de PIQUE. Ignorando duplicado.`);
      return;
    }

    if (action === "paso") {
      r.clearTurnTimer();
      player.hasActed = true;
      player.isFolded = true;
      r.piquePassPlayerIds.add(client.sessionId);
      // Rastrear si pasó antes de que existiera apuesta fija (candidato a reapertura)
      if (!r.piqueReopenActive && r.state.currentMaxBet === 0) {
        r.piquePreBetPasserIds.add(client.sessionId);
      }

      // ── Reapertura: paso definitivo (sin doble-botada, misma mano) ──
      if (r.piqueReopenActive) {
        r.piqueReopenPendingIds.delete(client.sessionId);
        r.state.lastAction = `${player.nickname} pasa definitivamente`;
      } else {
      // ── Doble-botada: lógica especial al botarse por 2ª vez ──
      const prevFolds = r.piqueFoldCount.get(client.sessionId) || 0;
      const newFolds = prevFolds + 1;
      r.piqueFoldCount.set(client.sessionId, newFolds);

      if (newFolds >= 2) {
        // Botada definitiva: no reabrir un asiento que ya devolvió sus cartas.
        r.piquePreBetPasserIds.delete(client.sessionId);
        // Verificar si "lleva juego" (2 cartas del mismo palo → potencial Segunda)
        const playerCards = player.cards ? player.cards.split(',').filter(Boolean) : [];
        const suits = playerCards.map((c: string) => c.split('-')[1]);
        const llevaJuego = suits.length >= 2 && suits.every((s: string) => s === suits[0]);

        if (llevaJuego) {
          // Mostrar cartas públicamente (lleva juego y se bota)
          // La mesa puede cerrar con "dismiss-reveal"; también hay autoavance.
          player.revealedCards = player.cards;
          r.state.lastAction = `${player.nickname} lleva juego y se bota (muestra cartas)`;
          r.state.phase = "PIQUE_REVEAL";
          r.state.turnPlayerId = client.sessionId;
          r.broadcast("pique-fold-reveal", { playerId: client.sessionId, llevaJuego: true, cards: player.cards });
        } else {
          r.state.lastAction = `${player.nickname} se bota (sin juego)`;
        }

        // Recoger cartas, barajarlas y ponerlas encima del naipe
        const foldedCards = playerCards.slice();
        for (let i = foldedCards.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [foldedCards[i], foldedCards[j]] = [foldedCards[j], foldedCards[i]];
        }
        for (const card of foldedCards) {
          r.deck.push(card);
        }
        r.setPlayerCards(client.sessionId, "");

        if (llevaJuego) {
          // No avanzar turno aquí — esperar a que el jugador cierre el reveal
          r.attemptManoRotation(client.sessionId, "Mano pasa en Pique");
          if (player.id === r.state.activeManoId) r.transferMano();
          r.recordEvent({ event: 'action', phase: 'PIQUE', player: player.id, action, time: Date.now(), rng_state: r.getRngState() });
          r.startTurnTimer();
          return;
        }
      } else {
        r.state.lastAction = `${player.nickname} pasa en el Pique`;
      }
      } // end else (!piqueReopenActive)

      r.attemptManoRotation(client.sessionId, "Mano pasa en Pique");
      if (player.id === r.state.activeManoId) r.transferMano();
    } else if (!await handlePiqueBet(r, client, player, message.amount)) {
      return;
    }

    if (r.financialReviewLocked || r.recoveryLocked) return;
    r.recordEvent({ event: 'action', phase: 'PIQUE', player: r.state.turnPlayerId, action, time: Date.now(), rng_state: r.getRngState() }, { checkpoint: false });
    r.advanceTurnPhase2();
    if (r.state.turnPlayerId && !r.pendingPiqueSettlement) void r.persistRecoveryCheckpoint();
  } else if (r.state.phase === "DESCARTE") {
    const { action, droppedCards } = message;
    if (action !== 'discard' && action !== 'paso') return;
    if (action === 'discard' && !validateDroppedCards(player.cards, droppedCards)) {
      client.send('error', { message: 'Las cartas descartadas no pertenecen a tu mano' });
      return;
    }
    r.clearTurnTimer();
    player.hasActed = true;
    r.recordEvent({ event: 'action', phase: 'DESCARTE', player: client.sessionId, action, droppedCards, time: Date.now(), rng_state: r.getRngState() }, { checkpoint: false });

    if (action === "discard") {
      if (droppedCards && Array.isArray(droppedCards) && droppedCards.length > 0) {
        const currentHand = player.cards.split(',').filter(c => c && !droppedCards.includes(c));
        r.setPlayerCards(client.sessionId, currentHand.join(','));
        for (const c of droppedCards) { r.deck.push(c); }
        player.pendingDiscardCards = droppedCards;
        r.state.lastAction = `${player.nickname} bota ${droppedCards.length} carta${droppedCards.length !== 1 ? 's' : ''}`;
      } else {
        // Keep all cards (discard 0)
        player.pendingDiscardCards = [];
        r.state.lastAction = `${player.nickname} mantiene su mano`;
      }
    } else { // paso, única alternativa admitida al descarte
      player.isFolded = true;
      r.state.lastAction = `${player.nickname} se bota`;
      r.attemptManoRotation(client.sessionId, "Mano se bota en descarte");
      if (player.id === r.state.activeManoId) r.transferMano();
    }
    r.advanceTurnPhaseDescarte();
  } else if (r.state.phase === "APUESTA_4_CARTAS" || r.state.phase === "GUERRA" || r.state.phase === "CANTICOS"
      || r.state.phase === "GUERRA_JUEGO" || r.state.phase === "GUERRA_LATERAL") {
    const { action, amount } = message;
    const phase = r.state.phase;
    if (phase === 'APUESTA_4_CARTAS' && (r.pendingPasoJuegoPlayerId || player.declinedApuesta4Bet)) return;
    if (phase !== 'APUESTA_4_CARTAS' && (!player.connected || player.isWaiting || player.isFolded || player.isAllIn
        || r.pendingPasoJuegoPlayerId
        || (phase === 'GUERRA_JUEGO' && (player.declaredJuego !== true || player.declinedGuerraJuegoBet))
        || (phase === 'GUERRA_LATERAL' && (!r.isDeclarationLateralContender(player) || player.declinedGuerraJuegoBet)))) return;
    const advanceNext = () => r.advanceTurnBetting(
      undefined,
      r.getNextPhaseCallback(phase)
    );

    if (!["paso", "voy", "igualar", "resto"].includes(action)) {
      console.log(`[MesaRoom] Acción inválida '${action}' de ${player.nickname} en fase ${phase}. Rechazada.`);
      return;
    }
    if (action === 'voy' && !validateBetAmount(amount)) {
      client.send('error', { message: 'El importe de la apuesta no es válido' });
      return;
    }
    if (action === 'voy' && player.chips > 0
        && player.roundBet + Math.min(amount, player.chips) <= r.state.currentMaxBet) {
      client.send("error", { message: `La apuesta debe superar $${(r.state.currentMaxBet / 100).toLocaleString()}` });
      return;
    }

    const debit = async (cents: number, kind: string): Promise<'applied' | 'insufficient' | 'stop'> => {
      if (phase === 'GUERRA_LATERAL' && r.state.pot - r.state.reservedMainPot + cents > MAX_LEDGER_ENTRY_CENTS) {
        r.startTurnTimer();
        client.send('error', { message: 'La apuesta supera el límite del pozo lateral.' });
        return 'stop';
      }
      const gameId = r.currentGameId;
      const lateralDecision = r.state.lateralDecision;
      const operationId = `bet-${gameId}-${player.id}-${phase}-${kind}${r.currentTimeline.length}`;
      let result: Awaited<ReturnType<typeof SupabaseService.recordBet>> | undefined;
      if (phase === 'APUESTA_4_CARTAS') beginOpeningDebit(r, player.supabaseUserId);
      else r.ledgerWritesInFlight += 1;
      try {
        result = await SupabaseService.recordBet(player.supabaseUserId, cents, gameId, undefined,
          { recoveryWriter: r.recoveryWriter, roomId: r.roomId, tableName: r.metadata?.tableName, phase, operationId });
      } catch (cause) {
        result = { success: false, uncertain: true, error: String(cause) };
      } finally {
        if (phase !== 'APUESTA_4_CARTAS') r.ledgerWritesInFlight -= 1;
      }
      if (r.isDisposedForJoin || r.hasPendingHandCancellation() || r.financialReviewLocked || r.recoveryLocked || r.currentGameId !== gameId) return 'stop';
      const current = phase === 'GUERRA_LATERAL' ? r.resolveDeclarationLateralPlayer(player) : r.state.players.get(player.id) === player ? player : undefined;
      const sameTurn = current && r.state.phase === phase && r.state.turnPlayerId === current.id
        && (phase !== 'GUERRA_LATERAL' || r.state.lateralDecision === lateralDecision);
      if (!result || result.uncertain || result.requiresReview || (result.success
          && (!sameTurn || current.chips < cents))) {
        r.lockForFinancialReview('Mesa bloqueada: no se pudo conciliar la apuesta.');
        void AlertService.recoveryManualReview(gameId, r.roomId).catch(() => undefined);
        return 'stop';
      }
      // No borrar por posición final. Otro evento puede llegar durante la RPC.
      if (!result.success && (!sameTurn || !result.isBalanceError) && r.currentTimeline[eventIdx] === event) {
        r.currentTimeline.splice(eventIdx, 1);
        r.snapshotBuilder.discardEvent(eventIdx);
        void r.persistRecoveryCheckpoint();
      }
      if (!sameTurn) return 'stop';
      player = current;
      if (!result.success) {
        if (result.isBalanceError) return 'insufficient';
        r.startTurnTimer();
        client.send('error', { message: 'No se pudo registrar tu apuesta. Intenta de nuevo.' });
        return 'stop';
      }
      return 'applied';
    };

    r.clearTurnTimer();

    const event = { event: 'action', phase, player: client.sessionId, action, amount, time: Date.now(), rng_state: r.getRngState() };
    const eventIdx = r.currentTimeline.length;
    r.recordEvent(event);

    if (action === "paso") {
      if (r.state.currentMaxBet === 0 || player.roundBet >= r.state.currentMaxBet) {
        // Check: nadie ha apostado o ya igualamos
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} pasa (check)`;
      } else if (phase === "GUERRA_JUEGO" || phase === 'GUERRA_LATERAL') {
        // GUERRA_JUEGO: declinar la apuesta extra sin perder elegibilidad de showdown
        player.hasActed = true;
        player.declinedGuerraJuegoBet = true;
        r.state.lastAction = `${player.nickname} pasa (no iguala)`;
        console.log(`[MesaRoom] ${player.nickname} declina apuesta extra en GUERRA_JUEGO — sigue al showdown`);
      } else {
        // Hay apuesta activa y no hemos igualado

        const hand = evaluateHand(player.cards);
        if (hand.type !== 'NINGUNA') {
          // Resolución inmediata: preguntar Llevo Juego / No Llevo ahora mismo
          r.pendingPasoJuegoPlayerId = client.sessionId;
          r.pendingPasoJuegoPhase = phase;
          client.send('paso-juego-choice', { hasJuego: true, handType: hand.type });
          r.state.lastAction = `${player.nickname} decide si lleva juego...`;
          if (phase === 'APUESTA_4_CARTAS') r.startTurnTimer();
          console.log(`[MesaRoom] ${player.nickname} paso definitivo con juego (${hand.type}) en ${phase} — esperando decisión inmediata`);
          // NO llamar advanceNext() — turn queda en este jugador hasta que responda
          return;
        } else {
          // No tiene juego: fold inmediato + recoger cartas al naipe
          const wasMano = player.id === r.state.activeManoId;
          player.isFolded = true;
          player.hasActed = true;
          r.state.lastAction = `${player.nickname} se bota`;

          // Recoger cartas del jugador al naipe
          r.collectPlayerCards(client.sessionId, phase === 'APUESTA_4_CARTAS' && wasMano && r.seatOrder.length === 7);

          r.attemptManoRotation(client.sessionId, "Mano se bota en apuestas");
          if (wasMano) r.transferMano();
        }
      }
      await advanceNext();

    } else if (action === "voy") {
      r.pasoPendienteIds.delete(client.sessionId);
      const actualBet = Math.min(amount, player.chips);
      if (actualBet <= 0) {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} no tiene fichas y se bota`;
        r.attemptManoRotation(client.sessionId, "Mano sin fichas en apuestas");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      const receipt = await debit(actualBet, '');
      if (receipt === 'stop' || r.financialReviewLocked || r.recoveryLocked) return;
      if (receipt === 'insufficient') {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} se bota (fondos insuficientes)`;
        r.attemptManoRotation(client.sessionId, "Mano sin fondos en apuestas");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      player.chips -= actualBet;
      player.isAllIn = player.chips === 0;
      player.roundBet += actualBet;
      player.totalMainBet += actualBet;
      r.state.pot += actualBet;
      r.state.currentMaxBet = player.roundBet;
      r.state.highestBetPlayerId = player.id;
      player.hasActed = true;
      r.state.lastAction = `${player.nickname} va $${(actualBet / 100).toLocaleString()}`;
      r.persistRecoveryCheckpoint();
      if (phase !== 'GUERRA_LATERAL') r.markDisconnectedAsImplicitAllIn();
      await advanceNext();

    } else if (action === "igualar") {
      r.pasoPendienteIds.delete(client.sessionId);
      const callAmount = r.state.currentMaxBet - player.roundBet;
      if (callAmount <= 0) {
        player.hasActed = true;
        await advanceNext();
        return;
      }
      const actualCall = Math.min(callAmount, player.chips);
      if (actualCall <= 0) {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} no tiene fichas y se bota`;
        r.attemptManoRotation(client.sessionId, "Mano sin fichas al igualar");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      const receipt = await debit(actualCall, 'call-');
      if (receipt === 'stop' || r.financialReviewLocked || r.recoveryLocked) return;
      if (receipt === 'insufficient') {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} se bota (fondos insuficientes)`;
        r.attemptManoRotation(client.sessionId, "Mano sin fondos al igualar");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      player.chips -= actualCall;
      player.isAllIn = player.chips === 0;
      player.roundBet += actualCall;
      player.totalMainBet += actualCall;
      r.state.pot += actualCall;
      if (actualCall < callAmount) {
        // Couldn't fully call → implicit all-in
        r.state.lastAction = `${player.nickname} iguala parcial $${(actualCall / 100).toLocaleString()} (resto)`;
      } else {
        r.state.lastAction = `${player.nickname} iguala $${(actualCall / 100).toLocaleString()}`;
      }
      player.hasActed = true;
      r.persistRecoveryCheckpoint();
      await advanceNext();

    } else { // resto, última acción admitida
      r.pasoPendienteIds.delete(client.sessionId);
      const allInAmount = player.chips;
      if (allInAmount <= 0) {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} no tiene fichas y se bota`;
        r.attemptManoRotation(client.sessionId, "Mano sin fichas para resto");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      const receipt = await debit(allInAmount, 'all-in-');
      if (receipt === 'stop' || r.financialReviewLocked || r.recoveryLocked) return;
      if (receipt === 'insufficient') {
        player.isFolded = true;
        player.hasActed = true;
        r.state.lastAction = `${player.nickname} se bota (fondos insuficientes)`;
        r.attemptManoRotation(client.sessionId, "Mano sin fondos para resto");
        if (player.id === r.state.activeManoId) r.transferMano();
        await advanceNext();
        return;
      }
      player.chips -= allInAmount;
      player.roundBet += allInAmount;
      player.totalMainBet += allInAmount;
      r.state.pot += allInAmount;
      player.isAllIn = true;
      if (player.roundBet > r.state.currentMaxBet) {
        r.state.currentMaxBet = player.roundBet;
        r.state.highestBetPlayerId = player.id;
      }
      player.hasActed = true;
      r.state.lastAction = `${player.nickname} va RESTO $${(allInAmount / 100).toLocaleString()}`;
      r.persistRecoveryCheckpoint();
      if (phase !== 'GUERRA_LATERAL') r.markDisconnectedAsImplicitAllIn();
      await advanceNext();
    }
  }
}
