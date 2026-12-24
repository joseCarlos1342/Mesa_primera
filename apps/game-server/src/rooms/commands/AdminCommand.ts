import { clearPreviousVoices, retireVoiceSeat } from "../../services/voice-removals";
import { departedVoice, sanctionVoiceIdentity, voiceIdentity } from "../voice-authorization";
import { Client } from "colyseus";
import type { Player } from "../../schemas/GameState";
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
interface SanctionReceipt {
  userId: string;
  voiceId: string;
  expiresAt: number;
  removal?: Promise<boolean>;
}
const confirmedSanctionKicks = new WeakMap<MesaRoom, Map<string, SanctionReceipt>>();

function moderator(room: MesaRoom, client: Client) {
  return room.spectators.get(client.sessionId) === client
    ? room.spectatorAdminIds.get(client.sessionId) : undefined;
}

interface AdminPayload {
  playerId?: string;
  reason?: string;
}

/**
 * E-010: fuera de LOBBY, retirar a un jugador exige cancelar antes la mano y
 * devolver los aportes. Si la cancelación no se confirma, no se retira a nadie.
 */
/** Sesión vigente del mismo jugador: pudo reconectarse durante la cancelación. */
function currentSessionOf(room: MesaRoom, userId: string) {
  return Array.from(room.state.players.entries()).find(([, p]) => p.supabaseUserId === userId);
}

function moderationTarget(room: MesaRoom, sessionId: string, original: Player) {
  if (original.supabaseUserId) return currentSessionOf(room, original.supabaseUserId);
  // Sin cuenta solo se reconoce el objeto original, nunca al siguiente ocupante.
  return room.state.players.get(sessionId) === original ? [sessionId, original] as const : undefined;
}

async function ensureRemovableDuringHand(room: MesaRoom, admin: Client, targetSessionId: string): Promise<boolean> {
  if (room.state.phase === 'LOBBY') return true;
  if (await room.cancelActiveHand(targetSessionId, 'Retiro administrativo del jugador')) return true;
  admin.send('admin:moderation-blocked', { reason: 'active_hand_requires_manual_review' });
  return false;
}

export async function handleAdminResolvePlayer(room: MesaRoom, client: Client, message: { playerId?: unknown; requestId?: unknown }): Promise<void> {
  const adminId = moderator(room, client);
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
  if (moderator(room, client) !== adminId) return;
  if (room.recoveryLocked) receipt = '';
  client.send('admin:player-identity', {
    playerId: message.playerId,
    requestId: message.requestId,
    receipt,
  });
}

export async function handleSanctionKick(room: MesaRoom, client: Client, message: { token?: unknown; requestId?: unknown }): Promise<void> {
  const adminId = moderator(room, client);
  if (!adminId) return;
  if (typeof message?.requestId !== 'string' || !message.requestId || message.requestId.length > 128 || typeof message.token !== 'string' || !/^[0-9a-f-]{36}$/i.test(message.token)) return;
  const reply = (kicked: boolean, voiceRemoved: boolean) => {
    if (moderator(room, client) === adminId) {
      client.send('admin:sanction-kick-result', { requestId: message.requestId, kicked, voiceRemoved });
    }
  };
  if (room.recoveryLocked) return reply(false, false);
  let kicked = false;
  let voiceRemoved = false;
  try {
    // El mandato tiene TTL corto y se puede reintentar sin volver a sancionar.
    const raw = await redis.call('GET', `sanction-kick:${adminId}:${message.token}`);
    const proof = typeof raw === 'string' ? JSON.parse(raw) : null;
    if (!room.recoveryLocked && proof?.adminId === adminId && proof.roomId === room.roomId && typeof proof.userId === 'string' && moderator(room, client) === adminId) {
      let confirmations = confirmedSanctionKicks.get(room);
      if (!confirmations) {
        confirmations = new Map();
        confirmedSanctionKicks.set(room, confirmations);
      }
      const now = Date.now();
      for (const [key, value] of confirmations) if (value.expiresAt <= now) confirmations.delete(key);
      const key = `${adminId}:${message.token}`;
      let confirmed = confirmations.get(key);
      const entry = confirmed ? undefined : currentSessionOf(room, proof.userId);
      if (entry) {
        // Tras confirmar la cancelación se completa el mandato ya validado,
        // incluso si se cerró el panel. El acuse solo va al emisor vigente.
        const removable = await ensureRemovableDuringHand(room, client, entry[0]);
        confirmed = confirmations.get(key);
        if (!confirmed && removable && !room.recoveryLocked) {
          const current = currentSessionOf(room, proof.userId);
          if (current) {
            const [sessionId, active] = current;
            cancelPendingPlayerReconnection(room, sessionId);
            const targetClient = room.clients.find(c => c.sessionId === sessionId);
            const voiceId = sanctionVoiceIdentity(active);
            room.removePlayer(sessionId);
            confirmed = { userId: proof.userId, voiceId, expiresAt: Date.now() + 30_000 };
            confirmations.set(key, confirmed);
            targetClient?.leave(ADMIN_KICK_CLOSE_CODE, 'Kicked by admin');
          }
        }
        if (!confirmed) return reply(false, false);
      }
      if (confirmed && confirmed.userId !== proof.userId) return;
      kicked = !!confirmed;
      const voiceId = confirmed?.voiceId ?? departedVoice(room, proof.userId);
      // Compartir una retirada en curso y recordar solo el éxito.
      const retirement = confirmed?.removal ?? retireModeratedVoice(room, proof.userId, voiceId, "sanction");
      if (confirmed) confirmed.removal = retirement;
      const removed = await retirement;
      if (!removed && confirmed && confirmed.removal === retirement) confirmed.removal = undefined;
      // El acuse de sanción requiere una identidad concreta, incluso sin asiento activo.
      voiceRemoved = Boolean(voiceId && voiceId !== proof.userId) && removed;
    }
  } catch { /* No confirmar una expulsión que no se pudo verificar. */ }
  reply(kicked, voiceRemoved);
}

