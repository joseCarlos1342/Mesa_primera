// Mutaciones puntuales en una copia desechable. Nunca se edita el checkout.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const mutations = [
  ['index', 'await close("salas",', 'void close("salas",', 'CrashProcessHandlers', 'espera las salas al reiniciar'],
  ['rooms/MesaRoom', 'this.preservingHandOnShutdown = true;', 'this.preservingHandOnShutdown = false;', 'MesaRoomBoundaries', 'espera la última captura y conserva los tres asientos'],
  ['rooms/MesaRoom', 'return this.recoveryCheckpointQueue.then(() => undefined);', 'return;', 'MesaRoomBoundaries', 'espera la última captura y conserva los tres asientos'],
  ['rooms/MesaRoom', 'if (!canContinue() || !rows.every(recipient))', 'if (!canContinue())', 'MesaRoomBoundaries', 'no cierra si cambia la mano en el último recibo (aporte distinto)'],
  ['rooms/MesaRoom', 'if (!await this.requestGameClosure(gameId))', 'if (false)', 'MesaRoomBoundaries', 'no vuelve al lobby sin cierre confirmado tras devolver (rechazo)'],
  ['rooms/MesaRoom', 'if (this.closedGameId === gameId) return true;', '', 'MesaRoomBoundaries', 'el fin sin replay conserva el acuse'],
  ['rooms/MesaRoom', 'this.recoveryGameSessionReady ? this.finishPublishedHand(this.adminHandId) : undefined', 'undefined', 'MesaRoomBoundaries', 'el fin sin replay solicita el cierre del premio'],
  ['rooms/MesaRoom', 'if (closing && !await closing) return;', '', 'MesaRoomBoundaries', 'el fin sin replay confirma la partida antes de volver al lobby: confirmado'],
  ['rooms/MesaRoom', 'if (!finished) {', 'if (false) {', 'MesaRoomBoundaries', 'el fin sin replay confirma la partida antes de volver al lobby: sin acuse'],
  ['rooms/commands/PlayerActionCommand', 'Number.isSafeInteger(amount)', 'Number.isInteger(amount)', 'invariants', 'la cola rechaza importes inválidos'],
  ['rooms/commands/PlayerActionCommand', 'uniqueDroppedCards.size === droppedCards.length', 'true', 'invariants', 'el descarte solo consume cartas'],
  ['rooms/core/PotManager', 'p.eligible !== false', 'true', 'invariants', 'conserva los aportes al formar pozos'],
  ['rooms/core/PotManager', '(level - prevLevel) * contributors.length', '(level - prevLevel) * eligible.length', 'invariants', 'conserva los aportes al formar pozos'],
  ['rooms/commands/PlayerActionCommand', "if (action === 'voy' && !validateBetAmount(amount))", "if (action === 'voy' && !Number.isInteger(amount))", 'invariants', 'la cola rechaza importes inválidos sin consumir el turno en GUERRA'],
  ['rooms/commands/PlayerActionCommand', 'if (message.amount !== undefined && !validateBetAmount(message.amount)) {', 'if (message.amount !== undefined && !validateBetAmount(message.amount)) { r.clearTurnTimer();', 'invariants', 'la cola rechaza importes inválidos sin consumir el turno en PIQUE'],
  ['rooms/commands/PlayerActionCommand', 'beginOpeningDebit(room, userId);', '', 'PlayerActionValidation', 'una salida con débito real pendiente conserva la evidencia en PIQUE'],
  ['rooms/commands/PlayerActionCommand', "if (phase === 'APUESTA_4_CARTAS') beginOpeningDebit(r, player.supabaseUserId);", "if (phase === 'APUESTA_4_CARTAS') r.ledgerWritesInFlight += 1;", 'PlayerActionValidation', 'una salida con débito real pendiente conserva la evidencia en APUESTA_4_CARTAS'],
  ["rooms/MesaRoom", "if (!this.state) return;", "", "MesaRoomBoundaries", "el parche anterior al alta"],
  ["rooms/MesaRoom", "if (this.roomDisposed) throw new Error(\"Sala cerrada durante la recuperación\");", "", "MesaRoomBoundaries", "descarta el relevo si el ledger responde después del cierre"],
  ["rooms/core/ConnectionManager", "if (r.isDisposedForJoin) throw new Error(\"Sala cerrada durante la supervisión\");", "", "MesaRoomBoundaries", "una autorización de supervisión tardía"],
  ["rooms/core/ConnectionManager", "\n  if (r.isDisposedForJoin || r.state.players.get(client.sessionId) !== newPlayer) {", "\n  if (r.state.players.get(client.sessionId) !== newPlayer) {", "MesaRoomBoundaries", "no difunde cartas ni registra el asiento tras cerrar durante la consulta de voz (nuevo)"],
  ["rooms/core/ConnectionManager", "\n    if (r.isDisposedForJoin || r.state.players.get(client.sessionId) !== newPlayer) {", "\n    if (r.state.players.get(client.sessionId) !== newPlayer) {", "MesaRoomBoundaries", "no difunde cartas ni registra el asiento tras cerrar durante la consulta de voz (usuario-a)"],
  ["rooms/core/ConnectionManager", "if (r.isDisposedForJoin) throw new Error(\"Sala cerrada durante el ingreso\");", "", "MesaRoomBoundaries", "no restaura la presencia ni reserva otra plaza"],
  ["rooms/core/ConnectionManager", "options.returnOnly === true && (!existingPlayerEntry || existingPlayerEntry[1].connected)", "false", "MesaRoomBoundaries", "una solicitud de retorno sin reserva"],
  ["rooms/core/ConnectionManager", " || existingPlayerEntry[1].connected", "", "MesaRoomBoundaries", "el reintento automático tardío"],
  ["rooms/core/ConnectionManager", "!r.isDisposedForJoin && roomPending.get", "roomPending.get", "MesaRoomBoundaries", "el retorno nativo pendiente de voz"],
  ['index', 'exitCode = Math.max(exitCode, requestedCode);', 'if (!shuttingDown) exitCode = requestedCode;', 'CrashProcessHandlers', 'una caída durante el drenaje'],
  ['services/community', 'await answer(search.key, invitation.id);', '', 'community-socket', 'no entrega condiciones obsoletas cuando cambia la entrada'],
  ['rooms/RecoveredDiscardRoom', 'if (connected.length !== this.roster.size) return;', '', 'SupabaseRecovery', 'el reparto espera al último transporte'],
  ['rooms/commands/TransferCommand', 'if (!recorded)', 'if (true)', 'TransferCommand', 'reconoce el mismo recibo aunque el primer débito'],
  ['rooms/commands/TransferCommand', 'if (delta === null && findSessionByUserId(room, senderUserId))', 'if (false)', 'TransferCommand', 'dos lecturas fallidas del débito'],
  ['services/SupabaseService', ".eq('operation_id', input.operationId)\n        .eq('origin', 'table')", ".eq('origin', 'table')", 'SupabaseBoundary', 'solo reconoce la transferencia ya asentada'],
