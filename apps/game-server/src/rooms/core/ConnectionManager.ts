import { retireVoiceSeat } from '../../services/voice-removals';
import { detachVoiceSeat, transferVoiceSeat, voiceIdentity } from '../voice-authorization';
import { Client } from "colyseus";
import { sendDeclarationOption } from "../phases/DeclararJuegoPhase";
import { connectedPlayer, sendPendingPasoChoice } from "../commands/RoomLifecycleCommand";
import { handleDismissReveal } from "../commands/ShowdownCommand";
import type { MesaRoom } from "../MesaRoom";
import { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";
import { AlertService } from "../../services/AlertService";
import { LiveKitModerationService } from "../../services/LiveKitModerationService";
import { redis } from "../../services/redis";
import { MIN_BALANCE_CENTS, COLYSEUS_CONSENTED_CLOSE_CODE } from "./constants";
import { activeDealContains, discardDepartureRequiresReview, hasActiveDeal, lockInterruptedDeal, transferDealParticipant } from './DealParticipants';
import { hasWalletCursor, setWalletCursor, syncPlayerWallet } from './WalletSync';
import { registerTableSeat } from './TableSeats';
import { transferWaitingSeat } from './WaitingRoom';
import { mainDepartureRequiresReview, separatePiqueDepartureRequiresReview } from './PotManager';

/**
 * ConnectionManager — lift-and-shift de los métodos lifecycle `onJoin` y `onLeave`
 * de MesaRoom (Fase 3). Comportamiento idéntico al original. Fase 5 consolida
 * `MIN_BALANCE_CENTS` y `COLYSEUS_CONSENTED_CLOSE_CODE` en `./constants`.
 */

type RoomCtx = MesaRoom;

type PendingReconnection = { cancelled: boolean; reject?: () => void };
const pendingReconnections = new WeakMap<MesaRoom, Map<string, PendingReconnection>>();

// Colyseus cuenta la reserva nativa como conexión. Si se perdió el token, el
// titular necesita una conexión nueva para recuperar ese mismo asiento por userId.
function updateTransportLimit(room: MesaRoom, reservations: number): void {
  if (!room.isDisposedForJoin) room.maxClients = room.state.maxPlayers + reservations;
}

function requireFreeSeat(room: MesaRoom): void {
  if (room.state.players.size + room.spectators.size >= room.state.maxPlayers) throw new Error("Mesa llena");
}

/** Cancelar antes de retirar al jugador; la limpieza del jugador corresponde al llamador. */
export function cancelPendingPlayerReconnection(room: MesaRoom, sessionId: string): boolean {
  const pending = pendingReconnections.get(room)?.get(sessionId);
  if (!pending) return false;
  pending.cancelled = true;
  pending.reject?.();
  return true;
}

async function reapplyVoiceMute(room: MesaRoom, player: Player, client: Client): Promise<void> {
  const identity = player.supabaseUserId;
  if (!identity || !room.mutedPlayerIds.has(identity)) return;
  if (!process.env.REDIS_URL) {
    room.mutedPlayerIds.delete(identity);
    return;
  }
  // Colyseus puede redirigir client.ref a otro transporte durante la consulta.
  const transport = client.ref;
  const current = () => !room.isDisposedForJoin && client.ref === transport && room.state.players.get(client.sessionId) === player;
  let persisted = false;
  try {
    persisted = Boolean(await redis.get(`voice-muted:${room.roomId}:${identity}`));
  } catch {
    return;
  }
  if (!current() || !room.mutedPlayerIds.has(identity)) return;
  if (!persisted) {
    room.mutedPlayerIds.delete(identity);
    await LiveKitModerationService.unmuteParticipant(room.roomId, voiceIdentity(player));
    if (current() && !room.mutedPlayerIds.has(identity)) {
      client.send("admin:unmuted", { playerId: client.sessionId });
    }
    return;
  }
  await LiveKitModerationService.muteParticipant(room.roomId, voiceIdentity(player));
  if (current() && room.mutedPlayerIds.has(identity)) {
    client.send("admin:muted", { reason: "Silenciado por admin", muted: true });
  }
}

async function revokeVoiceParticipant(room: MesaRoom, player: Player): Promise<void> {
  if (!player.supabaseUserId) return;
  await retireVoiceSeat(room, player.supabaseUserId, detachVoiceSeat(room, player));
}

interface MesaMetadataLike {
  tableName?: string;
  minEntry?: number;
  minPique?: number;
  disabledChips?: number[];
  isCustom?: boolean;
}

// El asiento ya está validado. Si falla la entrega, request-resync puede
// repetirla sin impedir que el último jugador complete la recuperación.
function sendReconnectState(r: MesaRoom, player: Player, client: Client, mode: 'native' | 'replacement'): void {
  if (connectedPlayer(r, client) !== player) return;
  try {
    if (r.state.phase !== "LOBBY" && !player.isWaiting && (player.cards || mode === 'replacement')) {
      client.send("private-cards", player.cards ? player.cards.split(',').filter(Boolean) : []);
    }
    const meta = r.metadata as MesaMetadataLike;
    client.send("room-config", {
      ...(r.references && { references: { ...r.references, game: r.state.phase === 'LOBBY' ? undefined : r.references.game } }),
      disabledChips: meta?.disabledChips || [],
      minEntry: meta?.minEntry || MIN_BALANCE_CENTS,
      minPique: meta?.minPique || 500_000,
      isCustom: meta?.isCustom || false,
    });
  } catch {
    console.warn("[MesaRoom] No se pudo entregar el estado inicial de reconexión.");
  }
}

const NICKNAME_MAX_LENGTH = 30;
const AVATAR_ID_MAX_LENGTH = 40;

function normalizeNickname(value: unknown, fallback: string) {
  const raw = typeof value === "string" ? value : "";
  const sanitized = raw
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}_\- ]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NICKNAME_MAX_LENGTH);

  return sanitized || fallback;
}

