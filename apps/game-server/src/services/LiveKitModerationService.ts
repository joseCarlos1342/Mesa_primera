import { RoomServiceClient, TrackSource } from "livekit-server-sdk";

import { betaVoiceOrigin } from "./beta-integrations";

function liveKitHttpUrl(): string | undefined {
  return betaVoiceOrigin()?.replace(/^wss:/, "https:");
}

export class LiveKitModerationService {
  static async removeParticipant(roomName: string, identity: string): Promise<boolean> {
    const url = liveKitHttpUrl();
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !apiSecret || !roomName || !identity) return false;

    const revokeSeat = identity.startsWith("seat-");
    try {
      const roomService = new RoomServiceClient(url, apiKey, apiSecret);
      if (revokeSeat) {
        // El margen cubre firmas en curso. Un asiento retirado nunca se reutiliza.
        const revokeTokenTs = BigInt(Math.floor(Date.now() / 1000) + 30);
        await roomService.removeParticipant(roomName, identity, { revokeTokenTs });
      } else {
        await roomService.removeParticipant(roomName, identity);
      }
      return true;
    } catch (error) {
      // Con un corte explícito, LiveKit Cloud confirma incluso si no había conexión.
      // Un 404 inesperado no confirma la revocación de un token de asiento sin usar.
      if (!revokeSeat && error instanceof Error && "status" in error && error.status === 404
          && "code" in error && error.code === "not_found") return true;
      console.error("[LiveKitModerationService] Error expulsando participante:", error instanceof Error ? error.name : "unknown");
      return false;
    }
  }

  static muteParticipant(roomName: string, identity: string): Promise<boolean> {
    return LiveKitModerationService.scheduleMute(roomName, identity, true);
  }

  static unmuteParticipant(roomName: string, identity: string): Promise<boolean> {
    return LiveKitModerationService.scheduleMute(roomName, identity, false);
  }

  // Las órdenes del panel y la reconexión comparten el mismo orden por asiento.
  // Una expulsión puede revocar el acceso inmediatamente, sin esperar esta cola.
  private static readonly pending = new Map<string, Promise<boolean>>();

  private static async scheduleMute(roomName: string, identity: string, muted: boolean): Promise<boolean> {
    const key = JSON.stringify([roomName, identity]);
    const queue = LiveKitModerationService.pending;
    const apply = () => LiveKitModerationService.applyMute(roomName, identity, muted);
    const previous = queue.get(key);
    const current = previous ? previous.then(apply, apply) : apply();
    queue.set(key, current);
    try {
      return await current;
    } finally {
      if (queue.get(key) === current) queue.delete(key);
    }
  }

  private static async applyMute(roomName: string, identity: string, muted: boolean): Promise<boolean> {
    const url = liveKitHttpUrl();
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !apiSecret || !roomName || !identity) return false;

    try {
      const roomService = new RoomServiceClient(url, apiKey, apiSecret);
      const participant = await roomService.getParticipant(roomName, identity);
      // Al fallar una pista, las demás aún pueden cambiar el estado en LiveKit.
      const tracks = await Promise.allSettled(
        participant.tracks.map((track) =>
          roomService.mutePublishedTrack(roomName, identity, track.sid, muted)
        )
      );
      const complete = tracks.every(track => track.status === "fulfilled");
      if (!muted && !complete) return false;
      // LiveKit sustituye los permisos completos. Al silenciar se conserva la escucha.
      await roomService.updateParticipant(roomName, identity, {
        permission: {
          canSubscribe: true,
          canPublish: !muted,
          canPublishSources: muted ? [] : [TrackSource.MICROPHONE],
          canPublishData: false,
          canUpdateMetadata: false,
        },
      });
      return complete;
    } catch (error) {
      console.error("[LiveKitModerationService] Error al moderar la voz:", error instanceof Error ? error.name : "unknown");
      return false;
    }
  }
}