['rooms/commands/ShowdownCommand', 'if (!player || !player.passedWithJuego) return;', 'if (!player || !player.passedWithJuego) return r.clearTurnTimer();', 'ShowdownCommand', 'rechazar Llevo Juego sin haber pasado'],
  ['rooms/commands/TransferCommand', 'recipient?.supabaseUserId === recipientUserId', 'recipient', 'TransferCommand', 'no publica la transferencia en un asiento obsoleto tras otro usuario'],
  ['rooms/core/WalletSync', 'client?.sessionId === sessionId && ', '', 'TransferCommand', 'no publica la transferencia en un asiento obsoleto tras transporte ajeno'],
  ['rooms/core/WalletSync', ' && !room.spectators.has(sessionId)', '', 'TransferCommand', 'no publica la transferencia en un asiento obsoleto tras espectador'],
  ['rooms/core/WaitingRoomVotes', 'if (ballot.choice !== "wait" && ballot.choice !== "no_wait") continue;', '', 'WaitingRoomVotes', 'una opción desconocida no consume el primer voto válido'],
  ['rooms/commands/ShowdownCommand', "r.forcedShowdownRevealWinnerId && (r.state.pot > 0 || r.state.piquePot > 0)", "r.forcedShowdownRevealWinnerId && r.state.pot > 0", 'ShowdownCommand', 'una muestra sin ganador verificable protege el principal 0 y el pique 500'],
  ['rooms/commands/ShowdownCommand', 'if (!player && r.state.piquePot > 0) return r.lockForUnpayablePot();', '', 'ShowdownCommand', 'sin titular para Llevo Juego solo continúa'],
  ['rooms/core/PotManager', 'room.openingBetInFlightUserId === player.supabaseUserId', 'false', 'PotManager', 'durante la apertura solo retiene la identidad'],
  ['rooms/core/PotManager', "pendingShowdownData && !player.isWaiting", 'pendingShowdownData', 'PotManager', 'conserva al jugador del pique integrado'],
  ['services/LiveKitAuthorizationService', "{ ok: true, authorized: true, role: 'admin_spectator' }", "{ ok: true, ...result }", 'LiveKitAuthorizationService', 'el permiso de espectador nunca incluye cartas'],
  ['services/LiveKitAuthorizationService', "typeof body.roomId !== 'string' || ", '', 'LiveKitAuthorizationService', 'rechaza identificadores sin texto'],
  ['services/voice-removals', 'if (running) return;', '', 'LiveKitModerationService', 'un proveedor lento no solapa dos lotes'],
  ['rooms/voice-authorization', 'identity && previous.supabaseUserId === next.supabaseUserId', 'identity', 'voice-authorization', 'transfiere la voz solo al mismo usuario'],
  ['rooms/RecoveredDiscardRoom', 'if (capture.checkpointVersion < this.latestVersion) return false;', '', 'SupabaseRecovery', 'descarta lecturas anteriores sin reenviar cartas'],
  ['rooms/RecoveredDiscardRoom', "if (!mano) throw new Error('Descarte no disponible');", 'if (!mano) return;', 'SupabaseRecovery', 'no habilita descartes sin Mano'],
  ['rooms/RecoveredDiscardRoom', "if (this.live(client)) client.send('recovery-unavailable',{});", "client.send('recovery-unavailable',{});", 'SupabaseRecovery', 'solo entrega el error de la operación'],
  ['services/RecoverySuccessor', 'mano.publicState.cardCount !== 4 || new Set(pending).size !== pending.length ||', 'mano.publicState.cardCount !== 4 ||', 'SupabaseRecovery', 'rechaza partidas sin estado y descartes duplicados'],
  ['index','exitCode = 1;', 'exitCode = 0;', 'CrashProcessHandlers','si una cola falla igualmente cierra'],
  ['index','}, 30_000);', '}, 29_999);', 'CrashProcessHandlers', 'si Socket.IO no cierra el plazo'],
  ['services/community', 'live.entry !== invitation.entry', 'false', 'community-socket', 'no entrega condiciones obsoletas'],
  ['services/community', "if (outside(client)) client.emit('answered', invite.id)", "client.emit('answered', invite.id)", 'community-socket', 'rechazar una invitación solo avisa'],
  ['services/community', "if (event === 'voice:join' && generation !== socket.data.voiceGeneration) return;", '', 'community-socket', 'salir de voz durante la comprobación previa'],
  ['services/onesignal', "typeof responseBody.id !== 'string' || responseBody.id.trim() === ''", '!responseBody.id', 'onesignal', 'no confirma una respuesta sin identificador válido'],
  ['services/notification-dispatcher', ".eq('claim_token', row.claim_token)", '', 'notification-dispatcher', 'clasifica el fallo del intento'],
  ['services/notification-dispatcher', 'row.attempts >= MAX_ATTEMPTS', 'row.attempts > MAX_ATTEMPTS', 'notification-dispatcher', 'clasifica el fallo del intento 5'],
  ['rooms/MesaRoom', '!connectedPlayer(this, client) || player.isWaiting', 'player.isWaiting', 'MesaRoomBoundaries', 'no envía cartas a un transporte incorrecto (observador)'],
  ['rooms/MesaRoom', 'client.sessionId !== sessionId || !connectedPlayer(this, client)', '!connectedPlayer(this, client)', 'MesaRoomBoundaries', 'no envía cartas a un transporte incorrecto (sesión ajena)'],
  ['rooms/core/DealParticipants', 'if (dealt.has(card)) return lockInterruptedDeal(room);', '', 'SorteoPhase', 'el pique no abre apuestas si dos jugadores'],
  ['rooms/core/DealParticipants', 'if (!player.connected) waiting = true;', '', 'SorteoPhase', 'COMPLETAR conserva el orden de reparto'],
  ['rooms/core/DealParticipants', 'count !== 2', 'count > 2', 'SorteoPhase', 'un pique incompleto conserva la carta'],
  ['rooms/phases/SorteoPhase', 'const playerIds = r.seatOrder;', 'const playerIds = Array.from(r.state.players.keys());', 'SorteoPhase', 'el sorteo conserva el asiento tras reingresar'],
  ['rooms/core/WalletSync', 'if (!rows) return null;', 'if (!rows) return 0;', 'WaitingRoomBroke', 'si el ledger falla (sin respuesta)'],
  ['rooms/core/WalletSync', 'if (row.sequence <= cursor', 'if (row.sequence < cursor', 'WalletSync', 'no aplica dos veces la misma fila del ledger'],
  ['rooms/core/WalletSync', 'void room.onPlayerChipsChanged?.(sessionId)?.catch', 'void Promise.resolve().catch', 'WalletSync', 'mantiene la recarga y reevalúa el asiento'],
  ['rooms/commands/AdminCommand', 'room.state.players.get(sessionId) === original', 'room.state.players.has(sessionId)', 'AdminCommand', 'sin identidad estable no retira al sustituto'],
  ['rooms/commands/AdminCommand', 'if (authorized && !authorized()) return false;', '', 'AdminCommand', 'no ejecuta la baja si cambia la autoridad'],
  ['rooms/commands/AdminCommand', 'value.expiresAt <= now', 'value.expiresAt < now', 'AdminCommand', 'un comprobante local expira a los treinta segundos'],
  ['rooms/commands/AdminCommand', 'confirmed?.removal ?? retireModeratedVoice', 'retireModeratedVoice', 'AdminCommand', 'dos confirmaciones simultáneas retiran un solo asiento'],
  ['rooms/commands/AdminCommand', 'if (moderator(room, client) === adminId) {', 'if (true) {', 'AdminCommand', 'completa el mandato sin enviar acuses a otra sesión tras cancelar (otro administrador)'],
  ['rooms/commands/PlayerActionCommand', 'const submit = () => SupabaseService.recordBet', 'const submit = async () => await SupabaseService.recordBet', 'PlayerActionValidation', 'publica el aporte al recibir el acuse'],
  ['rooms/commands/PlayerActionCommand', 'room.isDisposedForJoin || room.hasPendingHandCancellation()) return false;\n    const uncertain', 'room.hasPendingHandCancellation()) return false;\n    const uncertain', 'PlayerActionValidation', 'no reintenta ni ejecuta una apuesta tras desechar la sala en PIQUE'],
  ['rooms/commands/PlayerActionCommand', 'r.snapshotBuilder.discardEvent(eventIdx);\n        void r.persistRecoveryCheckpoint();', 'r.snapshotBuilder.discardEvent(eventIdx);', 'PlayerActionValidation', 'el último checkpoint excluye una apuesta denegada'],
  ['rooms/commands/PlayerActionCommand', 'pique.reopened !== room.piqueReopenActive', 'false', 'PlayerActionValidation', 'el pique en cola no se cobra al cambiar de reapertura'],
  ['rooms/commands/PlayerActionCommand', 'if (!sameTurn) return \'stop\';', '', 'PlayerActionValidation', 'un rechazo con saldo insuficiente'],
  ['rooms/commands/PlayerActionCommand', 'r.currentTimeline.splice(eventIdx, 1);', 'r.currentTimeline.pop();', 'PlayerActionValidation', 'al fallar la apuesta conserva el evento posterior'],
  ['services/ReplayV2', 'frame.eventIdx--;', '', 'PlayerActionValidation', 'al fallar la apuesta conserva el evento posterior'],
  ['rooms/commands/PlayerActionCommand', 'room.piqueRoundNo !== roundNo', 'false', 'PlayerActionValidation', 'un débito confirmado no se aplica a un contexto distinto (ronda)'],
  ['rooms/commands/PlayerActionCommand', 'if (uncertain && actingSeat()', 'if (false && actingSeat()', 'PlayerActionValidation', 'dos apuestas simultáneas y un acuse perdido'],
  ['rooms/core/WaitingRoom', 'if (result.remainingCents > 0)', 'if (false)', 'WaitingRoomBroke', 'un cobro parcial confirmado'],
  ['rooms/core/WaitingRoom', 'waitingSeats.get(player) === seat', 'true', 'WaitingRoomBroke', 'el cobro tardío de una deuda'],
  ['rooms/core/WaitingRoom', 'if (room.waitingRoom.brokeTimers.get(sessionId) !== timer) return;', '', 'WaitingRoomBroke', 'un vencimiento ya encolado'],
  ['rooms/core/WaitingRoom', 'inFlight.set(detached, pending);', '', 'WaitingRoomBroke', 'un recibo confirmado no resuelve'],
  ['rooms/core/ConnectionManager', 'appliedBefore === waiting.appliedDebtOperations.size', 'true', 'ConnectionManagerReconnection', 'el acreedor que vuelve con saldo anterior'],
  ['rooms/core/ConnectionManager', 'waiting.debtInFlight.size === 0', 'true', 'ConnectionManagerReconnection', 'el acreedor que vuelve con saldo actualizado'],
  ['rooms/core/ConnectionManager', 'if (!balanceCurrent())', 'if (false)', 'ConnectionManagerReconnection', 'tras salir no concede una plaza nueva'],
  ['rooms/core/ConnectionManager', 'roomPending.size === 0 && pendingReconnections.get(r) === roomPending', 'roomPending.size === 0', 'ConnectionManagerReconnection', 'la limpieza antigua no borra una tercera reserva'],
  ['rooms/core/ConnectionManager', 'client.ref === transport && ', '', 'ConnectionManagerReconnection', 'la consulta anterior no cierra ni notifica al nuevo transporte al terminar Redis'],
  ['rooms/core/ConnectionManager', 'if (roomPending.get(client.sessionId) === pending) reconnectedClient.leave', 'reconnectedClient.leave', 'ConnectionManagerReconnection', 'si Colyseus entrega un solo transporte para dos esperas'],
  ['rooms/core/ConnectionManager', 'roomPending.get(client.sessionId) === pending\n    && !pending.cancelled', '!pending.cancelled', 'ConnectionManagerReconnection', 'la reserva antigua no puede retirar al titular'],
  ['rooms/core/ConnectionManager', 'if (!ownsReservation()) return;', 'if (pending.cancelled) return;', 'ConnectionManagerReconnection', 'la reserva antigua no puede retirar al titular ni revelar cartas tras una nueva caída (vencimiento)'],
  ['rooms/MesaRoom', 'patches(clients.filter(client => !this.observers.has(client)), state, timing)', 'patches(clients, state, timing)', 'MesaRoomBoundaries', 'entrega el estado y sus parches únicamente al jugador'],
  ['rooms/MesaRoom', '? blank.getFullState(client, timing) : full(client, timing)', '? full(client, timing) : full(client, timing)', 'MesaRoomBoundaries', 'entrega el estado y sus parches únicamente al jugador'],
  ['rooms/MesaRoom', '!this.hasUniqueSeats(this.getPlayers().filter(p => !p.isWaiting))', '!this.hasUniqueSeats(remaining)', 'MesaRoomBoundaries', 'comprueba el asiento en gracia antes de volver a repartir'],
  ['rooms/MesaRoom', ' || !this.hasUniqueSeats(active)', '', 'MesaRoomBoundaries', 'exige la decisión del otro rival del lateral'],
  ['rooms/MesaRoom', '!this.hasUniqueSeats(contenders)', 'false', 'MesaRoomBoundaries', 'no omite el descarte de un jugador'],
  ['rooms/MesaRoom', 'if (!canContinue()) return noteInterrupted(rows.length);', '', 'MesaRoomBoundaries', 'conserva el último acuse si se pierde la mesa antes de publicar el pago final'],
  ['rooms/MesaRoom', 'return canContinue() || stop(plan.length);', 'return true;', 'MesaRoomBoundaries', 'conserva el último acuse si se pierde la mesa antes de publicar el pago intermedio'],
  ['rooms/MesaRoom', "(p.connected || this.state.phase === 'APUESTA_4_CARTAS')", 'p.connected', 'MesaRoomBoundaries', 'al terminar cuatro cartas mantiene el descarte'],
  ['rooms/MesaRoom', 'if (!canContinue()) return;\n    const saved = await this.persistRecoveryCheckpoint();', 'const saved = await this.persistRecoveryCheckpoint();', 'MesaRoomBoundaries', 'no inicia el cobro al perder la mesa'],
  ['rooms/MesaRoom', 'this.showdownAutoTimer !== timer || ', '', 'MesaRoomBoundaries', 'ignora la expiración de una muestra anterior tras rearmado'],
  ['rooms/MesaRoom', 'activePlayers.some(p => !seats.has(p.id))', 'activePlayers.some(p => !p.hasActed && !seats.has(p.id))', 'MesaRoomBoundaries', 'con un asiento inválido de voy'],
  ['rooms/MesaRoom', 'player && !player.isWaiting && !this.seatOrder.includes(id)', 'false', 'MesaRoomBoundaries', 'con un asiento inválido de pasador con derecho'],
  ['rooms/MesaRoom', 'message?.playerId !== undefined && message.playerId !== this.state.turnPlayerId', 'false', 'MesaRoomBoundaries', 'un cierre tardío de la primera muestra'],
  ['rooms/commands/ShowdownCommand', '.filter(p => !p.isFolded && !p.isWaiting);', '.filter(p => !p.isFolded && !p.isWaiting && p.connected);', 'MesaRoomBoundaries', 'tras muestra heredada conserva'],
  ['rooms/MesaRoom', 'if (!player || player.isWaiting || player.isFolded) return this.lockForUnpayablePot();', 'if (!player || player.isFolded) return this.lockForUnpayablePot();', 'MesaRoomBoundaries', 'reclamante inválido (en espera)'],
  ['rooms/phases/DeclararJuegoPhase', 'p.connected || !p.isAllIn', 'true', 'MesaRoomBoundaries', 'no reabre una declaración contra un único resto'],
  ['rooms/MesaRoom', "const keepRoster = phase === 'APUESTA_4_CARTAS' || this.isLateDecisionPhase;", "const keepRoster = phase === 'APUESTA_4_CARTAS';", 'MesaRoomBoundaries', 'GUERRA espera a quien aún no respondió'],
  ['rooms/MesaRoom', 'p.connected || this.isLateDecisionPhase', 'p.connected', 'MesaRoomBoundaries', 'al retirarse la Mano el siguiente titular'],
  ['rooms/MesaRoom', 'row.player = current;', '', 'MesaRoomBoundaries', 'publica el premio showdown una vez'],
  ['rooms/MesaRoom', 'p !== winner && !p.isWaiting && !p.isFolded', 'p !== winner && p.connected && !p.isWaiting && !p.isFolded', 'MesaRoomBoundaries', 'no admite una orden de premio único'],
  ['rooms/phases/ShowdownPhase', '(r.isLateDecisionPhase && p.hasActed) || p.connected || p.isAllIn', 'p.connected || p.isAllIn', 'MesaRoomBoundaries', 'incluye al rival que ya igualó'],
  ['rooms/core/ConnectionManager', 'r.isLateDecisionPhase || mainDepartureRequiresReview', 'mainDepartureRequiresReview', 'MesaRoomBoundaries', 'al salir voluntariamente con aporte'],
  ['rooms/core/ConnectionManager', 'sendDeclarationOption(client, player);', 'void 0;', 'MesaRoomBoundaries', 'tras desconexión nativa entrega la opción manual'],
  ['rooms/MesaRoom', 'row.userId.trim() && recipient(row)', 'recipient(row)', 'MesaRoomBoundaries', 'detiene todo el cierre antes del primer premio'],
  ['rooms/MesaRoom', 'this.state.piquePot !== totalPique || ', '', 'MesaRoomBoundaries', 'no confirma la segunda parte si cambia el estado de pozo'],
  ['rooms/MesaRoom', 'const remaining = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting);', 'const remaining = this.getPlayers().filter(p => !p.isFolded && !p.isWaiting && p.connected);', 'MesaRoomBoundaries', 'no liquida el principal de un rival en gracia por desconexión durante el pago'],
  ['rooms/MesaRoom', 'this.resolveBetParticipant(original) : observation', 'player : observation', 'MesaRoomBoundaries', 'al devolver el principal verifica el asiento tras retiro'],
  ['rooms/MesaRoom', 'if (created !== true) {', 'if (created == null) {', 'MesaRoomBoundaries', 'no reparte ante un fallo de apertura por rechazo'],
  ['rooms/MesaRoom', 'offenderSessionId !== null && !offenderUserId?.trim()', 'offenderSessionId !== null && !offender', 'MesaRoomBoundaries', 'no convierte una sanción sin titular en un cierre general'],
  ['rooms/MesaRoom', '!Number.isSafeInteger(caller.amount) || ', '', 'MesaRoomBoundaries', 'rechaza el aporte sin enviarlo por fracción superior'],
  ['rooms/MesaRoom', 'response.userId !== undefined && this.state.players.get(playerId)?.supabaseUserId !== response.userId', 'false', 'MesaRoomBoundaries', 'impide que una respuesta previa cobre al sustituto'],
  ['rooms/MesaRoom', 'if (offenderUserId && !this.getPlayers().some(p => p.supabaseUserId === offenderUserId)) {', 'if (false) {', 'MesaRoomBoundaries', 'la cancelación no se redirige'],
  ['rooms/MesaRoom', 'result?.success !== true || result.uncertain || result.requiresReview', '!result?.success || result.uncertain || result.requiresReview', 'MesaRoomBoundaries', 'retiene la ronda sin cobrar al siguiente ante resultado textual'],
  ['rooms/MesaRoom', 'return player && betSnapshot(player);', 'return player;', 'MesaRoomBoundaries', 'al esperar al primer jugador protege el asiento del segundo por identidad cambiada'],
  ['rooms/MesaRoom', 'if (this.currentGameId !== gameId || this.roomDisposed || this.recoveryLocked || this.financialReviewLocked) return;', 'if (this.currentGameId !== gameId) return;', 'MesaRoomBoundaries', 'descarta la confirmación de una apertura al pasar a sala desechada'],
  ['rooms/MesaRoom', "if (result?.success !== true) error = String(result?.error ?? 'acuse ausente');", "if (!result?.success) error = String(result?.error ?? 'acuse ausente');", 'MesaRoomBoundaries', 'bloquea la devolución ante éxito textual'],
  ['rooms/MesaRoom', 'original.roundBet - matched !== amount || ', '', 'MesaRoomBoundaries', 'un estado diferente tras cambiar segunda apuesta'],
  ['rooms/MesaRoom', 'const players = [principal, ...contenders].map(betSnapshot);', 'const players = [principal, ...contenders];', 'MesaRoomBoundaries', 'si se altera cartas del rival'],
  ['rooms/MesaRoom', 'const levels = [lateral.principalStake, contenders[0].totalMainBet];', 'const levels = this.mainPotLevels();', 'MesaRoomBoundaries', 'descuenta el aporte completo del ganador'],
  ['rooms/core/ConnectionManager', 'room.turnTimer?.active === false && !room.state.adminPaused', 'room.turnTimer?.active === true && !room.state.adminPaused', 'MesaRoomBoundaries', 'retoma una revelación vencida'],
  ['rooms/MesaRoom', 'Math.max(0, this.seatOrder.indexOf(this.state.activeManoId))', '0', 'MesaRoomBoundaries', 'no salta el pique si falta el asiento'],
  ['rooms/MesaRoom', 'if (!p || p.isWaiting || p.isFolded || p.hasActed) continue;', 'if (!p || p.isFolded || p.hasActed) continue;', 'MesaRoomBoundaries', 'nunca entrega el turno a quien está en espera'],
  ['rooms/MesaRoom', 'player.supabaseUserId?.trim() !== payer.userId || ', '', 'MesaRoomBoundaries', 'incidencia de asiento o de saldo (pagador)'],
  ['rooms/MesaRoom', ' || player.chips < payer.chargedCents', '', 'MesaRoomBoundaries', 'incidencia de asiento o de saldo (saldo)'],
  ['rooms/MesaRoom', 'winner.supabaseUserId?.trim() !== pending.winnerUserId || ', '', 'MesaRoomBoundaries', 'incidencia de asiento o de saldo (ganador)'],
  ['rooms/MesaRoom', '(actor?.supabaseUserId || actor) !== owner', 'actor !== currentPlayer', 'MesaRoomBoundaries', 'restaura la sesión con retirada previa'],
  ['services/SupabaseService', '|| data.win_result.ledger_id === data.rake_result.ledger_id', '', 'SupabaseBoundary', 'no confirma un pago con identificador de asiento duplicado'],
  ['services/SupabaseService', '|| data.win_result.balance_after !== data.rake_result.balance_before', '', 'SupabaseBoundary', 'no confirma un pago con saldo no encadenado'],
  ['services/SupabaseService', '|| data.balance_after !== data.rake_result.balance_after', '', 'SupabaseBoundary', 'no confirma un pago con saldo final incoherente'],
  ['rooms/MesaRoom', 'this.turnTimer !== timer || ', '', 'MesaRoomBoundaries', 'descarta la autoacción anterior al cambiar rearme'],
  ['rooms/MesaRoom', 'confirmed = receipt?.success === true;', 'confirmed = true;', 'MesaRoomBoundaries', 'sin acuse positivo'],
  ['rooms/MesaRoom', 'recoveryWriter: this.recoveryWriter, operationId, requireReceipt: true', 'recoveryWriter: this.recoveryWriter, operationId, requireReceipt: false', 'MesaRoomBoundaries', 'exige un recibo individual'],
  ['rooms/MesaRoom', 'this.closingAwardsInFlight || this.closingRefundInFlight || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;\n    const gameId', 'this.closingRefundInFlight || this.financialReviewLocked || this.recoveryLocked || this.roomDisposed) return;\n    const gameId', 'MesaRoomBoundaries', 'al recibir dos órdenes'],
  ['services/SupabaseService', ' || seen.has(debtId)', '', 'SupabaseFinancialFlows', 'recibo incoherente (deuda duplicada)'],
  ['rooms/MesaRoom', ' || client.ref.readyState !== WebSocket.OPEN', '', 'MesaRoomBoundaries', 'espera el transporte vivo y confirma la nueva generación'],
  ['services/CrashRecoveryService', "process.env.MESA_AUTOMATIC_RECOVERY === 'true'", 'true', 'CrashRecoveryService', 'con la recuperación apagada deja constancia'],
  ['services/CrashRecoveryService', 'await this.markManualReview(checkpoint, reason);\n    return false;', 'return true;', 'recovery-boundary', 'ante una lectura parcial'],
  ['services/CrashRecoveryService', 'room.clientMap.get(client.sessionId)!==client', '!room.clientMap.has(client.sessionId)', 'recovery-boundary', 'exige al actor del turno'],
  ['app.config', 'if (!requireInternalReplayAccess(req, res)) return;\n            const replay =', 'const replay =', 'engine-http', 'una sesión de administrador'],
  ['rooms/combinations', 'index < remainder', 'index <= remainder', 'invariants', 'conserva cada centésima'],
  ['rooms/commands/RoomLifecycleCommand', 'room.spectators.has(id) || ', '', 'invariants', 'no entrega cartas'],
  ['rooms/core/ConnectionManager', 'allowReconnection(client, 60)', 'allowReconnection(client, 59)', 'ConnectionManagerReconnection', 'Colyseus decide la reserva en PIQUE a los 59999'],
  ['services/SupabaseService', 'result.operation_id !== operationId || ', '', 'SupabaseFinancialFlows', 'recibo incoherente (operación ajena)'],
]

