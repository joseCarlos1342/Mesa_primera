import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";

// La reserva se mantiene al cambiar de transporte durante la gracia de 60 s.
// Su identificador privado protege una plaza nueva ante una baja tardía.
const leases = new WeakMap<MesaRoom, Map<string, string>>();

export function trackBetaSeat(room: MesaRoom, userId: string, leaseId: string): void {
  let seats = leases.get(room);
  if (!seats) {
    seats = new Map();
    leases.set(room, seats);
  }
  seats.set(userId, leaseId);
}

export function betaSeatLease(room: MesaRoom, userId: string): string | undefined {
  return leases.get(room)?.get(userId);
}

export function hasBetaSeat(room: MesaRoom, userId: string): boolean {
  return leases.get(room)?.has(userId) ?? false;
}

export async function verifyBetaSeats(room: MesaRoom): Promise<boolean> {
  const seats = leases.get(room);
  // Un roster restaurado tampoco autoriza otra mano sin confirmación de la base.
  const ids = seatedUserIds(room);
  if (seats && !ids.every(id => seats.has(id))) return false;
  return SupabaseService.renewTableSeats(room.roomId, ids);
}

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
    console.warn(`[TableSeats] ${label} falló.`);
  }
}

export function heartbeatTableSeats(room: MesaRoom): Promise<void> {
  const userIds = seatedUserIds(room);
  if (userIds.length === 0) return Promise.resolve();
  return safely("heartbeat", () => SupabaseService.renewTableSeats(room.roomId, userIds));
}

export function releaseTableSeat(room: MesaRoom, userId: string): Promise<void> {
  if (!userId) return Promise.resolve();
  // Si el mismo usuario sigue en la sala con otra sesión, conserva el asiento.
  if (seatedUserIds(room).includes(userId)) return Promise.resolve();
  const leaseId = leases.get(room)?.get(userId);
  leases.get(room)?.delete(userId);
  return safely("liberar asiento", () => leaseId
    ? SupabaseService.releaseTableSeats(room.roomId, [userId], leaseId)
    : SupabaseService.releaseTableSeats(room.roomId, [userId]));
}

export function releaseAllTableSeats(room: MesaRoom): Promise<void> {
  return safely("liberar asientos de la sala", () => SupabaseService.releaseTableSeats(room.roomId));
}

export function startTableSeatHeartbeat(room: MesaRoom) {
  return room.clock.setInterval(() => { void heartbeatTableSeats(room); }, TABLE_SEAT_HEARTBEAT_MS);
}
