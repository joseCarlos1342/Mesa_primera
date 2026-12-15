import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { ColyseusTestServer, boot } from "@colyseus/testing";
import { CrashRecoveryService, type CrashRecoveryDependencies } from "../CrashRecoveryService";
import { stableJson } from "../RecoveryPolicy";
import { MesaRoom, type RecoverySnapshotV1 } from "../../rooms/MesaRoom";
import { getAvailableTestPort } from "../../rooms/__tests__/mesa-room-test-helpers";

vi.mock("../../services/redis", () => ({
  createRedisSubscriber: vi.fn(() => ({
    subscribe: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    on: vi.fn(),
  })),
}));

vi.mock("../../services/LiveKitModerationService", () => ({
  LiveKitModerationService: {
    muteParticipant: vi.fn().mockResolvedValue(true),
    unmuteParticipant: vi.fn().mockResolvedValue(true),
    removeParticipant: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock("../../services/AlertService", () => ({
  AlertService: {
    emitAsync: vi.fn().mockResolvedValue(undefined),
    refundFailed: vi.fn().mockResolvedValue(undefined),
    identity: vi.fn(),
  },
}));

vi.mock("../../services/SupabaseService", () => ({
  SupabaseService: {
    validateRecoveryIdentity: vi.fn((accessToken, userId) =>
      Promise.resolve(accessToken === `recovery-token-${userId}`),
    ),
    canJoinBeta: vi.fn().mockResolvedValue(true),
    isBetaCampaignActive: vi.fn().mockResolvedValue(true),
    checkTableAccess: vi.fn().mockResolvedValue({ blocked: false }),
    resolveRecoveryIncident: vi.fn(),
    renewTableSeats: vi.fn().mockResolvedValue(true),
    releaseTableSeats: vi.fn().mockResolvedValue({ success: true }),
  },
}));

const now = new Date("2026-07-12T12:00:00.000Z");
const deadline = new Date("2026-07-12T12:02:00.000Z");

describe("CrashRecoveryService chaos recovery", () => {
  let colyseus: ColyseusTestServer;

  beforeAll(async () => {
    colyseus = await boot({
      initializeGameServer: (gameServer) => {
        gameServer.define("mesa_primera", MesaRoom);
      },
    }, await getAvailableTestPort());
  });

  afterAll(async () => {
    await colyseus?.cleanup();
  });

  it("envía el checkpoint a revisión manual si falta evidencia financiera y no crea una sala", async () => {
    const checkpoint = await createCheckpointFromLiveRoom(colyseus, "chaos-roster");
    const createReplacementRoom = vi.fn();
    const claimRecoveryIncident = vi.fn();
    const markRecoveryIncidentManualReview = vi.fn().mockResolvedValue({ success: true, status: "manual_review" });
    const emitRecoveryManualReviewAlert = vi.fn().mockResolvedValue(undefined);
    const schedule = vi.fn();
    const dependencies = createInMemoryDependencies(checkpoint, {
      createReplacementRoom,
      claimRecoveryIncident,
      markRecoveryIncidentManualReview,
      emitRecoveryManualReviewAlert,
      schedule,
    });

    const recoveredRooms = await new CrashRecoveryService(dependencies).recoverPendingCheckpoints();
    expect(recoveredRooms).toEqual({});
    expect(markRecoveryIncidentManualReview).toHaveBeenCalledWith({
      gameId: checkpoint.gameId,
      reason: "No existe evidencia financiera durable vinculada al checkpoint y fence",
    });
    expect(emitRecoveryManualReviewAlert).toHaveBeenCalledWith({
      gameId: checkpoint.gameId,
      roomId: checkpoint.roomId,
      reason: "No existe evidencia financiera durable vinculada al checkpoint y fence",
    });
    expect(claimRecoveryIncident).not.toHaveBeenCalled();
    expect(createReplacementRoom).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });

  it("ante un segundo crash sin evidencia no programa expiración ni refunds automáticos", async () => {
    const checkpoint = await createCheckpointFromLiveRoom(colyseus, "chaos-deadline");
    const schedule = vi.fn();
    const createReplacementRoom = vi.fn();
    const deriveRecoveryRefunds = vi.fn();
    const expireRecoveryIncidentAndRefund = vi.fn();
    const markRecoveryIncidentManualReview = vi.fn().mockResolvedValue({ success: true, status: "manual_review" });
    const dependencies = createInMemoryDependencies(checkpoint, {
      schedule,
      createReplacementRoom,
      deriveRecoveryRefunds,
      expireRecoveryIncidentAndRefund,
      markRecoveryIncidentManualReview,
    });

    expect(await new CrashRecoveryService(dependencies).recoverPendingCheckpoints()).toEqual({});
    expect(await new CrashRecoveryService(dependencies).recoverPendingCheckpoints()).toEqual({});

    expect(markRecoveryIncidentManualReview).toHaveBeenCalledTimes(2);
    expect(schedule).not.toHaveBeenCalled();
    expect(createReplacementRoom).not.toHaveBeenCalled();
    expect(deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
  });

  it('caracteriza ghost local por userId sin restaurar snapshot ni habilitar recovery', async () => {
    const room = await colyseus.createRoom('mesa_primera', { tableId: 'ghost-local-sin-recovery' });
    const first = await colyseus.connectTo(room, { userId: 'ghost-user', deviceId: 'device-a', nickname: 'Original', chips: 10_000_000 });
    await colyseus.connectTo(room, { userId: 'other-user', deviceId: 'device-b', nickname: 'Otro', chips: 10_000_000 });
    const server = colyseus.getRoomById(room.roomId) as MesaRoom;
    const old = server.state.players.get(first.sessionId);
    if (!old) throw new Error('jugador no creado');
    server.state.phase = 'GUERRA';
    server.state.dealerId = first.sessionId;
    server.state.turnPlayerId = first.sessionId;
    server.state.activeManoId = first.sessionId;
    old.chips = 8_000_000;
    old.cards = '01-O,03-C,05-E,07-B';
    old.cardCount = 4;
    old.hasActed = true;
    // Estado desconectado simulado; no representa un crash ni una reserva nativa.
    old.connected = false;
    const rejoined = await colyseus.connectTo(room, { userId: 'ghost-user', deviceId: 'device-a', nickname: 'Rejoin', chips: 10_000_000 });
    await vi.waitFor(() => expect(server.state.players.has(rejoined.sessionId)).toBe(true));
    expect(server.state.players.has(first.sessionId)).toBe(false);
    expect(server.state.players.size).toBe(2);
    expect(server.state.players.get(rejoined.sessionId)).toMatchObject({ connected: true, chips: 8_000_000, cards: '01-O,03-C,05-E,07-B', cardCount: 4, hasActed: true });
    expect(server.seatOrder).toContain(rejoined.sessionId);
    expect(server.seatOrder).not.toContain(first.sessionId);
    expect(server.state.dealerId).toBe(rejoined.sessionId);
    expect(server.state.turnPlayerId).toBe(rejoined.sessionId);
    expect(server.recoveryLocked).toBe(false);
  });
});

async function createCheckpointFromLiveRoom(
  colyseus: ColyseusTestServer,
  tableId: string,
) {
  const room = await colyseus.createRoom<any>("mesa_primera", { tableId });
  const rosterUserIds = ["recovery-a", "recovery-b", "recovery-c"];

  for (const userId of rosterUserIds) {
    await colyseus.connectTo(room, {
      userId,
      nickname: userId,
      avatarUrl: "default",
      chips: 10_000_000,
    });
  }

  const source = colyseus.getRoomById(room.roomId) as MesaRoom;
  source.state.phase = "APUESTA_4_CARTAS";
  source.state.pot = 1_500_000;
  source.recoveryRosterUserIds = rosterUserIds;
  source.currentGameId = `game-${tableId}`;

  const privateState = (source as unknown as { createRecoverySnapshot: () => RecoverySnapshotV1 })
    .createRecoverySnapshot();

  return {
    gameId: source.currentGameId,
    roomId: room.roomId,
    checkpointVersion: 1,
    stateHash: createHash("sha256").update(stableJson(privateState)).digest("hex"),
    privateState,
    rosterUserIds,
    recoveryDeadlineAt: deadline,
  };
}

function createInMemoryDependencies(
  checkpoint: Awaited<ReturnType<typeof createCheckpointFromLiveRoom>>,
  overrides: Partial<CrashRecoveryDependencies> = {},
): CrashRecoveryDependencies & { getPersistedMapping: () => { gameId: string; recoveredRoomId: string; ownerId: string; fence: number } } {
  let persistedMapping: { gameId: string; recoveredRoomId: string; ownerId: string; fence: number } | undefined;
  return {
    loadPendingRecoveryCheckpoints: async () => [checkpoint],
    hasUnresolvedFinancialOperation: async () => ({ success: false, error: "No existe evidencia financiera suficiente para recuperar el checkpoint" }),
    createRecoveryIncident: async () => ({ success: true, recoveryDeadlineAt: deadline }),
    claimRecoveryIncident: async () => ({ claimed: true, fence: 1 }),
    saveRecoveredRoomMapping: async (input) => {
      persistedMapping = { ...input };
      return { success: true };
    },
    renewRecoveredRoomMappingLease: async (input) => ({
      renewed: persistedMapping?.gameId === input.gameId
        && persistedMapping.recoveredRoomId === input.recoveredRoomId
        && persistedMapping.ownerId === input.ownerId
        && persistedMapping.fence === input.fence,
    }),
    createReplacementRoom: async () => ({ roomId: "unused" }),
    disposeReplacementRoom: async () => undefined,
    deriveRecoveryRefunds: async () => ({
      success: true,
      refunds: checkpoint.rosterUserIds.map((userId) => ({ userId, amountCents: 500_000 })),
    }),
    expireRecoveryIncidentAndRefund: async () => ({ success: true }),
    markRecoveryIncidentManualReview: async () => ({ success: true }),
    emitRecoveryManualReviewAlert: async () => undefined,
    emitRecoveryInfrastructureAlert: async () => undefined,
    schedule: () => undefined,
    now: () => now,
    ...overrides,
    getPersistedMapping: () => {
      if (!persistedMapping) throw new Error("El mapping de recovery no fue persistido");
      return persistedMapping;
    },
  };
}
