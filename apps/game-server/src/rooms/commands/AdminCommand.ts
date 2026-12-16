import { clearPreviousVoices, retireVoiceSeat } from "../../services/voice-removals";
import { departedVoice, sanctionVoiceIdentity, voiceIdentity } from "../voice-authorization";
import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import { LiveKitModerationService } from "../../services/LiveKitModerationService";
import { redis } from "../../services/redis";
import { randomUUID } from "node:crypto";
import { cancelPendingPlayerReconnection } from "../core/ConnectionManager";

/**
 * AdminCommand — handlers de moderación admin (Fase 2.1).
 *
 * Comportamiento idéntico al original embebido en `MesaRoom.onCreate()`.
 * Las funciones reciben la instancia de MesaRoom como `any` para preservar
 * el acceso a propiedades privadas durante la fase de extracción
 * (limpieza tipada → Fase 5 del refactor).
 *
 * Reglas comunes:
 *  - Solo los `spectators` (admin) pueden invocar estos comandos.
 *  - Si el `playerId` objetivo no existe en `state.players`, no-op.
 */

type RoomCtx = MesaRoom;

// Código privado WebSocket compartido con la página de juego.
const ADMIN_KICK_CLOSE_CODE = 4403;
const confirmedSanctionKicks = new WeakMap<MesaRoom, Map<string, { userId: string; voiceId: string; expiresAt: number }>>();

interface AdminPayload {
  playerId?: string;
  reason?: string;
}

/**
 * E-010: fuera de LOBBY, retirar a un jugador exige cancelar antes la mano y
 * devolver los aportes. Si la cancelación no se confirma, no se retira a nadie.
 */
/** Sesión vigente del mismo jugador: pudo reconectarse durante la cancelación. */
function currentSessionOf(room: MesaRoom, sessionId: string, userId: string | undefined): string | undefined {
  if (!userId) return room.state.players.has(sessionId) ? sessionId : undefined;
  return Array.from(room.state.players.entries()).find(([, p]) => p.supabaseUserId === userId)?.[0];
}

async function ensureRemovableDuringHand(room: MesaRoom, admin: Client, targetSessionId: string): Promise<boolean> {
  if (room.state.phase === 'LOBBY') return true;
  if (await room.cancelActiveHand(targetSessionId, 'Retiro administrativo del jugador')) return true;
  admin.send('admin:moderation-blocked', { reason: 'active_hand_requires_manual_review' });
  return false;
}

export async function handleAdminResolvePlayer(room: MesaRoom, client: Client, message: { playerId?: unknown; requestId?: unknown }): Promise<void> {
  if (!room.spectators.has(client.sessionId)) return;
  const adminId = room.spectatorAdminIds.get(client.sessionId);
  if (!adminId) return;
  if (typeof message?.playerId !== 'string' || typeof message?.requestId !== 'string' || !message.playerId || !message.requestId || message.playerId.length > 128 || message.requestId.length > 128) return;
  const player = room.state.players.get(message.playerId);
  let receipt = '';
  if (!room.recoveryLocked && player?.supabaseUserId) {
    try {
      const token = randomUUID();
      await redis.setex(`sanction-receipt:${adminId}:${token}`, 30, JSON.stringify({ adminId, roomId: room.roomId, userId: player.supabaseUserId }));
      receipt = token;
    } catch { /* Fallar cerrado si Redis no está disponible. */ }
  }
  if (!room.spectators.has(client.sessionId) || room.spectatorAdminIds.get(client.sessionId) !== adminId) return;
  if (room.recoveryLocked) receipt = '';
  client.send('admin:player-identity', {
    playerId: message.playerId,
    requestId: message.requestId,
    receipt,
  });
}

