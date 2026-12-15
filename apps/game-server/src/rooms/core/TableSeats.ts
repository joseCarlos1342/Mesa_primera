import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";

/**
 * TableSeats — mantiene `public.table_seats` para que la base bloquee retiros
 * de jugadores sentados. Un jugador desconectado dentro de la gracia de 60 s
 * sigue sentado. La base considera libre un asiento sin heartbeat en 2 min,
 * así que si el servidor cae los retiros se liberan solos.
 */

export const TABLE_SEAT_HEARTBEAT_MS = 30_000;

function seatedUserIds(room: MesaRoom): string[] {
  return (Array.from(room.state.players.values()) as Player[])
    .map((player) => player.supabaseUserId)
    .filter((userId): userId is string => Boolean(userId));
}

async function safely(label: string, operation: () => Promise<unknown>): Promise<void> {
  try {
    await operation();
  } catch (err) {
    console.warn(`[TableSeats] ${label} falló:`, (err as Error)?.message);
  }
}

export function registerTableSeat(room: MesaRoom, userId: string): Promise<void> {
  if (!userId) return Promise.resolve();
  return safely("registrar asiento", () => SupabaseService.upsertTableSeats(room.roomId, [userId]));
}

export function heartbeatTableSeats(room: MesaRoom): Promise<void> {
  const userIds = seatedUserIds(room);
  if (userIds.length === 0) return Promise.resolve();
  return safely("heartbeat", () => SupabaseService.upsertTableSeats(room.roomId, userIds));
}

export function releaseTableSeat(room: MesaRoom, userId: string): Promise<void> {
  if (!userId) return Promise.resolve();
  // Si el mismo usuario sigue en la sala con otra sesión, conserva el asiento.
  if (seatedUserIds(room).includes(userId)) return Promise.resolve();
  return safely("liberar asiento", () => SupabaseService.releaseTableSeats(room.roomId, [userId]));
}

export function releaseAllTableSeats(room: MesaRoom): Promise<void> {
  return safely("liberar asientos de la sala", () => SupabaseService.releaseTableSeats(room.roomId));
}

export function startTableSeatHeartbeat(room: MesaRoom) {
  return room.clock.setInterval(() => { void heartbeatTableSeats(room); }, TABLE_SEAT_HEARTBEAT_MS);
}
