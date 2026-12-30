import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import type { Player } from "../../schemas/GameState";
import { AntiCheatService } from "../../services/AntiCheatService";
import { evaluateHand } from '../combinations';
import { sendDeclarationOption } from "../phases/DeclararJuegoPhase";
import { MIN_BALANCE_CENTS } from "../core/constants";

/**
 * RoomLifecycleCommand — handlers cortos de ciclo de vida del jugador en sala.
 * Agrupa: `toggleReady`, `abandon`, `request-resync` (Fase 2.3 extendida).
 */

type RoomCtx = MesaRoom;

interface ToggleReadyPayload {
  isReady?: boolean;
}

interface MesaMetadataLike {
  minEntry?: number;
  minPique?: number;
  disabledChips?: number[];
  isCustom?: boolean;
}

export function handleToggleReady(room: MesaRoom, client: Client, message: ToggleReadyPayload): void {
  const r: RoomCtx = room;
  if (r.state.phase !== "LOBBY") return;

  const player = r.state.players.get(client.sessionId);
  if (!player || player.isWaiting) return;

  // Bloquear "Listo" si el saldo es menor al pique mínimo
  if (message.isReady && player.chips < r.state.minPique) {
    const formatted = new Intl.NumberFormat("es-CO", {
      style: "currency",
      currency: "COP",
      maximumFractionDigits: 0,
    }).format(r.state.minPique / 100);
    client.send("insufficient-balance", {
      required: r.state.minPique,
      current: player.chips,
      message: `Tu saldo es insuficiente para el pique mínimo (${formatted}). Recarga tu cuenta para seguir jugando.`,
    });
    return;
  }

  player.isReady = !!message.isReady;

  r.checkStartCountdown();
}

export function handleAbandon(room: MesaRoom, client: Client): void {
  const r: RoomCtx = room;
  const player = r.state.players.get(client.sessionId);
  console.log(`[MesaRoom] Abandono voluntario de ${player?.nickname || client.sessionId}`);
  r.removePlayer(client.sessionId);
}

/** Solo el ingreso y la reconexión confirmada pueden asociar un transporte al asiento. */
export function connectedPlayer(room: MesaRoom, client: Client) {
  const id = client.sessionId;
  if (room.isDisposedForJoin || room.spectators.has(id) || room.clientMap.get(id) !== client) return;
  const player = room.state.players.get(id);
  return player?.connected ? player : undefined;
}

export function sendPendingPasoChoice(room: MesaRoom, player: Player, client: Client): void {
  if (room.pendingPasoJuegoPlayerId === client.sessionId && player.cards) {
    client.send('paso-juego-choice', { hasJuego: true, handType: evaluateHand(player.cards).type });
  }
}

export function handleRequestResync(room: MesaRoom, client: Client): void {
  const r: RoomCtx = room;
  const player = connectedPlayer(r, client);
  if (!player || !AntiCheatService.allowResync(client, player.supabaseUserId)) return;
  if (!player.isWaiting) {
    if (player.cards) room.sendPrivateCards(client.sessionId);
    sendPendingPasoChoice(room, player, client);
    if (r.state.phase === 'DECLARAR_JUEGO' && !player.isFolded && !player.hasActed) {
      sendDeclarationOption(client, player);
    }
  }

  // Colyseus 0.18 ya no conserva mensajes enviados antes de registrar callbacks.
  // Reenviar también la configuración una vez que el cliente confirma sus handlers.
  const meta = r.metadata as MesaMetadataLike;
  client.send("room-config", {
    ...(r.references && { references: { ...r.references, game: r.state.phase === 'LOBBY' ? undefined : r.references.game } }),
    disabledChips: meta?.disabledChips || [],
    minEntry: meta?.minEntry || MIN_BALANCE_CENTS,
    minPique: r.state.minPique,
    isCustom: meta?.isCustom || false,
  });
}