interface DeleteRoomPayload {
  adminToken?: string;
}

export async function handleAdminKick(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  const adminId = moderator(room, _client);
  if (!adminId) return;
  const requestedId = message?.playerId;
  if (!requestedId) return;
  const authorized = () => moderator(room, _client) === adminId && !r.recoveryLocked;
  const removed = await removeModeratedPlayer(room, requestedId, undefined, authorized);
  if (!authorized()) return;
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
  authorized?: () => boolean,
): Promise<boolean | "voice_pending"> {
  const target = r.state.players.get(requestedId);
  if (!target) return false;
  if (r.state.phase !== "LOBBY" && !await cancel(requestedId, "Retiro administrativo del jugador")) return false;
  if (authorized && !authorized()) return false;
  const entry = moderationTarget(r, requestedId, target);
  if (!entry) return false;
  const [targetId, active] = entry;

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
  if (!moderator(room, _client)) return;
  const targetId = message?.playerId;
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
  const entry = currentSessionOf(r, muteKey);
  if (!entry) {
    _client.send("admin:mute-failed", { playerId: targetId });
    broadcastModerationState(r);
    return;
  }
  const [sessionId, active] = entry;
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
  if (!moderator(room, _client)) return;
  const targetId = message?.playerId;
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
  const [sessionId, active] = currentSessionOf(r, muteKey) ?? [];
  // El cliente debe poder pedir otro token aunque haya perdido la conexión de audio.
  // La confirmación al administrador sí depende de LiveKit.
  if (sessionId && active) r.clientMap.get(sessionId)?.send("admin:unmuted", { playerId: sessionId });
  const identity = active && voiceIdentity(active);
  const restored = identity && await LiveKitModerationService.unmuteParticipant(r.roomId, identity).catch(() => false);
  const [currentId, current] = currentSessionOf(r, muteKey) ?? [];
  if (restored && currentId && current && voiceIdentity(current) === identity && !r.mutedPlayerIds.has(muteKey)) {
    _client.send("admin:unmuted", { playerId: currentId });
  } else {
    _client.send("admin:unmute-failed", { playerId: targetId });
  }
  broadcastModerationState(r);
}

export async function handleAdminBan(room: MesaRoom, _client: Client, message: AdminPayload): Promise<void> {
  const r: RoomCtx = room;
  const adminId = moderator(room, _client);
  if (!adminId) return;
  const requestedId = message?.playerId;
  if (!requestedId) return;
  const target = r.state.players.get(requestedId);
  if (!target) return;
  if (!await ensureRemovableDuringHand(room, _client, requestedId)) return;
  if (room.recoveryLocked || moderator(room, _client) !== adminId) return;
  const entry = moderationTarget(room, requestedId, target);
  if (!entry) return;
  const [targetId, active] = entry;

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
