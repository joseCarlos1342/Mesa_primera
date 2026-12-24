import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";
import { AlertService } from "../../services/AlertService";
import { EXTERNAL_WALLET_MOVEMENT_TYPES } from "../../services/wallet-movements";

/**
 * WalletSync — refleja en `player.chips` las recargas, los bonos, los ajustes del admin y
 * las transferencias que ocurren mientras el jugador está sentado, en cualquier fase.
 *
 * - La web y el motor publican `{ userId }` en el canal Redis `wallet_credit`
 *   tras aprobar una recarga o confirmar una transferencia.
 *   El mensaje es solo un aviso: el monto se lee del ledger, nunca del payload.
 * - Cada sala guarda por usuario el último `ledger.sequence` aplicado. Se aplican
 *   solo filas `deposit`/`adjustment`/`transfer`/`bonus` con sequence mayor, así un aviso repetido
 *   o una sincronización de respaldo no suman dos veces.
 * - Las sincronizaciones de un mismo usuario se serializan.
 */

export const WALLET_CREDIT_CHANNEL = "wallet_credit";

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_TYPES = new Set(EXTERNAL_WALLET_MOVEMENT_TYPES);

interface RoomWalletState {
  cursors: Map<string, number>;
  inFlight: Map<string, Promise<number | null>>;
  deposits: Map<string, number>;
}

const roomStates = new WeakMap<MesaRoom, RoomWalletState>();

function stateOf(room: MesaRoom): RoomWalletState {
  let state = roomStates.get(room);
  if (!state) {
    state = { cursors: new Map(), inFlight: new Map(), deposits: new Map() };
    roomStates.set(room, state);
  }
  return state;
}

function findPlayerByUserId(room: MesaRoom, userId: string): [string, Player] | undefined {
  for (const [sessionId, player] of room.state.players.entries() as IterableIterator<[string, Player]>) {
    if (player.supabaseUserId === userId) return [sessionId, player];
  }
  return undefined;
}

export function setWalletCursor(room: MesaRoom, userId: string, cursor: number): void {
  if (!userId || !Number.isSafeInteger(cursor) || cursor < 0) return;
  stateOf(room).cursors.set(userId, cursor);
}

export function hasWalletCursor(room: MesaRoom, userId: string): boolean {
  return stateOf(room).cursors.has(userId);
}

export function clearWalletCursor(room: MesaRoom, userId: string): void {
  if (!userId) return;
  stateOf(room).cursors.delete(userId);
  stateOf(room).deposits.delete(userId);
}

/** El transporte puede cambiar durante la lectura del ledger. */
export function walletClient(room: MesaRoom, sessionId: string) {
  const client = room.clientMap.get(sessionId);
  return client?.sessionId === sessionId && !room.spectators.has(sessionId) ? client : undefined;
}

/** Último depósito aplicado, aunque la notificación de Redis se adelante al sondeo. */
export function lastCreditedDeposit(room: MesaRoom, userId: string) {
  return stateOf(room).deposits.get(userId);
}

/** Indica si hay alguna lectura externa de ledger aún en vuelo en esta sala. */
export function hasPendingWalletSync(room: MesaRoom): boolean {
  const state = roomStates.get(room);
  return Boolean(state && state.inFlight.size > 0);
}

