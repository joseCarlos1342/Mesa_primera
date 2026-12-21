import type { MesaRoom } from '../rooms/MesaRoom';

/** Colyseus y Socket.IO comparten proceso. Nunca se serializa el mapa de asientos. */
const rooms = new Map<string, MesaRoom>();
let notify: (() => void) | undefined;

export function watchCommunityTables(listener: () => void) {
  notify = listener;
}

export function updateCommunityTable(room: MesaRoom, disposed = false) {
  if (disposed) {
    if (rooms.get(room.roomId) !== room) return;
    rooms.delete(room.roomId);
  } else {
    rooms.set(room.roomId, room);
  }
  notify?.();
}

export function communitySeats() {
  const reserved = new Set<string>();
  const connected = new Set<string>();
  for (const room of rooms.values()) {
    for (const player of room.state.players.values()) {
      if (!player.supabaseUserId) continue;
      reserved.add(player.supabaseUserId);
      if (player.connected) connected.add(player.supabaseUserId);
    }
  }
  return { reserved, connected };
}

/** Se resuelve el asiento en el motor. Un apodo de pantalla nunca identifica una cuenta. */
export function tableFriend(roomId: string, userId: string, seat: string) {
  const room = rooms.get(roomId);
  const target = room?.state.players.get(seat)?.supabaseUserId;
  if (!room || !target || target === userId) return null;
  for (const player of room.state.players.values()) {
    if (player.connected && player.supabaseUserId === userId) return target;
  }
  return null;
}

/** Solo el titular de una plaza confirmada en espera puede invitar. */
export function invitationTable(roomId: string, host: string) {
  const room = rooms.get(roomId);
  if (!room || room.recoveryLocked || room.financialReviewLocked || room.state.adminPaused
      || room.state.phase !== 'LOBBY' || room.state.countdown >= 0
      || room.state.players.size >= room.state.maxPlayers) return null;
  const seated = Array.from(room.state.players.values()).some(p =>
    p.supabaseUserId === host && p.connected && !p.isWaiting && !p.lobbyStatus);
  const entry = room.metadata?.minEntry;
  const pique = room.state.minPique;
  if (!seated || !Number.isSafeInteger(entry) || entry <= 0 || !Number.isSafeInteger(pique) || pique <= 0) return null;
  return { roomId, table: String(room.metadata.tableName).slice(0, 80), entry, pique };
}