function normalizeAvatarUrl(value: unknown) {
  if (typeof value !== "string") return "default";
  const avatar = value.trim();
  if (!avatar || avatar.length > AVATAR_ID_MAX_LENGTH) return "default";
  return /^[a-z0-9_-]+$/i.test(avatar) ? avatar : "default";
}

function normalizeJoinChips(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new Error("Saldo inválido");
  }
  return value;
}

export async function handleConnectionJoin(room: MesaRoom, client: Client, options: any): Promise<void> {
  const r: RoomCtx = room;

  // ── Spectator (admin) mode ──
  if (options.spectator === true) {
    // Validate supervision token for authorized spectator access
    const { valid, adminId } = await SupabaseService.validateSupervisionToken(
      options.supervisionToken,
      r.roomId
    );
    if (r.isDisposedForJoin) throw new Error("Sala cerrada durante la supervisión");
    if (!valid || !adminId) {
      throw new Error("Token de supervisión inválido o expirado (code: 4003)");
    }
    console.log(`[MesaRoom] Espectador (admin) conectado: ${client.sessionId}`);
    requireFreeSeat(r);
    r.spectators.set(client.sessionId, client);
    r.spectatorAdminIds.set(client.sessionId, adminId);
    // Spectators do NOT get a Player schema entry and NEVER receive private cards (Admin Blindness)
    client.send("spectator:joined", { roomId: r.roomId });
    const mutedPlayerIds = Array.from(r.state.players.values())
      .filter((player) => r.mutedPlayerIds.has(player.supabaseUserId || player.id))
      .map((player) => player.id);
    client.send("admin:moderation-state", { mutedPlayerIds });
    // Notify all players that an admin is watching
    r.broadcast("admin:status", { active: true, count: r.spectators.size });
    return;
  }

  if (r.financialReviewLocked) throw new Error("Sala bloqueada para revisión financiera manual");
  if (r.recoveryLocked && (!options.userId || !r.recoveryRosterUserIds.includes(options.userId))) {
    throw new Error("Sala en recuperación: solo puede volver el roster original");
  }

  // La lectura puede ser anterior o posterior al cobro. Solo el acuse
  // aplica la banda a los asientos existentes. Una plaza nueva necesita
  // una lectura que no se solape con ese cambio.
  const waiting = r.waitingRoom;
  const appliedBefore = waiting.appliedDebtOperations.size;
  const balanceCurrent = () => waiting.debtInFlight.size === 0
    && appliedBefore === waiting.appliedDebtOperations.size;
  const requestedNickname = normalizeNickname(options.nickname, `Jugador_${client.sessionId}`);
  const avatarUrl = normalizeAvatarUrl(options.avatarUrl);
  const requestedChips = normalizeJoinChips(options.chips ?? 0);
  let chips = requestedChips;
  let walletCursor: number | null = null;
  if (process.env.NODE_ENV !== 'test' && !process.env.VITEST && options.userId) {
    const snapshot = await SupabaseService.getWalletSnapshot(options.userId);
    if (snapshot === null) {
      throw new Error('No se pudo verificar el saldo de la cuenta');
    }
    chips = snapshot.balanceCents;
    walletCursor = snapshot.cursor;
  }
  const deviceId = options.deviceId;

  // ── Sanction enforcement: block players with active game/full/permanent sanctions ──
  if (options.userId) {
    const access = await SupabaseService.checkTableAccess(options.userId);
    if (access.blocked) {
      throw new Error(
        `Acceso denegado: ${access.reason || 'sanción activa'} (code: 4004)`
      );
    }
  }

  if (r.financialReviewLocked) throw new Error("Sala bloqueada para revisión financiera manual");

  if (r.isDisposedForJoin) throw new Error("Sala cerrada durante el ingreso");
  const playerEntries = Array.from(r.state.players.entries()) as Array<[string, Player]>;
  if (!options.userId && deviceId && playerEntries.some(([, player]) => !player.supabaseUserId && player.deviceId === deviceId)) {
    throw new Error('No se puede recuperar una sesión sin identidad verificada');
  }
  // La restauración de un ghost requiere identidad estable verificada por onAuth.
  console.log(`[MesaRoom] onJoin: buscando ghost para deviceId=${deviceId}, userId=${options.userId}. Players: ${playerEntries.map(([id, p]) => `${p.nickname}(${id},dev=${p.deviceId},uid=${p.supabaseUserId},conn=${p.connected})`).join(', ')}`);

  const existingPlayerEntry = playerEntries.find(
    ([_, p]) => options.userId && p.supabaseUserId === options.userId
  );
  if (options.returnOnly === true && (!existingPlayerEntry || existingPlayerEntry[1].connected)) {
    throw new Error("No hay una reserva vigente para tu cuenta.");
  }
  if (r.recoveryLocked && (!existingPlayerEntry || !r.recoveryRosterUserIds.includes(options.userId))) {
    throw new Error('Sala en recuperación: no hay un asiento recuperable para esta identidad');
  }

  if (existingPlayerEntry) {
    const recoveringSeat = r.recoveryLocked;
    const [oldSessionId, oldPlayer] = existingPlayerEntry;
    console.log(`[RECONNECT:GHOST] ${oldPlayer.nickname} (${oldSessionId}→${client.sessionId}), connected=${oldPlayer.connected}, phase=${r.state.phase}, hasCards=${!!oldPlayer.cards}, dealerId=${r.state.dealerId}, activeManoId=${r.state.activeManoId}`);

    // Capturar el socket viejo; cerrarlo solo tras retirar oldSessionId de state.players
    // para que un cierre sincrónico no dispare una baja consentida del asiento restaurado.
    const oldClient = oldPlayer.connected
      ? r.clients.find((c: Client) => c.sessionId === oldSessionId)
      : undefined;

    const newPlayer = new Player();
    newPlayer.id = client.sessionId;
    newPlayer.nickname = oldPlayer.nickname;
    newPlayer.avatarUrl = oldPlayer.avatarUrl;
    newPlayer.chips = oldPlayer.chips;
    newPlayer.cards = oldPlayer.cards;
    newPlayer.cardCount = oldPlayer.cardCount;
    newPlayer.revealedCards = oldPlayer.revealedCards;
    newPlayer.isWaiting = oldPlayer.isWaiting;
    newPlayer.lobbyStatus = oldPlayer.lobbyStatus;
    newPlayer.isAllIn = oldPlayer.isAllIn;
    newPlayer.passedWithJuego = oldPlayer.passedWithJuego;
    newPlayer.roundBet = oldPlayer.roundBet;
    newPlayer.turnOrder = oldPlayer.turnOrder;
    newPlayer.pendingDiscardCards = [...oldPlayer.pendingDiscardCards];
    newPlayer.totalMainBet = oldPlayer.totalMainBet;
    newPlayer.declaredJuego = oldPlayer.declaredJuego;
    newPlayer.declinedGuerraJuegoBet = oldPlayer.declinedGuerraJuegoBet;
    newPlayer.declinedApuesta4Bet = oldPlayer.declinedApuesta4Bet;
    // Si la sala fue reseteada (LOBBY), el jugador debe estar listo de nuevo
    newPlayer.isReady = r.state.phase === "LOBBY" ? false : oldPlayer.isReady;
    newPlayer.hasActed = r.state.phase === "LOBBY" ? false : oldPlayer.hasActed;
    newPlayer.isFolded = r.state.phase === "LOBBY" ? false : oldPlayer.isFolded;
    newPlayer.connected = true;
    newPlayer.deviceId = oldPlayer.deviceId;
    // existingPlayerEntry exige una identidad no vacía coincidente con el titular.
    newPlayer.supabaseUserId = oldPlayer.supabaseUserId;
    transferVoiceSeat(oldPlayer, newPlayer);

    // Si reconecta en LOBBY, actualizar chips con el saldo actual de opciones
    if (!r.recoveryLocked && r.state.phase === "LOBBY" && !newPlayer.lobbyStatus && balanceCurrent()) {
      newPlayer.chips = chips;
      if (walletCursor !== null) setWalletCursor(r, newPlayer.supabaseUserId, walletCursor);
    } else if (walletCursor !== null && !hasWalletCursor(r, newPlayer.supabaseUserId)) {
      // Sala restaurada sin cursor: se toma el actual y no se re-aplican movimientos previos.
      setWalletCursor(r, newPlayer.supabaseUserId, walletCursor);
    }

    transferDealParticipant(r, oldPlayer, newPlayer);
    const knownCards = r.snapshotBuilder?.lastKnownCards;
    if (knownCards?.has(oldSessionId)) {
      const cards = knownCards.get(oldSessionId)!;
      knownCards.delete(oldSessionId);
      knownCards.set(client.sessionId, cards);
    }
    r.state.players.delete(oldSessionId);
    r.clientMap.delete(oldSessionId);
    r.state.players.set(client.sessionId, newPlayer);
    transferWaitingSeat(r, oldPlayer, newPlayer);
    if (r.recoveryLocked) r.noteRecoveryRosterChange();
    // El ghost ya tiene una sesión nueva; la reserva nativa anterior no debe revivirlo.
    cancelPendingPlayerReconnection(r, oldSessionId);
    if (oldClient) {
      try {
        oldClient.leave(4000, "Replaced by new connection");
      } catch (e) { }
    }

    // Actualizar el asiento en el orden estable para mantener la rotación correcta
    const ghostSeatIdx = r.seatOrder.indexOf(oldSessionId);
    if (ghostSeatIdx !== -1) {
      r.seatOrder[ghostSeatIdx] = client.sessionId;
    }

    // Conservar los registros de paso y reapertura al cambiar de sesión,
    // manteniendo además el orden de inserción de cada conjunto.
    for (const ids of [r.piquePassPlayerIds, r.piquePreBetPasserIds, r.piqueReopenPendingIds, r.pasoPendienteIds, r.juegoValidationPendingIds]) {
      if (!ids?.has(oldSessionId)) continue;
      const remapped = [...ids].map(id => id === oldSessionId ? client.sessionId : id);
      ids.clear();
      for (const id of remapped) ids.add(id);
    }
    for (const map of [r.piqueFoldCount, r.piqueVoters, r.piqueContributions, r.piqueStaked, r.juegoValidationResponses] as Array<Map<string, unknown>>) {
      if (!map?.has(oldSessionId)) continue;
      const entries = [...map].map(([id, value]): [string, unknown] => [id === oldSessionId ? client.sessionId : id, value]);
      map.clear();
      for (const [id, value] of entries) map.set(id, value);
    }
    const remapId = (id: string) => id === oldSessionId ? client.sessionId : id;
    const settlement = r.pendingPiqueSettlement;
    if (settlement) {
      // El reintento conserva la referencia, la operación y los importes originales.
      if (settlement.winnerUserId === newPlayer.supabaseUserId) settlement.winnerSessionId = remapId(settlement.winnerSessionId);
      for (const payer of settlement.payers) {
        if (payer.userId === newPlayer.supabaseUserId) payer.sessionId = remapId(payer.sessionId);
      }
    }
    if (r.juegoCallers) r.juegoCallers = r.juegoCallers.map(remapId);
    if (r.pendingPiqueWinnerIds) r.pendingPiqueWinnerIds = r.pendingPiqueWinnerIds.map(remapId);
    if (r.pendingPiqueContestantIds) r.pendingPiqueContestantIds = r.pendingPiqueContestantIds.map(remapId);
    if (r.juegoValidationPlayersWithJuego) r.juegoValidationPlayersWithJuego = r.juegoValidationPlayersWithJuego.map(remapId);
    if (r.pendingPiqueReopenCallers) {
      r.pendingPiqueReopenCallers = r.pendingPiqueReopenCallers.map(caller => ({ ...caller, playerId: remapId(caller.playerId) }));
    }
    r.pendingPiqueWinnerId = remapId(r.pendingPiqueWinnerId);
    r.pendingLlevoJuegoPlayerId = remapId(r.pendingLlevoJuegoPlayerId);
    r.forcedShowdownRevealWinnerId = remapId(r.forcedShowdownRevealWinnerId);
    r.pendingPasoJuegoPlayerId = remapId(r.pendingPasoJuegoPlayerId);
    r.apuesta4OriginalManoId = remapId(r.apuesta4OriginalManoId);
    r.piqueProposerId = remapId(r.piqueProposerId);
    r.juegoValidationCallerId = remapId(r.juegoValidationCallerId);
    r.state.highestBetPlayerId = remapId(r.state.highestBetPlayerId);
    r.state.proposedPiqueBy = remapId(r.state.proposedPiqueBy);
    if (r.pendingShowdownData) {
      const showdown = r.pendingShowdownData;
      showdown.overallWinnerId = remapId(showdown.overallWinnerId);
      // Los pozos también pueden formar parte del timeline: no mutarlos.
      showdown.potWinners = showdown.potWinners.map(pot => ({ ...pot, winnerId: remapId(pot.winnerId) }));
      showdown.activePlayers = showdown.activePlayers.map(player => player.id === oldSessionId ? newPlayer : player);
    }
    r.state.lateralAwards?.forEach(award => { award.winnerId = remapId(award.winnerId); });

    if (r.state.dealerId === oldSessionId) {
      r.state.dealerId = client.sessionId;
      console.log(`[MesaRoom] Ghost restore: dealerId remapped ${oldSessionId} → ${client.sessionId}`);
    }
    if (r.state.activeManoId === oldSessionId) {
      r.state.activeManoId = client.sessionId;
      console.log(`[MesaRoom] Ghost restore: activeManoId remapped ${oldSessionId} → ${client.sessionId}`);
    }
    if (r.state.turnPlayerId === oldSessionId) {
      r.state.turnPlayerId = client.sessionId;
    }

    // Re-enviar las cartas privadas al cliente reconectado (solo si hay partida activa)
    // Actualizar clientMap primero: el client del ghost restore tiene transport nuevo
    r.clientMap.set(client.sessionId, client);
    await reapplyVoiceMute(r, newPlayer, client);
    if (r.isDisposedForJoin || r.state.players.get(client.sessionId) !== newPlayer) {
      if (r.clientMap.get(client.sessionId) === client) r.clientMap.delete(client.sessionId);
      client.leave(4403, "Player no longer in room");
      return;
    }
    sendReconnectState(r, newPlayer, client, 'replacement');

    // La sustitución solo se admite por coincidencia con una identidad verificada.
    void registerTableSeat(r, newPlayer.supabaseUserId);
    // Las recargas aprobadas durante la ausencia se aplican incluso con una mano en curso.
    if (!r.recoveryLocked && !r.financialReviewLocked) void syncPlayerWallet(r, newPlayer.supabaseUserId);

    r.updateLobbyMetadata();
    if (recoveringSeat || r.recoveryLocked) {
      // El desbloqueo reanuda el timer propio de la fase recuperada.
      await r.unlockRecoveryWhenRosterReturns();
      return;
    }
    if (r.financialReviewLocked) return;
    r.checkStartCountdown();
    resumeDecisionAfterReconnect(r, newPlayer, client);
    return;
  }

  // Validar tras las consultas asíncronas, justo antes de insertar una identidad nueva.
  requireFreeSeat(r);
  if (!balanceCurrent()) throw new Error("Saldo en revisión por cobro de banda. Intenta volver a entrar.");
  // ── Validación de saldo mínimo (usa minEntry personalizado si existe) ──
  const roomMinEntry = (r.metadata as MesaMetadataLike)?.minEntry || MIN_BALANCE_CENTS;
  if (chips < roomMinEntry) {
    const formatted = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(roomMinEntry / 100);
    throw new Error(`Fondos insuficientes. Se requiere un saldo mínimo de ${formatted} para entrar a esta mesa. Por favor, recargue su cuenta.`);
  }

  console.log(`[MesaRoom] Cliente unido: ${client.sessionId} -> ${requestedNickname}`);

  const newPlayer = new Player();
  newPlayer.id = client.sessionId;
  newPlayer.nickname = requestedNickname;
  newPlayer.avatarUrl = avatarUrl;
  newPlayer.chips = chips;
  newPlayer.connected = true;
  newPlayer.deviceId = deviceId;
  newPlayer.supabaseUserId = options.userId || "";

  if (!newPlayer.supabaseUserId) {
    AlertService.identity(requestedNickname, client.sessionId, r.roomId);
  }

  // Si la partida está en curso, el jugador entra como "esperando"
  if (r.state.phase !== "LOBBY") {
    newPlayer.isWaiting = true;
    console.log(`[MesaRoom] ⚠️ FRESH JOIN mid-game: ${requestedNickname} (deviceId=${deviceId}, userId=${options.userId}) entra como espectador (phase=${r.state.phase}). NO HUBO ghost match — este jugador no fue reconocido como existente.`);
  }

  r.state.players.set(client.sessionId, newPlayer);
  r.clientMap.set(client.sessionId, client);
  if (newPlayer.supabaseUserId && walletCursor !== null) {
    setWalletCursor(r, newPlayer.supabaseUserId, walletCursor);
  }
  await reapplyVoiceMute(r, newPlayer, client);
  if (r.isDisposedForJoin || r.state.players.get(client.sessionId) !== newPlayer) {
    if (r.clientMap.get(client.sessionId) === client) r.clientMap.delete(client.sessionId);
    client.leave(4403, "Player no longer in room");
    return;
  }
  if (newPlayer.supabaseUserId) void registerTableSeat(r, newPlayer.supabaseUserId);

  // Solo agregar al seatOrder si no está esperando (los que esperan se agregan al volver a LOBBY)
  if (!newPlayer.isWaiting) {
    r.seatOrder.push(client.sessionId);
  }
  r.updateLobbyMetadata();

  // El primer jugador es el dealer por defecto, o si el dealer actual no es válido
  // (un alta tardía en espera nunca puede desplazar al dealer de la mano en curso).
  const currentDealer = r.state.players.get(r.state.dealerId);
  if (!newPlayer.isWaiting && (r.state.players.size === 1 || !currentDealer || !currentDealer.connected)) {
    r.state.dealerId = client.sessionId;
  }

  // Enviar configuración de la sala al cliente (chips deshabilitados, min entry, etc.)
  const meta = r.metadata as MesaMetadataLike;
  client.send("room-config", {
    ...(r.references && { references: { ...r.references, game: r.state.phase === 'LOBBY' ? undefined : r.references.game } }),
    disabledChips: meta?.disabledChips || [],
    minEntry: meta?.minEntry || MIN_BALANCE_CENTS,
    minPique: meta?.minPique || 500_000,
    isCustom: meta?.isCustom || false,
  });

  // Cancelar/revalidar countdown en caso de que un nuevo jugador descuadre el "todos listos"
  r.checkStartCountdown();
}

