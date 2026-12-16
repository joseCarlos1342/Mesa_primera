import { RoomServiceClient } from "livekit-server-sdk";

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

  static async muteParticipant(roomName: string, identity: string): Promise<boolean> {
    const url = liveKitHttpUrl();
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !apiSecret || !roomName || !identity) return false;

    try {
      const roomService = new RoomServiceClient(url, apiKey, apiSecret);
      const participant = await roomService.getParticipant(roomName, identity);
      await Promise.all(
        participant.tracks.map((track) =>
          roomService.mutePublishedTrack(roomName, identity, track.sid, true)
        )
      );
      await roomService.updateParticipant(roomName, identity, {
        permission: { canPublish: false },
      });
      return true;
    } catch (error) {
      console.error("[LiveKitModerationService] Error silencing participante:", error instanceof Error ? error.name : "unknown");
      return false;
    }
  }

  static async unmuteParticipant(roomName: string, identity: string): Promise<boolean> {
    const url = liveKitHttpUrl();
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!url || !apiKey || !apiSecret || !roomName || !identity) return false;

    try {
      const roomService = new RoomServiceClient(url, apiKey, apiSecret);
      const participant = await roomService.getParticipant(roomName, identity);
      await Promise.all(
        participant.tracks.map((track) =>
          roomService.mutePublishedTrack(roomName, identity, track.sid, false)
        )
      );
      await roomService.updateParticipant(roomName, identity, {
        permission: { canPublish: true },
      });
      return true;
    } catch (error) {
      console.error("[LiveKitModerationService] Error reactivando participante:", error instanceof Error ? error.name : "unknown");
      return false;
    }
  }
}
