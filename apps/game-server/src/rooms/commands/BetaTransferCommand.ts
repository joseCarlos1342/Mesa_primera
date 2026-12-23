import type { Client } from 'colyseus';
import type { Player } from '../../schemas/GameState';
import { SupabaseService, type BetaTransferRequest, type WalletSnapshot } from '../../services/SupabaseService';
import type { MesaRoom } from '../MesaRoom';
import { MIN_BALANCE_CENTS } from '../core/constants';
import { betaSeatLease } from '../core/TableSeats';
import { getWalletCursor, hasPendingWalletSync, setWalletCursor } from '../core/WalletSync';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STEP_CENTS = 100_000;
const MAX_CENTS = 5_000_000;

// La reserva se conserva al reconectar. Un transporte nuevo no reinicia la
// ventana y las salas que se cierran no dejan temporizadores pendientes.
const attempts = new WeakMap<MesaRoom, Map<string, { expires: number; count: number }>>();

function allowAttempt(room: MesaRoom, lease: string): boolean {
  const now = performance.now();
  const buckets = attempts.get(room) ?? new Map<string, { expires: number; count: number }>();
  attempts.set(room, buckets);
  for (const [key, bucket] of buckets) if (bucket.expires <= now) buckets.delete(key);
  const current = buckets.get(lease) ?? { expires: now + 60_000, count: 0 };
  buckets.set(lease, current);
  return ++current.count <= 5;
}

// Una respuesta perdida puede preceder al COMMIT. Una lectura inmediata de la
// billetera no descarta ese caso. Solo el recibo o dos plazas nuevas lo resuelven.
const unconfirmed = new WeakMap<MesaRoom, BetaTransferRequest>();

export function hasUnconfirmedBetaTransfer(room: MesaRoom): boolean {
  const pending = unconfirmed.get(room);
  if (!pending) return false;
  if (betaSeatLease(room, pending.senderId) === pending.senderLease
    || betaSeatLease(room, pending.recipientId) === pending.recipientLease) return true;
  unconfirmed.delete(room);
  return false;
}

function participant(room: MesaRoom, sessionId: string): Player | undefined {
  const p = room.state.players.get(sessionId);
  if (p?.connected && p.supabaseUserId && !p.lobbyStatus && !p.isWaiting && !room.spectators.has(sessionId)
    && room.clientMap.has(sessionId) && !room.waitingRoom.debtBlocked.has(sessionId)
    && !room.hasPendingApuesta4Credit(p.supabaseUserId) && getWalletCursor(room, p.supabaseUserId) !== undefined) return p;
  return undefined;
}

function applyConfirmed(room: MesaRoom, userId: string, lease: string, snapshot: WalletSnapshot) {
  // Un reingreso puede haber cambiado el transporte mientras la RPC estaba en vuelo.
  // Una respuesta histórica tampoco debe pisar las fichas de una mano posterior.
  const cursor = getWalletCursor(room, userId);
  if (betaSeatLease(room, userId) !== lease || cursor === undefined || cursor >= snapshot.cursor) return;
  for (const player of room.state.players.values()) {
    if (player.supabaseUserId !== userId) continue;
    setWalletCursor(room, userId, snapshot.cursor);
    player.chips = snapshot.balanceCents;
    return;
  }
}