export async function handleConnectionLeave(room: MesaRoom, client: Client, code?: number): Promise<void> {
  const r: RoomCtx = room;

  // Clean up spectator if applicable
  if (r.spectators.has(client.sessionId)) {
    console.log(`[MesaRoom] Espectador desconectado: ${client.sessionId}`);
    r.spectators.delete(client.sessionId);
    r.spectatorAdminIds.delete(client.sessionId);
    // Notify players that admin left
    r.broadcast("admin:status", { active: r.spectators.size > 0, count: r.spectators.size });
    return;
  }

  const consented = (code === COLYSEUS_CONSENTED_CLOSE_CODE);
  const player = r.state.players.get(client.sessionId);

  if (!player) return;

  console.log(`[MesaRoom] Cliente desconectado: ${player.nickname} (${client.sessionId}). Code: ${code}, Consented: ${consented}, Phase: ${r.state.phase}, dealerId: ${r.state.dealerId}, activeManoId: ${r.state.activeManoId}`);
  player.connected = false;
  // Se conserva el asiento durante la gracia, pero el socket ya no es válido.
  r.clientMap.delete(client.sessionId);
  if (r.recoveryLocked) r.noteRecoveryRosterChange();
  r.updateLobbyMetadata();

  if (!consented && (r.state.phase === 'PIQUE' || r.state.phase === 'APUESTA_4_CARTAS' || r.state.phase === 'DESCARTE' || r.isLateDecisionPhase)
      && r.state.turnPlayerId === client.sessionId) {
    r.clearTurnTimer();
  }

  // Preservar el roster y sus saldos para la revisión; no cancelar ni liquidar la mano.
  if (r.financialReviewLocked) return;
  if (r.recoveryLocked && consented) {
    await revokeVoiceParticipant(r, player);
    return;
  }
  if (consented && r.pendingPiqueSettlement && r.hasPendingPiqueSettlementForUser(player.supabaseUserId)) {
    r.removePlayer(client.sessionId); // Conserva el asiento y pausa para revisión.
    await revokeVoiceParticipant(r, player);
    return;
  }

  if (consented && r.state.phase === 'STARTING') r.cancelUnwrittenIntro(player);
  if (consented && (discardDepartureRequiresReview(r, player) || activeDealContains(r, player))) {
    lockInterruptedDeal(r);
    return;
  }
  // No confundir la espera del cierre de voz de una baja voluntaria con una reserva.
  if (consented && (r.isLateDecisionPhase || mainDepartureRequiresReview(r, player) || separatePiqueDepartureRequiresReview(r, player.id))) {
    r.removePlayer(client.sessionId); // Conserva aporte y Mano antes de un posible reset.
    await revokeVoiceParticipant(r, player);
    return;
  }

  // Si TODOS los jugadores están desconectados, resetear la sala a estado limpio
  const playerValues = Array.from(r.state.players.values()) as Player[];
  const anyoneConnected = playerValues.some((p: Player) => p.connected);
  const replacementPending = (r.state.phase === "DESCARTE" || r.state.phase === "COMPLETAR_DESCARTE")
    && playerValues.some(p => !p.isFolded && !p.isWaiting && (p.pendingDiscardCards?.length ?? 0) > 0);
  const reservations = pendingReconnections.get(r);
  const piqueInGrace = r.state.phase === 'PIQUE' && playerValues.some(p => !p.isWaiting && !p.isFolded
    && (p === player ? !consented : reservations?.get(p.id)?.cancelled === false));
  const discardInGrace = r.state.phase === 'DESCARTE' && playerValues.some(p => !p.isWaiting && !p.isFolded
    && (p === player ? !consented : reservations?.get(p.id)?.cancelled === false));
  const openingInGrace = r.state.phase === 'APUESTA_4_CARTAS' && playerValues.some(p => !p.isWaiting && !p.isFolded
    && (p === player ? !consented : reservations?.get(p.id)?.cancelled === false));
  const waitingLobby = r.state.phase === "LOBBY" && playerValues.some(p => p.lobbyStatus && (!consented || p !== player));
  const forcedShowdown = r.state.phase === 'SHOWDOWN' && Boolean(r.forcedShowdownRevealWinnerId);
  if (!r.recoveryLocked && !r.pendingPiqueSettlement && !anyoneConnected && r.state.players.size > 0 && !waitingLobby
      && !replacementPending && !piqueInGrace && !discardInGrace && !openingInGrace && !hasActiveDeal(r) && !r.isLateDecisionPhase && !forcedShowdown && !r.hasDeclarationLateral
      && !playerValues.some(p => mainDepartureRequiresReview(r, p))
      && (consented || (r.state.phase !== 'PIQUE' && r.state.phase !== 'APUESTA_4_CARTAS'))) {
    console.log(`[MesaRoom] Todos los jugadores se desconectaron. Reseteando sala a estado limpio.`);
    await r.resetRoomState();
    if (r.financialReviewLocked) {
      if (consented) await revokeVoiceParticipant(r, player);
      return;
    }
  }

  if (!r.recoveryLocked) r.checkStartCountdown();

  if (consented) {
    console.log(`[RECONNECT:ABANDON] ${player.nickname} (${client.sessionId}) — desconexión explícita (code=${code}), phase=${r.state.phase}`);
    await revokeVoiceParticipant(r, player);
    // Una sanción pudo retirar al jugador mientras se cerraba el audio.
    if (r.financialReviewLocked || r.recoveryLocked || r.state.players.get(client.sessionId) !== player) return;
    r.removePlayer(client.sessionId);
    return;
  }

  // Non-consented: dealerId NO se transfiere. Se preserva durante el grace period.
  console.log(`[MesaRoom] dealerId preservado en ${r.state.dealerId} durante grace period para ${player.nickname}.`);

  const pending: PendingReconnection = { cancelled: false };
  let roomPending = pendingReconnections.get(r);
  if (!roomPending) {
    roomPending = new Map();
    pendingReconnections.set(r, roomPending);
  }
  roomPending.set(client.sessionId, pending);
  // Una segunda caída puede reservar el mismo jugador y la misma sesión
  // mientras aún se está autorizando el transporte anterior.
  const ownsReservation = () => !r.isDisposedForJoin && roomPending.get(client.sessionId) === pending
    && !pending.cancelled && r.state.players.get(client.sessionId) === player;
  try {
    console.log(`[MesaRoom] Otorgando 60s de reconexión para ${player.nickname}...`);
    const reconnection = r.allowReconnection(client, 60);
    updateTransportLimit(r, roomPending.size);
    if (typeof reconnection.reject === 'function') pending.reject = () => reconnection.reject();
    const reconnectedClient = await reconnection;

    const canResume = () => {
      if (ownsReservation()) return true;
      // Al sustituir una reserva, ambas pueden compartir el mismo socket.
      // Solo la vigente puede cerrarlo por expulsión o retirada del jugador.
      if (roomPending.get(client.sessionId) === pending) reconnectedClient.leave(4403, "Player no longer in room");
      return false;
    };
    if (!canResume()) return;

    await reapplyVoiceMute(r, player, reconnectedClient);
    if (!canResume()) return;
    player.connected = true;
    r.clientMap.set(client.sessionId, reconnectedClient);
    if (r.recoveryLocked) r.noteRecoveryRosterChange();
    r.updateLobbyMetadata();
    if (!r.recoveryLocked && !r.financialReviewLocked && player.supabaseUserId) void syncPlayerWallet(r, player.supabaseUserId);
    if (!r.recoveryLocked && !r.financialReviewLocked) r.checkStartCountdown();
    resumeDecisionAfterReconnect(r, player, reconnectedClient);
    console.log(`[RECONNECT:NATIVE] ${player.nickname} (${client.sessionId}), phase=${r.state.phase}, hasCards=${!!player.cards}, dealerId=${r.state.dealerId}, activeManoId=${r.state.activeManoId}`);

    sendReconnectState(r, player, reconnectedClient, 'native');
    if (r.recoveryLocked) await r.unlockRecoveryWhenRosterReturns();

  } catch (e) {
    if (!ownsReservation()) return;
    if (r.financialReviewLocked) return;
    console.log(`[RECONNECT:GRACE_EXPIRED] ${player.nickname} (${client.sessionId}) — grace period agotado, phase=${r.state.phase}`);

    // Guard: si el jugador logró reconectarse justo antes de la expiración
    // (race condition), no expulsarlo. allowReconnection puede resolver la promesa
    // por reconexión exitosa y luego rechazar por timeout casi simultáneamente.
    // Verificar si el Player sigue en la sala Y está conectado antes de remover.
    const existingPlayer = r.state.players.get(client.sessionId);
    if (existingPlayer && existingPlayer.connected) {
      console.log(`[RECONNECT:GRACE_EXPIRED] ${player.nickname} — reconectado apenas, cancelando expulsión (race condition mitigada)`);
      return;
    }

    if (r.recoveryLocked) {
      await revokeVoiceParticipant(r, player);
      return;
    }
    if (r.pendingPiqueSettlement && r.hasPendingPiqueSettlementForUser(player.supabaseUserId)) {
      r.removePlayer(client.sessionId); // No mover Mano ni borrar aportes en vuelo.
      await revokeVoiceParticipant(r, player);
      return;
    }

    if (r.state.phase === 'STARTING') r.cancelUnwrittenIntro(player);
    if (discardDepartureRequiresReview(r, player) || activeDealContains(r, player)) {
      lockInterruptedDeal(r);
      return;
    }
    if (mainDepartureRequiresReview(r, player)) {
      r.removePlayer(client.sessionId);
      await revokeVoiceParticipant(r, player);
      return;
    }

    // No existe aún evidencia durable que vincule este pique a un refund
    // verificable y único. Conservar el aportante y el pozo para revisión.
    const soleVoyWithPique = r.state.phase === 'PIQUE' && r.state.piquePot > 0
      && !player.isFolded && !player.isWaiting && player.hasActed
      && Array.from(r.state.players.values()).filter(p => !p.isFolded && !p.isWaiting).length === 1;
    if (soleVoyWithPique) {
      r.financialReviewLocked = true;
      r.autoDispose = false;
      r.clearTurnTimer();
      r.state.turnPlayerId = '';
      r.state.lastAction = 'Mesa bloqueada: devolución del pique requiere revisión financiera.';
      return;
    }
    if (separatePiqueDepartureRequiresReview(r, player.id)) {
      r.removePlayer(client.sessionId);
      await revokeVoiceParticipant(r, player);
      return;
    }

    r.removePlayer(client.sessionId);
    await revokeVoiceParticipant(r, player);
  } finally {
    if (roomPending.get(client.sessionId) === pending) {
      roomPending.delete(client.sessionId);
      updateTransportLimit(r, roomPending.size);
    }
    if (roomPending.size === 0 && pendingReconnections.get(r) === roomPending) pendingReconnections.delete(r);
  }
}

