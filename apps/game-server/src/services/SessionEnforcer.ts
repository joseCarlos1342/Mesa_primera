import type { Client } from 'colyseus';
import { SupabaseService } from './SupabaseService';
import type { MesaRoom } from "../rooms/MesaRoom";
import type { Player } from "../schemas/GameState";
import { createRedisSubscriber } from "./redis";
import { WALLET_CREDIT_CHANNEL, handleWalletCreditMessage } from "../rooms/core/WalletSync";

export function setupSessionKickListener(room: MesaRoom): void {
  const r = room;
  try {
    r.redisSub = createRedisSubscriber();
    r.redisSub.subscribe("session_kick", WALLET_CREDIT_CHANNEL).catch(() => {
      console.warn("[MesaRoom] Redis subscribe failed.");
    });

    r.redisSub.on("message", (channel: string, message: string) => {
      if (channel === WALLET_CREDIT_CHANNEL) {
        handleWalletCreditMessage(room, message);
        return;
      }
      if (channel !== "session_kick") return;
      try {
        const { userId, deviceId } = JSON.parse(message);
        handleSessionKick(room, userId, deviceId);
      } catch {
        console.warn("[MesaRoom] Invalid session_kick payload.");
      }
    });

    r.redisSub.on("error", () => {
      if (process.env.NODE_ENV === "development") {
        console.warn("[MesaRoom] Redis sub error.");
      }
    });
  } catch {
    console.warn("[MesaRoom] Could not setup session kick listener.");
  }
}

export function handleSessionKick(room: MesaRoom, userId: string, newDeviceId: string): void {
  if (room.sessions) {
    if (typeof userId === 'string' && typeof newDeviceId === 'string') void room.sessions.reconcile(userId);
    return;
  }
  const r = room;
  // Find any connected clients with this userId but a DIFFERENT deviceId
  for (const [sessionId, player] of r.state.players.entries()) {
    if (
      player.supabaseUserId === userId &&
      player.deviceId !== newDeviceId
    ) {
      const targetClient = r.clientMap.get(sessionId) || r.clients.find(c => c.sessionId === sessionId);
      if (targetClient) {
        targetClient.send("ForceLogout", {
          message: "Se ha iniciado sesión en otro dispositivo. Tu sesión actual ha expirado.",
        });
        // Small delay so the client receives the message before disconnect
        setTimeout(() => {
          targetClient.leave(4001, "Session replaced by new login");
        }, 500);
      }
    }
  }
}

/** En Beta 1 Redis adelanta la consulta. Solo el perfil confirmado decide la baja. */
export class BetaSessionGuard {
  private checking?: Promise<void>;
  private readonly closing = new WeakSet<Client>();
  private readonly restoring = new WeakMap<Client, Promise<boolean>>();
  private readonly refused = new WeakSet<Client>();

  private readonly unavailable = new WeakSet<Player>();

  constructor(
    private readonly room: MesaRoom,
    private readonly restoreVoice: (room: MesaRoom, player: Player, client: Client) => Promise<void>,
  ) {}

  isUnavailable(player: Player) { return this.unavailable.has(player); }

  isClosing(client: Client) { return this.closing.has(client); }
  wasRefused(client: Client) { return this.refused.has(client); }

  isOpen(client: Client) {
    return 'readyState' in client.ref && client.ref.readyState === WebSocket.OPEN;
  }

  canRestore(client: Client): Promise<boolean> {
    const pending = this.restoring.get(client);
    if (pending) return pending;
    const check = this.checkReturn(client).then(valid => {
      if (!valid) this.refused.add(client);
      return valid;
    });
    this.restoring.set(client, check);
    return check;
  }

  private async checkReturn(client: Client) {
    const player = this.room.state.players.get(client.sessionId);
    const id = player?.supabaseUserId;
    if (!id || !player?.deviceId) return false;
    let devices = await SupabaseService.getPlayerDevices([id]);
    if (devices?.get(id) === player.deviceId && this.room.mutedPlayerIds.has(id)
        && this.room.state.players.get(client.sessionId) === player && !this.room.isDisposedForJoin) {
      // onReconnect y el envío de cartas esperan juntos la última lectura.
      await this.restoreVoice(this.room, player, client);
      devices = await SupabaseService.getPlayerDevices([id]);
    }
    if (devices === null) this.unavailable.add(player);
    else this.unavailable.delete(player);
    return this.isOpen(client) && !this.room.isDisposedForJoin
      && this.room.state.players.get(client.sessionId) === player
      && devices?.get(id) === player.deviceId;
  }

  reconcile(notified?: string): Promise<void> {
    if (this.checking) return this.checking;
    const room = this.room;
    const active: { key: string; player: Player; client: Client; id: string }[] = [];
    for (const [key, player] of room.state.players.entries()) {
      const client = room.clientMap.get(key);
      const id = player.supabaseUserId;
      if (player.connected && client && id && !this.closing.has(client)) active.push({ key, player, client, id });
    }
    if (!active.length || (notified && !active.some(p => p.id === notified))) return Promise.resolve();
    this.checking = SupabaseService.getPlayerDevices(active.map(p => p.id)).then(devices => {
      for (const { key, player, client, id } of active) {
        if (room.isDisposedForJoin || !player.connected || room.state.players.get(key) !== player
          || room.clientMap.get(key) !== client || (devices && player.deviceId && devices.get(id) === player.deviceId)) continue;
        if (devices === null) this.unavailable.add(player);
        this.closing.add(client);
        try {
          if (devices) client.send('ForceLogout', { message: 'La sesión de este dispositivo ya no está vigente.' });
        } catch { /* El transporte puede haberse cerrado durante la consulta. */ }
        try {
          client.leave(devices ? 4001 : 1013, devices ? 'Session replaced' : 'Session check unavailable');
        } catch { /* Continuar con los demás jugadores. */ }
      }
    }).finally(() => { this.checking = undefined; });
    return this.checking;
  }
}