export async function handleBetaTransfer(room: MesaRoom, client: Client, message: unknown): Promise<void> {
  if (room.spectators.has(client.sessionId) || room.clientMap.get(client.sessionId) !== client) return;
  const payload = message as { operationId?: unknown; recipientSessionId?: unknown; amountCents?: unknown } | null;
  const { operationId, recipientSessionId, amountCents } = payload ?? {};
  const validId = typeof operationId === 'string' && UUID.test(operationId);
  const reply = (result: Record<string, unknown>) => {
    if (room.clientMap.get(client.sessionId) !== client || room.spectators.has(client.sessionId)) return;
    try {
      client.send('beta-transfer-result', result);
    } catch {
      // El cierre del transporte no altera el recibo ni el cursor ya confirmado.
      console.warn('[BetaTransferCommand] No se pudo entregar el resultado.');
    }
  };
  const reject = (error: string, retryable = false) => reply({
    success: false, operationId: validId ? operationId : undefined, error, retryable,
  });
  if (!validId || typeof recipientSessionId !== 'string' || typeof amountCents !== 'number'
    || !Number.isSafeInteger(amountCents) || amountCents < STEP_CENTS || amountCents > MAX_CENTS
    || amountCents % STEP_CENTS !== 0) return reject('Solicitud inválida');

  if (room.state.phase !== 'LOBBY' || room.state.countdown !== -1 || room.isDisposedForJoin
    || room.recoveryLocked || room.financialReviewLocked || room.pendingPiqueSettlement
    || room.closingAwardsInFlight || room.ledgerWritesInFlight || room.apuesta4DismissBlocked
    || room.waitingRoom.debtInFlight.size || room.hasPendingHandCancellation()) {
    return reject('Solo puedes enviar fichas en la sala de espera antes de la cuenta atrás.');
  }
  if (room.transfersInFlight || hasPendingWalletSync(room)) return reject('Espera a que se actualicen las fichas.', true);
  const sender = participant(room, client.sessionId);
  const recipient = participant(room, recipientSessionId);
  if (!sender || !recipient || sender.supabaseUserId === recipient.supabaseUserId) return reject('Jugador no disponible.');
  const senderId = sender.supabaseUserId;
  const recipientId = recipient.supabaseUserId;
  const senderLease = betaSeatLease(room, senderId);
  const recipientLease = betaSeatLease(room, recipientId);
  if (!senderLease || !recipientLease) return reject('No se pudieron verificar los asientos.');

  // La RPC controla el saldo mínimo después de buscar un recibo previo. Una
  // repetición válida puede llegar cuando el emisor ya gastó las fichas.
  const minEntry = Math.max(MIN_BALANCE_CENTS, room.metadata?.minEntry ?? 0);
  // El alias visible procede del asiento. SQL exige que corresponda a ese
  // destinatario antes del débito, aunque el cliente haya falseado su apodo.
  const request = {
    operationId, senderId, recipientId, recipientAlias: recipient.nickname, amountCents,
    roomId: room.roomId, senderLease, recipientLease, minEntry,
  };
  const previous = hasUnconfirmedBetaTransfer(room) ? unconfirmed.get(room) : undefined;
  if (previous && (previous.operationId !== operationId || previous.senderId !== senderId
    || previous.recipientId !== recipientId || previous.amountCents !== amountCents
    || previous.senderLease !== senderLease || previous.recipientLease !== recipientLease)) {
    return reject('Hay un envío sin confirmar. Los jugadores afectados deben salir y volver a entrar.');
  }
  if (!allowAttempt(room, senderLease)) return reject('Espera un minuto antes de volver a intentarlo.', true);
  room.transfersInFlight++;
  try {
    let result = await SupabaseService.transferBetaTable(request);
    if (!result.success && result.retryable && !room.isDisposedForJoin
      && senderLease === betaSeatLease(room, senderId) && recipientLease === betaSeatLease(room, recipientId)) {
      unconfirmed.set(room, request);
      result = await SupabaseService.transferBetaTable(request);
    }
    if (!result.success) {
      if (!result.retryable && !unconfirmed.has(room)) return reject(result.error);
      unconfirmed.set(room, request);
      room.stopCountdown();
      room.broadcast('error', { message: 'Envío pendiente de confirmación. Si persiste, ambos jugadores deben salir y volver a entrar.' });
      return reject('Reintenta el mismo envío o revisa el historial de fichas.', true);
    }
    unconfirmed.delete(room);
    applyConfirmed(room, senderId, senderLease, result.sender);
    applyConfirmed(room, recipientId, recipientLease, result.recipient);
    reply({
      success: true, operationId, amountCents, display_reference: result.display_reference, senderBalanceAfter: result.sender.balanceCents,
    });
  } finally {
    room.transfersInFlight--;
    if (!room.isDisposedForJoin && !room.financialReviewLocked && !room.recoveryLocked) room.checkStartCountdown();
  }
}