export async function handleSanctionKick(room: MesaRoom, client: Client, message: { token?: unknown; requestId?: unknown }): Promise<void> {
  const adminId = room.spectatorAdminIds.get(client.sessionId);
  if (!adminId || !room.spectators.has(client.sessionId)) return;
  if (typeof message?.requestId !== 'string' || !message.requestId || message.requestId.length > 128 || typeof message.token !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.token)) return;
  if (room.recoveryLocked) {
    client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked: false, voiceRemoved: false });
    return;
  }
  let kicked = false;
  let voiceRemoved = false;
  try {
    // El mandato tiene TTL corto y se puede reintentar sin volver a sancionar.
    const raw = await redis.call('GET', `sanction-kick:${adminId}:${message.token}`);
    const proof = typeof raw === 'string' ? JSON.parse(raw) : null;
    if (!room.recoveryLocked && proof?.adminId === adminId && proof.roomId === room.roomId && typeof proof.userId === 'string' && room.spectators.has(client.sessionId) && room.spectatorAdminIds.get(client.sessionId) === adminId) {
      let confirmations = confirmedSanctionKicks.get(room);
      if (!confirmations) {
        confirmations = new Map();
        confirmedSanctionKicks.set(room, confirmations);
      }
      const now = Date.now();
      for (const [key, value] of confirmations) if (value.expiresAt <= now) confirmations.delete(key);
      const key = `${adminId}:${message.token}`;
      const prior = confirmations.get(key);
      const entry = prior ? undefined : Array.from(room.state.players.entries()).find(([, player]) => player.supabaseUserId === proof.userId);
      if (entry) {
        const removable = await ensureRemovableDuringHand(room, client, entry[0]);
        const confirmed = confirmations.get(key);
        if (confirmed && confirmed.userId === proof.userId) {
          const removed = await retireModeratedVoice(room, proof.userId, confirmed.voiceId, "sanction");
          client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked: true,
            voiceRemoved: Boolean(confirmed.voiceId && confirmed.voiceId !== proof.userId && removed) });
          return;
        }
        if (!removable) {
          client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked: false, voiceRemoved: false });
          return;
        }
        const sessionId = currentSessionOf(room, entry[0], proof.userId);
        const active = sessionId ? room.state.players.get(sessionId) : undefined;
        if (!sessionId || !active) {
          client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked: false, voiceRemoved: false });
          return;
        }
        cancelPendingPlayerReconnection(room, sessionId);
        const targetClient = room.clients.find((c) => c.sessionId === sessionId);
        room.removePlayer(sessionId);
        targetClient?.leave(ADMIN_KICK_CLOSE_CODE, 'Kicked by admin');
        kicked = true;
        confirmations.set(key, { userId: proof.userId, voiceId: sanctionVoiceIdentity(active), expiresAt: now + 30_000 });
      } else {
        kicked = confirmations.get(key)?.userId === proof.userId;
      }
      const voiceId = confirmations.get(key)?.voiceId ?? departedVoice(room, proof.userId);
      const removed = await retireModeratedVoice(room, proof.userId, voiceId, "sanction");
      // El acuse de sanción requiere una identidad concreta, incluso sin asiento activo.
      voiceRemoved = Boolean(voiceId && voiceId !== proof.userId) && removed;
    }
  } catch { /* No confirmar una expulsión que no se pudo verificar. */ }
  client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked, voiceRemoved });
}

interface DeleteRoomPayload {
  adminToken?: string;
}

export async function handleAdminKick(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  if (!r.spectators.has(_client.sessionId)) return;
  const requestedId = message.playerId;
  if (!requestedId) return;
  const removed = await removeModeratedPlayer(room, requestedId);
  if (removed === "voice_pending") _client.send("admin:moderation-blocked", { reason: "voice_not_confirmed" });
  if (!removed && room.state.players.has(requestedId) && room.state.phase !== "LOBBY") {
    _client.send("admin:moderation-blocked", { reason: "active_hand_requires_manual_review" });
  }
}

// Una cuenta puede tener bajas pendientes aunque el último asiento nunca usara voz.
// Comprobar todos los asientos conocidos sin volver a expulsar al jugador.
async function retireModeratedVoice(
  room: MesaRoom, userId: string, voiceId: string | undefined, action: "ban" | "kick" | "sanction",
) {
  // El baneo también retira la identidad de cuenta de las sesiones anteriores al cambio de formato.
  // Una identidad de cuenta nunca se encola para un reintento diferido.
  const [current, previous] = await Promise.all([
    voiceId && (voiceId !== userId || action === "ban")
      ? retireVoiceSeat(room, userId, voiceId, action === "kick" ? 2 : 1)
      : true,
    clearPreviousVoices(room, userId, voiceId ?? ""),
  ]);
  return current && previous;
}

export async function removeModeratedPlayer(
  r: MesaRoom, requestedId: string,
  cancel = (id: string, reason: string) => r.cancelActiveHand(id, reason),
): Promise<boolean | "voice_pending"> {
  const target = r.state.players.get(requestedId);
  if (!target) return false;
  if (r.state.phase !== "LOBBY" && !await cancel(requestedId, "Retiro administrativo del jugador")) return false;
  const targetId = currentSessionOf(r, requestedId, target.supabaseUserId);
  if (!targetId) return false;
  const active = r.state.players.get(targetId);
  if (!active) return false;

  console.log(`[MesaRoom] Admin kick: ${target.nickname} (${targetId})`);
  r.state.lastAction = `${target.nickname} fue retirado por el admin`;

  const targetClient = r.clients.find((c: Client) => c.sessionId === targetId);
  cancelPendingPlayerReconnection(r, targetId);
  r.removePlayer(targetId);
  if (targetClient) targetClient.leave(ADMIN_KICK_CLOSE_CODE, "Kicked by admin");
  if (!await retireModeratedVoice(r, active.supabaseUserId, voiceIdentity(active), "kick")) return "voice_pending";
  return true;
}

