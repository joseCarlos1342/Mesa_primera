import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getParticipant, mutePublishedTrack, updateParticipant, removeParticipant, RoomServiceClient } = vi.hoisted(() => ({
  getParticipant: vi.fn(),
  mutePublishedTrack: vi.fn(),
  updateParticipant: vi.fn(),
  removeParticipant: vi.fn(),
  RoomServiceClient: vi.fn(),
}));

vi.mock("livekit-server-sdk", () => ({
  RoomServiceClient: class {
    constructor(...args: unknown[]) {
      RoomServiceClient(...args);
    }
    getParticipant = getParticipant;
    mutePublishedTrack = mutePublishedTrack;
    updateParticipant = updateParticipant;
    removeParticipant = removeParticipant;
  },
}));

import { LiveKitModerationService } from "../LiveKitModerationService";

describe("LiveKitModerationService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MESA_BETA_TARGET", "beta1-demo");
    vi.stubEnv("MESA_BETA_LIVEKIT_URL", "wss://voice.example.com");
    process.env.LIVEKIT_URL = "wss://voice.example.com";
    process.env.LIVEKIT_API_KEY = "key";
    process.env.LIVEKIT_API_SECRET = "secret";
    getParticipant.mockResolvedValue({ tracks: [{ sid: "TR_AUDIO" }] });
    mutePublishedTrack.mockResolvedValue({});
    removeParticipant.mockResolvedValue(undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "wss://otra.example.com", "ws://voice.example.com"])("no modera otra instancia %#", async url => {
    vi.stubEnv("MESA_BETA_LIVEKIT_URL", url);
    await expect(LiveKitModerationService.removeParticipant("mesa", "persona")).resolves.toBe(false);
    await expect(LiveKitModerationService.muteParticipant("mesa", "persona")).resolves.toBe(false);
    await expect(LiveKitModerationService.unmuteParticipant("mesa", "persona")).resolves.toBe(false);
    expect(RoomServiceClient).not.toHaveBeenCalled();
  });

  it("expulsa al participante de LiveKit al salir definitivamente de la room", async () => {
    await expect(LiveKitModerationService.removeParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(removeParticipant).toHaveBeenCalledWith("room-1", "user-1");
  });

  it("silencia todas las pistas publicadas por el jugador", async () => {
    await expect(LiveKitModerationService.muteParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(RoomServiceClient).toHaveBeenCalledWith("https://voice.example.com", "key", "secret");
    expect(getParticipant).toHaveBeenCalledWith("room-1", "user-1");
    expect(mutePublishedTrack).toHaveBeenCalledWith("room-1", "user-1", "TR_AUDIO", true);
    expect(updateParticipant).toHaveBeenCalledWith("room-1", "user-1", {
      permission: { canPublish: false },
    });
  });

  it("reactiva publicación y desmutea las pistas del jugador", async () => {
    await expect(LiveKitModerationService.unmuteParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(mutePublishedTrack).toHaveBeenCalledWith("room-1", "user-1", "TR_AUDIO", false);
    expect(updateParticipant).toHaveBeenCalledWith("room-1", "user-1", {
      permission: { canPublish: true },
    });
  });

  it("falla cerrado cuando LiveKit no está configurado o no responde", async () => {
    delete process.env.LIVEKIT_API_SECRET;
    await expect(LiveKitModerationService.muteParticipant("room-1", "user-1")).resolves.toBe(false);

    process.env.LIVEKIT_API_SECRET = "secret";
    getParticipant.mockRejectedValue(new Error("LiveKit unavailable"));
    await expect(LiveKitModerationService.muteParticipant("room-1", "user-1")).resolves.toBe(false);
  });
});