async function applyExternalMovements(room: MesaRoom, userId: string): Promise<number | null> {
  const state = stateOf(room);
  const startCursor = state.cursors.get(userId);
  if (startCursor === undefined) return null;

  let rows;
  try {
    rows = await SupabaseService.getExternalWalletMovements(userId, startCursor);
  } catch (err) {
    console.warn(`[WalletSync] No se pudo leer el ledger de ${userId}:`, (err as Error)?.message);
    return null;
  }
  if (!rows) return null;

  // El cursor pudo reiniciarse durante la espera (reingreso en LOBBY con saldo nuevo).
  let cursor = state.cursors.get(userId);
  if (cursor === undefined) return null;
  const entry = findPlayerByUserId(room, userId);
  if (!entry) return null;
  const [sessionId, player] = entry;

  let delta = 0;
  let deposit: number | undefined;
  for (const row of rows) {
    if (row.sequence <= cursor || !EXTERNAL_TYPES.has(row.type) || row.amount_cents <= 0) continue;
    delta += row.direction === "credit" ? row.amount_cents : -row.amount_cents;
    if (row.type === "deposit" && row.direction === "credit") deposit = row.sequence;
    cursor = row.sequence;
  }
  if (delta !== 0 && ((room.pendingPiqueSettlement && room.hasPendingPiqueSettlementForUser(userId))
      || room.hasPendingApuesta4Credit?.(userId))) {
    // El delta externo puede depender de un crédito ya confirmado en
    // SQL, pero aún ausente en RAM. No consumir el cursor ni aplicar por partes.
    if (!room.financialReviewLocked) {
      room.lockForFinancialReview('Mesa bloqueada: cambio de saldo durante una liquidación.');
      void AlertService.recoveryManualReview(room.currentGameId, room.roomId).catch(() => undefined);
    }
    return null;
  }
  state.cursors.set(userId, cursor);
  if (deposit !== undefined) state.deposits.set(userId, deposit);
  if (delta === 0) return 0;

  const before = player.chips;
  player.chips = Math.max(0, before + delta);
  if (before + delta < 0) {
    console.warn(`[WalletSync] Ajuste negativo de ${player.nickname} supera las fichas libres en mesa; se dejan en 0.`);
  }
  console.log(`[WalletSync] ${player.nickname}: ${before} → ${player.chips} (delta ${delta}, fase ${room.state.phase})`);

  // El cursor ya avanzó. Un fallo del transporte no revierte un movimiento confirmado.
  try {
    walletClient(room, sessionId)?.send("wallet-updated", { deltaCents: delta, chips: player.chips });
  } catch {
    console.warn('[WalletSync] No se pudo notificar el cambio de saldo.');
  }
  // Una recarga acreditada puede sacar al jugador del flujo sin saldo.
  void room.onPlayerChipsChanged?.(sessionId)?.catch(() => {
    console.warn('[WalletSync] No se pudo reevaluar el asiento.');
  });
  return player.chips - before;
}

/** Aplica los movimientos externos pendientes del usuario. Devuelve el cambio en fichas. */
export function syncPlayerWallet(room: MesaRoom, userId: string): Promise<number> {
  return syncPlayerWalletChecked(room, userId).then(delta => delta ?? 0);
}

/** null significa que no hay una lectura confirmada para tomar decisiones sobre el asiento. */
export function syncPlayerWalletChecked(room: MesaRoom, userId: string): Promise<number | null> {
  if (!userId) return Promise.resolve(null);
  const state = stateOf(room);
  if (!state.cursors.has(userId) && !state.inFlight.has(userId)) return Promise.resolve(null);
  const previous = state.inFlight.get(userId) ?? Promise.resolve(0);
  // Solo se encadenan promesas cuyo rechazo ya se maneja al entrar en la cola.
  const next = previous
    .then(() => applyExternalMovements(room, userId))
    .catch(() => null);
  state.inFlight.set(userId, next);
  void next.finally(() => {
    if (state.inFlight.get(userId) === next) state.inFlight.delete(userId);
  });
  return next;
}

/** Respaldo cuando Redis no avisa: sincroniza a todos los jugadores identificados. */
export async function syncAllSeatedWallets(room: MesaRoom): Promise<void> {
  const userIds = (Array.from(room.state.players.values()) as Player[])
    .map((player) => player.supabaseUserId)
    .filter((userId): userId is string => Boolean(userId));
  await Promise.all(userIds.map((userId) => syncPlayerWallet(room, userId)));
}

/** Maneja un mensaje del canal `wallet_credit`. Ignora usuarios que no están en esta sala. */
export function handleWalletCreditMessage(room: MesaRoom, message: string): void {
  let userId: unknown;
  try {
    userId = (JSON.parse(message) as { userId?: unknown })?.userId;
  } catch {
    console.warn("[WalletSync] Payload inválido en wallet_credit");
    return;
  }
  if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) return;
  if (!findPlayerByUserId(room, userId)) return;
  void syncPlayerWallet(room, userId);
}