export async function handleAdminMute(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  if (!r.spectators.has(_client.sessionId)) return;
  const targetId = message.playerId;
  if (!targetId) return;
  const target = r.state.players.get(targetId);
  if (!target) return;
  if (!process.env.REDIS_URL || !target.supabaseUserId) {
    _client.send("admin:mute-failed", { playerId: targetId });
    return;
  }

  console.log(`[MesaRoom] Admin mute: ${target.nickname} (${targetId})`);
  const muteKey = target.supabaseUserId;
  try {
    await redis.setex(`voice-muted:${r.roomId}:${muteKey}`, 7200, "1");
  } catch {
    _client.send("admin:mute-failed", { playerId: targetId });
    return;
  }

  // La sesión y su asiento de voz pudieron cambiar mientras Redis confirmaba.
  r.mutedPlayerIds.add(muteKey);
  const sessionId = currentSessionOf(r, targetId, muteKey);
  const active = sessionId ? r.state.players.get(sessionId) : undefined;
  if (!sessionId || !active) {
    _client.send("admin:mute-failed", { playerId: targetId });
    broadcastModerationState(r);
    return;
  }
  const identity = voiceIdentity(active);
  r.clientMap.get(sessionId)?.send("admin:muted", {
    reason: message.reason || "Silenciado por admin",
    muted: true,
  });
  const [liveKitMuted, retired] = await Promise.all([
    LiveKitModerationService.muteParticipant(r.roomId, identity).catch(() => false),
    clearPreviousVoices(r, muteKey, identity),
  ]);
  if (!liveKitMuted || !retired) {
    _client.send("admin:mute-failed", { playerId: targetId });
  }
  broadcastModerationState(r);
}

function broadcastModerationState(room: MesaRoom): void {
  const mutedPlayerIds = Array.from(room.state.players.values())
    .filter((player) => room.mutedPlayerIds.has(player.supabaseUserId || player.id))
    .map((player) => player.id);
  room.spectators.forEach((spectator) => {
    if (typeof spectator !== "string" && typeof spectator.send === "function") {
      spectator.send("admin:moderation-state", { mutedPlayerIds });
    }
  });
}

export async function handleAdminUnmute(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  if (!r.spectators.has(_client.sessionId)) return;
  const targetId = message.playerId;
  if (!targetId) return;
  const target = r.state.players.get(targetId);
  if (!target) return;
  if (!process.env.REDIS_URL || !target.supabaseUserId) {
    _client.send("admin:unmute-failed", { playerId: targetId });
    return;
  }

  const muteKey = target.supabaseUserId;
  try {
    await redis.del(`voice-muted:${r.roomId}:${muteKey}`);
  } catch {
    _client.send("admin:unmute-failed", { playerId: targetId });
    return;
  }

  r.mutedPlayerIds.delete(muteKey);
  const sessionId = currentSessionOf(r, targetId, muteKey);
  const active = sessionId ? r.state.players.get(sessionId) : undefined;
  // El cliente debe poder pedir otro token aunque haya perdido la conexión de audio.
  // La confirmación al administrador sí depende de LiveKit.
  if (sessionId && active) r.clientMap.get(sessionId)?.send("admin:unmuted", { playerId: sessionId });
  const identity = active && voiceIdentity(active);
  const restored = identity && await LiveKitModerationService.unmuteParticipant(r.roomId, identity).catch(() => false);
  const currentId = currentSessionOf(r, targetId, muteKey);
  const current = currentId ? r.state.players.get(currentId) : undefined;
  if (restored && currentId && current && voiceIdentity(current) === identity && !r.mutedPlayerIds.has(muteKey)) {
    _client.send("admin:unmuted", { playerId: currentId });
  } else {
    _client.send("admin:unmute-failed", { playerId: targetId });
  }
  broadcastModerationState(r);
}

export async function handleAdminBan(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  if (!r.spectators.has(_client.sessionId)) return;
  const requestedId = message.playerId;
  if (!requestedId) return;
  const target = r.state.players.get(requestedId);
  if (!target) return;
  if (!await ensureRemovableDuringHand(room, _client, requestedId)) return;
  const targetId = currentSessionOf(room, requestedId, target.supabaseUserId);
  if (!targetId) return;
  const active = room.state.players.get(targetId);
  if (!active) return;

  console.log(`[MesaRoom] Admin ban: ${target.nickname} (${targetId})`);
  r.state.lastAction = `${target.nickname} fue baneado de la mesa`;

  const targetClient = r.clients.find((c: Client) => c.sessionId === targetId);
  cancelPendingPlayerReconnection(room, targetId);
  r.removePlayer(targetId);
  if (targetClient) targetClient.leave(4002, "Banned by admin");
  if (target.supabaseUserId && !await retireModeratedVoice(r, target.supabaseUserId, voiceIdentity(active), "ban")) {
    _client.send("admin:moderation-blocked", { reason: "voice_not_confirmed" });
  }
}

export async function handleDeleteRoom(room: MesaRoom, client: Client, _message: DeleteRoomPayload): Promise<void> {
  if (!room.spectators.has(client.sessionId)) return;
  // El canal de supervisión no autoriza cierres. Solo Mesas emite una orden
  // vinculada al reparto, con segundo factor, permiso de un solo uso y auditoría.
  client.send("admin:moderation-blocked", { reason: "close_not_confirmed" });
}