const tmp = mkdtempSync(join(tmpdir(), 'mesa-mutaciones-'))
const root = join(tmp, 'apps/game-server')
let sequence = 0
function test(files, expected) {
  const out = join(tmp, expected ? (++sequence)+'-'+files[0]+'.json' : 'control.json')
  const child = spawnSync('pnpm', ['--filter', 'game-server', 'exec', 'vitest', 'run',
    '--root', root, '--no-cache', '--maxWorkers=1', '--reporter=json', '--outputFile='+out,
    ...files.map(file => file + '.test.ts')], {timeout:120000,stdio:'inherit'})
  if (child.error || child.signal) throw child.error ?? new Error(child.signal)
  const result = JSON.parse(readFileSync(out,'utf8'))
  const cases = result.testResults.flatMap(s => s.assertionResults)
  if (!expected) {
    const failed = cases.filter(c => c.status !== 'passed')
    if (child.status !== 0 || !cases.length || failed.length) {
      const detail = failed.map(c => c.fullName).concat(result.testResults
        .filter(s => s.status === 'failed' && !s.assertionResults.length).map(s => s.name))
      throw Error('Falló el control sin cambios en ' + detail.join(', '))
    }
    for (const [,,,file,title] of mutations) {
      if (!cases.some(c => c.fullName.includes(title))) throw Error('Falta el control de '+file+' '+title)
    }
    return
  }
  const killed = cases.find(c => c.status === 'failed' && c.fullName.includes(expected)
    && c.failureMessages.some(message =>
      // Vitest marca un .rejects resuelto como Error. Exigir también su marco de aserción.
      /^AssertionError:/.test(message) ||
      /^Error: promise resolved .* instead of rejecting\n\s+at _Assertion\.__VITEST_REJECTS__ \(/.test(message)))
  if (child.status !== 1 || !killed) throw Error('Mutación sin fallo de aserción confirmado en '+expected)
  process.stdout.write('Detectado por '+killed.fullName+'\n')
}
try {
  mkdirSync(root, {recursive:true})
  for (const name of ['src','package.json','tsconfig.json','vitest.config.ts']) {
    cpSync('apps/game-server/'+name, join(root,name), {recursive:true})
  }
  mkdirSync(join(root, 'node_modules'))
  for (const name of readdirSync('apps/game-server/node_modules')) {
    if (!name.startsWith('.')) symlinkSync(resolve('apps/game-server/node_modules', name), join(root, 'node_modules', name), 'dir')
  }
  symlinkSync(resolve('apps/web'), join(tmp,'apps/web'), 'dir')
  test([...new Set(mutations.map(row => row[3]))])
  for (const [source,before,after,file,title] of mutations) {
    const path = join(root,'src',source+'.ts')
    const original = readFileSync(path,'utf8')
    if (original.split(before).length !== 2) throw Error('Revisar punto de mutación en '+source)
    writeFileSync(path,original.replace(before,after))
    test([file], title)
    writeFileSync(path,original)
  }
} finally {
  rmSync(tmp,{recursive:true,force:true})
}
