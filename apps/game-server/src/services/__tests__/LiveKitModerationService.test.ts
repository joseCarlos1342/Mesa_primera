import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TrackSource } from "livekit-server-sdk";

const { getParticipant, mutePublishedTrack, updateParticipant, removeParticipant, RoomServiceClient } = vi.hoisted(() => ({
  getParticipant: vi.fn(),
  mutePublishedTrack: vi.fn(),
  updateParticipant: vi.fn(),
  removeParticipant: vi.fn(),
  RoomServiceClient: vi.fn(),
}));

vi.mock("livekit-server-sdk", async (importOriginal) => ({
  TrackSource: (await importOriginal<typeof import("livekit-server-sdk")>()).TrackSource,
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

import { AlertService } from "../AlertService";
import { redis } from "../redis";
vi.mock("../AlertService", () => ({ AlertService: { emitAsync: vi.fn().mockResolvedValue(undefined) } }));
import { clearPreviousVoices, retireVoiceSeat, retryVoiceRemovals, scheduleVoiceRemoval, startVoiceRemovals } from "../voice-removals";
vi.mock("../redis", () => ({
  redis: {
    zadd: vi.fn(), eval: vi.fn(), zrem: vi.fn().mockResolvedValue(1),
    get: vi.fn().mockResolvedValue(null), setex: vi.fn().mockResolvedValue("OK"),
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

  it("recupera solo el asiento expulsado y conserva los pendientes al fallar LiveKit", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000001";
    const entry = JSON.stringify(["mesa", seat]);
    vi.mocked(redis.eval).mockResolvedValue([entry]);
    removeParticipant.mockRejectedValueOnce(new Error("offline"));
    await retryVoiceRemovals();
    expect(removeParticipant).toHaveBeenCalledWith("mesa", seat, { revokeTokenTs: expect.any(BigInt) });
    expect(redis.zrem).not.toHaveBeenCalled();
    await retryVoiceRemovals();
    expect(redis.zrem).toHaveBeenCalledWith(expect.stringContaining("voice-removals"), entry);
  });

  it("identifica solo la sala y el asiento si Redis no puede registrar el reintento", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000003";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(redis.zadd).mockRejectedValueOnce(new Error("offline"));
    try {
      await scheduleVoiceRemoval("mesa", "cuenta");
      await scheduleVoiceRemoval("mesa", seat);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("retirada"), { room: "mesa", seat });
    } finally {
      log.mockRestore();
    }
  });

  it("revoca también los tokens de asiento recién emitidos o aún sin usar", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000002";
    const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_900);
    try {
      await expect(LiveKitModerationService.removeParticipant("mesa", seat)).resolves.toBe(true);
      expect(removeParticipant).toHaveBeenCalledWith("mesa", seat, { revokeTokenTs: 1_800_000_030n });
    } finally {
      now.mockRestore();
    }
  });

  it("conserva la tarea antes de esperar al proveedor y acepta el acuse de otro motor", async () => {
    const room = { roomId: "mesa" };
    const seat = "seat-00000000-0000-4000-8000-000000000007";
    const entry = JSON.stringify([room.roomId, seat]);
    const scheduled = Promise.withResolvers<number>();
    const first = Promise.withResolvers<void>();
    vi.mocked(redis.zadd).mockReturnValueOnce(scheduled.promise);
    removeParticipant.mockReturnValueOnce(first.promise);
    const removal = retireVoiceSeat(room, "jugador", seat);
    const reservedFirst = vi.mocked(redis.zadd).mock.calls.length === 1 && removeParticipant.mock.calls.length === 0;
    scheduled.resolve(1);
    await vi.waitFor(() => expect(removeParticipant).toHaveBeenCalledTimes(1));
    expect(redis.zrem).not.toHaveBeenCalled();
    vi.mocked(redis.eval).mockResolvedValue([entry]);
    await retryVoiceRemovals();
    vi.mocked(redis.get).mockResolvedValueOnce("1");
    first.reject(new Error("respuesta perdida"));
    await expect(removal).resolves.toBe(true);
    expect(reservedFirst).toBe(true);
    expect(redis.zadd).toHaveBeenCalledTimes(1);
    expect(redis.zrem).toHaveBeenCalledWith(expect.stringContaining("voice-removals"), entry);
  });

  it("intenta la baja inmediata aunque Redis falle y recupera la tarea si falla también LiveKit", async () => {
    const room = { roomId: "mesa" };
    const seat = "seat-00000000-0000-4000-8000-000000000009";
    vi.mocked(redis.zadd).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(1);
    removeParticipant.mockRejectedValueOnce(new Error("offline"));
    await expect(retireVoiceSeat(room, "jugador", seat)).resolves.toBe(false);
    expect(removeParticipant).toHaveBeenCalledTimes(1);
    expect(redis.zadd).toHaveBeenCalledTimes(2);
    expect(redis.zrem).not.toHaveBeenCalled();
  });

  it("limpia la tarea al confirmar la primera retirada y mantiene fuera a las cuentas", async () => {
    const room = { roomId: "mesa" };
    const seat = "seat-00000000-0000-4000-8000-000000000008";
    await expect(retireVoiceSeat(room, "jugador", seat)).resolves.toBe(true);
    await expect(retireVoiceSeat(room, "jugador", "jugador")).resolves.toBe(true);
    expect(redis.zadd).toHaveBeenCalledTimes(1);
    expect(redis.zrem).toHaveBeenCalledTimes(1);
    expect(redis.zrem).toHaveBeenCalledWith(expect.stringContaining("voice-removals"), JSON.stringify([room.roomId, seat]));
  });

  it.each(["zadd", "setex", "zrem"] as const)("no bloquea la baja si %s deja de responder", async command => {
    vi.useFakeTimers();
    const seat = "seat-00000000-0000-4000-8000-000000000010";
    const done = vi.fn();
    try {
      vi.mocked(redis[command]).mockReturnValueOnce(new Promise<never>(() => {}));
      void retireVoiceSeat({ roomId: "mesa" }, "jugador", seat).then(done);
      await vi.advanceTimersByTimeAsync(1_100);
      expect(removeParticipant).toHaveBeenCalledTimes(1);
      expect(done).toHaveBeenCalledWith(true);
      expect(AlertService.emitAsync).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("eleva una alerta por asiento cuando falla la retirada y Redis no confirma la tarea", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000011";
    const unavailable = new Error("offline");
    vi.mocked(redis.zadd).mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
    removeParticipant.mockRejectedValueOnce(unavailable);
    await expect(retireVoiceSeat({ roomId: "mesa" }, "cuenta-privada", seat)).resolves.toBe(false);
    expect(AlertService.emitAsync).toHaveBeenCalledWith(expect.objectContaining({
      room_id: "mesa", severity: "critical", message: expect.stringContaining(seat),
      dedupe_key: expect.stringContaining(seat),
    }));
    expect(JSON.stringify(vi.mocked(AlertService.emitAsync).mock.calls)).not.toContain("cuenta-privada");
  });

  it("sin proveedor ni asiento efímero no confirma ni deja una baja contra una cuenta", async () => {
    const room = {roomId:"mesa"};
    vi.stubEnv("LIVEKIT_URL", undefined);
    try {
      await expect(clearPreviousVoices(room, "u1", "actual")).resolves.toBe(true);
      await expect(retireVoiceSeat(room, "u1", "u1")).resolves.toBe(false);
      expect(redis.zadd).not.toHaveBeenCalled();
      expect(removeParticipant).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("si el acuse no se puede leer vuelve a intentar solo el asiento antiguo", async () => {
    const room = {roomId:"mesa"};
    const seat = "seat-00000000-0000-4000-8000-000000000014";
    removeParticipant.mockRejectedValueOnce(Error("sin conexión"));
    vi.mocked(redis.get).mockRejectedValueOnce(Error("lectura")).mockRejectedValueOnce(Error("lectura"));
    await expect(retireVoiceSeat(room,"u1",seat)).resolves.toBe(false);
    await expect(clearPreviousVoices(room,"u1","actual")).resolves.toBe(true);
    expect(removeParticipant).toHaveBeenCalledTimes(2);
    expect(removeParticipant).toHaveBeenLastCalledWith("mesa",seat,{revokeTokenTs:expect.any(BigInt)});
    expect(redis.zrem).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("voice-removals"),JSON.stringify(["mesa",seat]));
  });

  it("ignora retiradas mal formadas y procesa solo el asiento válido del lote", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000013";
    const entry = JSON.stringify(["mesa", seat]);
    vi.mocked(redis.eval).mockResolvedValueOnce(['[1,"cuenta"]','["mesa",42]','["mesa","cuenta"]',entry]);
    await retryVoiceRemovals();
    expect(removeParticipant).toHaveBeenCalledExactlyOnceWith("mesa", seat, {revokeTokenTs: expect.any(BigInt)});
    expect(redis.zrem).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("voice-removals"), entry);
  });

  it("un proveedor lento no solapa dos lotes ni impide el sondeo siguiente", async () => {
    vi.useFakeTimers();
    const entry = JSON.stringify(["mesa", "seat-00000000-0000-4000-8000-000000000013"]);
    const pending = Promise.withResolvers<void>();
    removeParticipant.mockReturnValueOnce(pending.promise);
    vi.mocked(redis.eval).mockResolvedValueOnce([entry]).mockResolvedValueOnce([]);
    const stop = startVoiceRemovals();
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(redis.eval).toHaveBeenCalledTimes(1);
      expect(removeParticipant).toHaveBeenCalledTimes(1);
      expect(redis.zrem).not.toHaveBeenCalled();
      pending.resolve();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(redis.eval).toHaveBeenCalledTimes(2);
      expect(redis.zrem).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("voice-removals"), entry);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it.each(["reserva","limpieza"])("aísla un fallo tardío de %s sin repetir la revocación", async stage => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const reservation = Promise.withResolvers<string[]>();
    vi.mocked(redis.eval).mockReturnValueOnce(reservation.promise);
    try {
      const result = retryVoiceRemovals().catch((error:unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await result).toEqual(Error("Redis no respondió a tiempo"));
      if (stage === "reserva") {
        reservation.reject(Error("expirado"));
        await vi.advanceTimersByTimeAsync(0);
        expect(removeParticipant).not.toHaveBeenCalled();
        expect(redis.zrem).not.toHaveBeenCalled();
      } else {
        vi.mocked(redis.zrem).mockRejectedValueOnce(Error("limpieza"));
        reservation.resolve([JSON.stringify(["mesa","seat-00000000-0000-4000-8000-000000000013"])]);
        await vi.advanceTimersByTimeAsync(0);
        expect(removeParticipant).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("respuesta tardía"));
      }
    } finally {
      log.mockRestore();
      vi.useRealTimers();
    }
  });

  it("un rechazo sin Error del proveedor y de la alerta no se convierte en un acuse", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const seat = "seat-00000000-0000-4000-8000-000000000013";
      vi.mocked(redis.zadd).mockRejectedValueOnce(Error()).mockRejectedValueOnce(Error());
      vi.mocked(AlertService.emitAsync).mockRejectedValueOnce(Error("aviso"));
      removeParticipant.mockRejectedValueOnce("detalle privado");
      getParticipant.mockRejectedValueOnce("detalle privado");
      await expect(retireVoiceSeat({roomId:"mesa"},"jugador",seat)).resolves.toBe(false);
      await expect(LiveKitModerationService.muteParticipant("mesa", seat)).resolves.toBe(false);
      expect(redis.setex).not.toHaveBeenCalled();
      expect(updateParticipant).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining("registrar la alerta"), {room:"mesa",seat});
      expect(log).toHaveBeenCalledWith(expect.stringContaining("expulsando"), "unknown");
      expect(log).toHaveBeenCalledWith(expect.stringContaining("moderar"), "unknown");
      expect(JSON.stringify(log.mock.calls)).not.toContain("detalle privado");
    } finally {
      log.mockRestore();
    }
  });

  it.each(["eval", "setex"] as const)("termina la retirada una vez aunque %s responda fuera de plazo", async command => {
    vi.useFakeTimers();
    const seat = "seat-00000000-0000-4000-8000-000000000012";
    const entry = JSON.stringify(["mesa", seat]);
    const reservation = Promise.withResolvers<string[]>();
    const receipt = Promise.withResolvers<"OK">();
    vi.mocked(redis.eval).mockReturnValueOnce(reservation.promise);
    if (command === "setex") {
      vi.mocked(redis.setex).mockReturnValueOnce(receipt.promise);
      reservation.resolve([entry]);
    }
    try {
      const expired = vi.fn();
      const polling = retryVoiceRemovals().catch(expired);
      await vi.advanceTimersByTimeAsync(1_100);
      expect(expired).toHaveBeenCalledTimes(1);
      expect(redis.zrem).not.toHaveBeenCalled();
      if (command === "eval") reservation.resolve([entry]);
      else receipt.resolve("OK");
      await vi.advanceTimersByTimeAsync(0);
      await polling;
      expect(removeParticipant).toHaveBeenCalledExactlyOnceWith("mesa", seat, { revokeTokenTs: expect.any(BigInt) });
      expect(redis.zrem).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("voice-removals"), entry);
    } finally {
      vi.useRealTimers();
    }
  });

  it("permite al consumidor volver a consultar la cola tras una lectura sin respuesta", async () => {
    vi.useFakeTimers();
    vi.mocked(redis.eval).mockReturnValueOnce(new Promise<never>(() => {})).mockResolvedValue([]);
    const stop = startVoiceRemovals();
    try {
      await vi.advanceTimersByTimeAsync(31_000);
      expect(redis.eval).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("procesa y detiene la cola también con la conexión Redis predeterminada", async () => {
    vi.stubEnv("REDIS_URL", undefined);
    vi.mocked(redis.eval).mockResolvedValue([]);
    vi.useFakeTimers();
    const stop = startVoiceRemovals();
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(redis.eval).toHaveBeenCalledTimes(1);
      stop();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(redis.eval).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("la sala reconoce la retirada que confirmó otro motor sin volver a reclamar el asiento", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000005";
    const room = { roomId: "mesa" };
    const entry = JSON.stringify([room.roomId, seat]);
    removeParticipant.mockRejectedValueOnce(new Error("offline"));
    await expect(retireVoiceSeat(room, "jugador", seat)).resolves.toBe(false);
    vi.mocked(redis.eval).mockResolvedValue([entry]);
    await retryVoiceRemovals();
    expect(redis.setex).toHaveBeenCalledWith(expect.stringContaining(seat), expect.any(Number), "1");
    const [receipt] = vi.mocked(redis.setex).mock.calls[0];
    expect(receipt).not.toContain("jugador");
    vi.mocked(redis.get).mockResolvedValueOnce("1");
    removeParticipant.mockClear();
    await expect(clearPreviousVoices(room, "jugador", "nuevo")).resolves.toBe(true);
    await expect(clearPreviousVoices(room, "jugador", "nuevo")).resolves.toBe(true);
    expect(redis.get).toHaveBeenCalledWith(receipt);
    expect(removeParticipant).not.toHaveBeenCalled();
    expect(redis.zadd).toHaveBeenCalledTimes(1);
  });

  it("recupera el borrado de la cola sin repetir una revocación confirmada", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000006";
    const entry = JSON.stringify(["mesa", seat]);
    vi.mocked(redis.eval).mockResolvedValue([entry]);
    vi.mocked(redis.zrem).mockRejectedValueOnce(new Error("offline"));
    await expect(retryVoiceRemovals()).rejects.toThrow("offline");
    expect(redis.setex).toHaveBeenCalledWith(expect.stringContaining(seat), 86_400, "1");
    vi.mocked(redis.get).mockResolvedValueOnce("1");
    await retryVoiceRemovals();
    expect(redis.zrem).toHaveBeenCalledTimes(2);
    expect(removeParticipant).toHaveBeenCalledTimes(1);
  });

  it("mantiene el asiento pendiente si el proveedor responde 404 al corte de revocación", async () => {
    const seat = "seat-00000000-0000-4000-8000-000000000004";
    const entry = JSON.stringify(["mesa", seat]);
    vi.mocked(redis.eval).mockResolvedValue([entry]);
    removeParticipant.mockRejectedValueOnce(Object.assign(new Error("missing"), { status: 404, code: "not_found" }));
    await retryVoiceRemovals();
    expect(removeParticipant).toHaveBeenCalledWith("mesa", seat, { revokeTokenTs: expect.any(BigInt) });
    expect(redis.zrem).not.toHaveBeenCalled();
    await retryVoiceRemovals();
    expect(redis.zrem).toHaveBeenCalledWith(expect.stringContaining("voice-removals"), entry);
  });

  it("la ausencia de una conexión anterior sin asiento confirma su retirada inmediata", async () => {
    removeParticipant.mockRejectedValueOnce(Object.assign(new Error("missing"), { status: 404, code: "not_found" }));
    await expect(LiveKitModerationService.removeParticipant("mesa", "asiento")).resolves.toBe(true);
  });

  it("expulsa al participante de LiveKit al salir definitivamente de la room", async () => {
    await expect(LiveKitModerationService.removeParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(removeParticipant).toHaveBeenCalledWith("room-1", "user-1");
  });

  it.each([true, false])("respeta la última orden de voz por asiento sin bloquear a otros (primero silenciar: %s)", async muteFirst => {
    const firstUpdate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const changes: boolean[] = [];
    updateParticipant.mockImplementation(async (_room, id, { permission }) => {
      if (id !== "asiento") return;
      if (permission.canPublish !== muteFirst) {
        started.resolve();
        await firstUpdate.promise;
      }
      changes.push(permission.canPublish);
    });
    const setMute = (mute: boolean) => mute
      ? LiveKitModerationService.muteParticipant("mesa", "asiento")
      : LiveKitModerationService.unmuteParticipant("mesa", "asiento");
    try {
      const first = setMute(muteFirst);
      await started.promise;
      const last = setMute(!muteFirst);
      await expect(LiveKitModerationService.muteParticipant("mesa", "otro")).resolves.toBe(true);
      firstUpdate.resolve();
      await expect(Promise.all([first, last])).resolves.toEqual([true, true]);
      expect(changes).toEqual([!muteFirst, muteFirst]);
    } finally {
      firstUpdate.resolve();
      updateParticipant.mockReset();
    }
  });

  it("una orden fallida libera la siguiente al terminar todas sus pistas", async () => {
    const track = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    getParticipant.mockResolvedValueOnce({ tracks: [{ sid: "A" }, { sid: "B" }] });
    mutePublishedTrack.mockRejectedValueOnce(new Error("pista retirada")).mockImplementationOnce(() => {
      started.resolve();
      return track.promise;
    });
    const first = LiveKitModerationService.unmuteParticipant("mesa", "asiento");
    await started.promise;
    const last = LiveKitModerationService.muteParticipant("mesa", "asiento");
    await LiveKitModerationService.muteParticipant("mesa", "otro");
    const calls = getParticipant.mock.calls.filter(([, id]) => id === "asiento").length;
    track.resolve();
    await expect(Promise.all([first, last])).resolves.toEqual([false, true]);
    expect(calls).toBe(1);
    expect(updateParticipant).toHaveBeenLastCalledWith("mesa", "asiento", {
      permission: expect.objectContaining({ canPublish: false, canSubscribe: true, canPublishData: false }),
    });
  });

  it("silencia todas las pistas sin quitar la escucha al jugador", async () => {
    await expect(LiveKitModerationService.muteParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(RoomServiceClient).toHaveBeenCalledWith("https://voice.example.com", "key", "secret");
    expect(getParticipant).toHaveBeenCalledWith("room-1", "user-1");
    expect(mutePublishedTrack).toHaveBeenCalledWith("room-1", "user-1", "TR_AUDIO", true);
    expect(updateParticipant).toHaveBeenCalledWith("room-1", "user-1", {
      permission: {
        canPublish: false, canSubscribe: true, canPublishSources: [],
        canPublishData: false, canUpdateMetadata: false,
      },
    });
  });

  it("reactiva solo el micrófono y mantiene la escucha sin conceder otros permisos", async () => {
    await expect(LiveKitModerationService.unmuteParticipant("room-1", "user-1")).resolves.toBe(true);

    expect(mutePublishedTrack).toHaveBeenCalledWith("room-1", "user-1", "TR_AUDIO", false);
    expect(updateParticipant).toHaveBeenCalledWith("room-1", "user-1", {
      permission: {
        canPublish: true, canSubscribe: true, canPublishSources: [TrackSource.MICROPHONE],
        canPublishData: false, canUpdateMetadata: false,
      },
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
