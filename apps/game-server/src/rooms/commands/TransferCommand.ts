import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { SupabaseService } from "../../services/SupabaseService";
import { redis } from "../../services/redis";
import { WALLET_CREDIT_CHANNEL, syncPlayerWallet, walletClient } from "../core/WalletSync";

/**
 * TransferCommand — transferencia desde la mesa (docs/finance/transferencias-protocolo.md).
 *
 * - Solo fuera de una mano activa del emisor: sala de espera sin cuenta atrás,
 *   o jugador en espera de la próxima partida.
 * - La base es la autoridad (`transfer_from_table`, idempotente por operationId).
 *   La mesa nunca resta ni suma fichas a mano: WalletSync las relee del ledger,
 *   así un aviso repetido o una caída del motor no descuadran nada.
 * - Una transferencia en vuelo por usuario; mientras haya alguna, la cuenta
 *   atrás no arranca la partida (ver MesaRoom).
 */

interface TransferPayload {
  operationId?: unknown;
  recipientUserId?: unknown;
  amountCents?: unknown;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_TRANSFER_CENTS = 100_000;
export const MAX_TRANSFER_CENTS = 50_000_000;

type TransferReply = { success: false; error: string; operationId?: string; retryable?: boolean };

function canTransferNow(room: MesaRoom, sender: Player): boolean {
  if (sender.isWaiting) return true;
  return room.state.phase === "LOBBY" && room.state.countdown === -1;
}

function findSessionByUserId(room: MesaRoom, userId: string): string | null {
  for (const [sessionId, player] of room.state.players.entries() as IterableIterator<[string, Player]>) {
    if (player.supabaseUserId === userId) return sessionId;
  }
  return null;
}

export async function handleTransfer(room: MesaRoom, client: Client, message: TransferPayload): Promise<void> {
  if (room.spectators.has(client.sessionId)) return;
  const reply = (payload: TransferReply | Record<string, unknown>) => {
    try {
      client.send("transfer-result", payload);
    } catch {
      // Un transporte cerrado no modifica el recibo ni dispara un segundo acuse.
      console.warn("[TransferCommand] No se pudo entregar el resultado de la transferencia.");
    }
  };

  const sender = room.state.players.get(client.sessionId) as Player | undefined;
  if (!sender || !sender.supabaseUserId) {
    reply({ success: false, error: "Jugador no válido" });
    return;
  }

  const { operationId, recipientUserId, amountCents } = message ?? {};
  if (typeof operationId !== "string" || !UUID_PATTERN.test(operationId)
      || typeof recipientUserId !== "string" || !UUID_PATTERN.test(recipientUserId)
      || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents)) {
    reply({ success: false, error: "Datos inválidos" });
    return;
  }
  if (amountCents < MIN_TRANSFER_CENTS || amountCents % MIN_TRANSFER_CENTS !== 0) {
    reply({ success: false, error: "El monto mínimo es $1.000, en múltiplos de $1.000", operationId });
    return;
  }
  if (amountCents > MAX_TRANSFER_CENTS) {
    reply({ success: false, error: "El máximo por transferencia es $500.000", operationId });
    return;
  }
  if (sender.supabaseUserId === recipientUserId) {
    reply({ success: false, error: "No puedes transferirte a ti mismo", operationId });
    return;
  }
  if (!canTransferNow(room, sender)) {
    reply({ success: false, error: "Podrás transferir cuando termine la mano", operationId });
    return;
  }
  if (amountCents > sender.chips) {
    reply({ success: false, error: "Saldo insuficiente en la mesa", operationId });
    return;
  }
  if (room.transferringUserIds.has(sender.supabaseUserId)) {
    reply({ success: false, error: "Ya hay una transferencia en curso", operationId, retryable: true });
    return;
  }

  const senderUserId = sender.supabaseUserId;
  room.transferringUserIds.add(senderUserId);
  room.transfersInFlight++;
  try {
    const result = await SupabaseService.transferFromTable({
      operationId,
      senderId: senderUserId,
      roomId: room.roomId,
      recipientId: recipientUserId,
      amountCents,
    });

    if (!result.success) {
      reply({
        success: false,
        error: result.error || "Error en la transferencia",
        operationId,
        retryable: result.retryable === true,
      });
      return;
    }

    // Las fichas se toman del ledger. Un segundo intento cubre una lectura fallida;
    // si aun así falla, el respaldo al volver a LOBBY y al reconectar lo corrige.
    if (await syncPlayerWallet(room, senderUserId) === 0 && !result.idempotent) {
      await syncPlayerWallet(room, senderUserId);
    }

    const recipientSessionId = findSessionByUserId(room, recipientUserId);
    if (recipientSessionId) await syncPlayerWallet(room, recipientUserId);
    // Aviso para cualquier otra mesa donde esté sentado el receptor (solo el userId).
    void Promise.resolve()
      .then(() => redis.publish(WALLET_CREDIT_CHANNEL, JSON.stringify({ userId: recipientUserId })))
      .catch(() => console.warn("[TransferCommand] No se pudo publicar wallet_credit."));

    reply({
      success: true,
      operationId,
      recipientName: result.recipientName,
      amountCents,
      newBalance: sender.chips,
    });

    if (recipientSessionId && !result.idempotent) {
      const recipient = room.state.players.get(recipientSessionId);
      if (recipient?.supabaseUserId === recipientUserId) {
        try {
          walletClient(room, recipientSessionId)?.send("transfer-received", {
            senderName: sender.nickname,
            amountCents,
            newBalance: recipient.chips,
          });
        } catch {
          // El emisor ya recibió el resultado confirmado por la base.
          console.warn("[TransferCommand] No se pudo notificar al destinatario.");
        }
      }
    }
  } catch {
    console.error("[TransferCommand] Error inesperado.");
    reply({
      success: false,
      error: "Error interno al procesar la transferencia",
      operationId,
      retryable: true,
    });
  } finally {
    room.transferringUserIds.delete(senderUserId);
    room.transfersInFlight--;
  }
}