function resumeDecisionAfterReconnect(room: MesaRoom, player: Player, client: Client): void {
  const canResume = () => !room.recoveryLocked && !room.financialReviewLocked && !player.isWaiting && !player.isFolded;
  if (!canResume()) return;
  const phase = room.state.phase;
  // Un resync anterior a la validación del transporte aún veía el asiento desconectado.
  const sendDecision = () => {
    if (connectedPlayer(room, client) !== player) return;
    sendPendingPasoChoice(room, player, client);
    if (phase === 'DECLARAR_JUEGO' && !player.hasActed) sendDeclarationOption(client, player);
  };
  try {
    sendDecision();
  } catch {
    // Si las cartas ya llegaron, el cliente puede no pedir otro resync.
    // Repetir solo el mensaje pendiente, nunca el turno ni sus efectos.
    const gameId = room.currentGameId;
    room.clock.setTimeout(() => {
      if (room.currentGameId !== gameId || room.state.phase !== phase || !canResume()) return;
      try {
        sendDecision();
      } catch {
        console.warn('[MesaRoom] No se pudo reenviar la decisión al reconectar.');
      }
    }, 250);
  }
  if (!room.state.turnPlayerId && phase === 'DECLARAR_JUEGO' && room.needsLateralDeclarationRoster()) {
    room.advanceTurnDeclarar(room.state.activeManoId);
    return;
  }
  if (!room.state.turnPlayerId && (phase === 'APUESTA_4_CARTAS' || (room.isLateDecisionPhase && phase !== 'DECLARAR_JUEGO'))) {
    void room.advanceTurnBetting(room.state.activeManoId, room.getNextPhaseCallback(phase));
    return;
  }
  if (room.state.turnPlayerId !== player.id) return;
  // El reloj de revelación sigue corriendo durante la gracia. Si venció
  // sin el declarante, completar la acción pendiente al recuperar su asiento.
  if (phase === 'PIQUE_REVEAL' && room.pendingLlevoJuegoPlayerId === player.id
      && room.turnTimer?.active === false && !room.state.adminPaused) {
    handleDismissReveal(room);
    return;
  }
  if (phase === 'SHOWDOWN_WAIT' && room.state.pot > 0 && !room.showdownAutoTimer) {
    room.startShowdownAutoTimer();
  } else if (phase === 'APUESTA_4_CARTAS' && (!player.hasActed || player.roundBet < room.state.currentMaxBet
      || room.pendingPasoJuegoPlayerId === player.id)) {
    room.startTurnTimer();
  } else if (room.state.phase === 'DESCARTE' && player.hasActed) {
    // Ya conservó o descartó: solo faltaba que volviera un participante.
    room.advanceTurnPhaseDescarte();
  } else if (room.isLateDecisionPhase || ((room.state.phase === 'PIQUE' || room.state.phase === 'DESCARTE') && !player.hasActed)) {
    room.startTurnTimer();
  }
}
