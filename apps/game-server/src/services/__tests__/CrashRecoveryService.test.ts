import { createDeck } from "../../rooms/core/DeckManager";
import { isPlayableRecoverySnapshot } from "../../rooms/core/RecoverySnapshot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
// Los tests inyectan dependencias; impedir la inicialización de clientes reales.
import * as coordination from '../RecoveryCoordination';
import { IncompleteRecoveryBatch } from '../RecoveryCoordination';
const replacements = vi.hoisted(() => ({
  rooms: {createRoom:vi.fn(), remoteRoomCall:vi.fn()},
  db: {
    checkGameRecovery:vi.fn(), expireVerifiedGame:vi.fn(),
    claimRecoveryIncident:vi.fn(), saveRecoveredRoomMapping:vi.fn(), renewRecoveredRoomMappingLease:vi.fn(),
    deriveRecoveryRefunds:vi.fn(), expireRecoveryIncidentAndRefund:vi.fn(),
  },
  alerts: {recoveryManualReview:vi.fn(), emitAsync:vi.fn()},
}));
vi.mock('colyseus', () => ({ matchMaker: replacements.rooms }));
vi.mock('../SupabaseService', () => ({ SupabaseService: replacements.db }));
vi.mock('../AlertService', () => ({ AlertService: replacements.alerts }));
import {
  CrashRecoveryService,
  type CrashRecoveryDependencies,
} from "../CrashRecoveryService";
import { stableJson } from "../RecoveryPolicy";
import {
  createRecoveryMetrics,
  createRecoveryObserver,
  getRecoveryHealth,
  resetRecoveryHealth,
} from "../RecoveryObservability";

const privateState = { gameState: { phase: "APUESTA_4_CARTAS" } };
const validCheckpoint = {
  gameId: "game-1",
  roomId: "original-room-1",
  checkpointVersion: 3,
  stateHash: createHash("sha256").update(stableJson(privateState)).digest("hex"),
  privateState,
  rosterUserIds: ["player-1", "player-2"],
  recoveryDeadlineAt: new Date("2026-07-12T12:02:00.000Z"),
};

function createDependencies(
  overrides: Partial<CrashRecoveryDependencies> = {},
): CrashRecoveryDependencies {
  return {
    loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([validCheckpoint]),
    hasUnresolvedFinancialOperation: vi.fn().mockResolvedValue({ success: true, unresolved: false }),
    createRecoveryIncident: vi.fn().mockResolvedValue({ success: true }),
    claimRecoveryIncident: vi.fn().mockResolvedValue({ claimed: true, fence: 1 }),
    saveRecoveredRoomMapping: vi.fn().mockResolvedValue({ success: true }),
    renewRecoveredRoomMappingLease: vi.fn().mockResolvedValue({ renewed: true }),
    createReplacementRoom: vi.fn().mockResolvedValue({ roomId: "recovered-room-1" }),
    disposeReplacementRoom: vi.fn().mockResolvedValue(undefined),
    deriveRecoveryRefunds: vi.fn().mockResolvedValue({
      success: true,
      refunds: [{ userId: "player-1", amountCents: 500_000 }],
    }),
    expireRecoveryIncidentAndRefund: vi.fn().mockResolvedValue({ success: true, status: "cancelled_crash" }),
    markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: true, status: "manual_review", updated: true }),
    emitRecoveryManualReviewAlert: vi.fn().mockResolvedValue(undefined),
    emitRecoveryInfrastructureAlert: vi.fn().mockResolvedValue(undefined),
    schedule: vi.fn(),
    now: () => new Date("2026-07-12T12:00:00.000Z"),
    ...overrides,
  };
}

describe("CrashRecoveryService", () => {
  it('la identidad del sucesor pertenece al proceso, no al llamador', async () => {
    const claim = vi.fn().mockResolvedValue(null);
    const request = {gameId: 'g', sourceFence: 2, checkpointVersion: 9, roomId: 'sala', ownerId: 'inyectado'};
    const first = new CrashRecoveryService(createDependencies({claimRecoverySuccessor: claim}));
    const second = new CrashRecoveryService(createDependencies({claimRecoverySuccessor: claim}));
    await first.prepareRecoverySuccessor(request);
    await first.prepareRecoverySuccessor(request);
    await second.prepareRecoverySuccessor(request);
    const owners = claim.mock.calls.map(([input]) => input.ownerId);
    expect(owners[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(owners[1]).toBe(owners[0]);
    expect(owners[2]).not.toBe(owners[0]);
    first.stop();
    await expect(first.prepareRecoverySuccessor(request)).rejects.toThrow();
    expect(claim).toHaveBeenCalledTimes(3);
    second.stop();
  });
  it.each(['resumed', 'desconocido', 'manual_review'])('deadline del controlador con estado %s: solo descarta tras revisión confirmada', async status => {
    const deps = createDependencies({
      markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({success: status !== 'desconocido', status}),
    });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as {
      replacementRoomIds: Map<string, string>;
      expireRecovery(checkpoint: typeof validCheckpoint): Promise<void>;
    };
    internal.replacementRoomIds.set(validCheckpoint.gameId, 'reemplazo');
    await internal.expireRecovery(validCheckpoint);
    expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(status === 'manual_review' ? 1 : 0);
    expect(deps.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    service.stop();
  });
  it('al arrancar y tras vencer el permiso inspecciona sin publicar salas ni ordenar pagos', async () => {
    const scans = vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const timers: Array<() => Promise<void>> = [];
    const materialize = vi.fn().mockRejectedValueOnce(new Error('detalle privado')).mockResolvedValue(1);
    const deps = { ...createDependencies({ loadPendingRecoveryCheckpoints: async () => [],
      schedule: cb => { timers.push(cb); } }), reserveExpiredResumedReviews: scans, materializeSuccessorDiscards: materialize };
    const service = new CrashRecoveryService(deps);
    try {
      expect(await service.start()).toEqual({});
      expect(scans).toHaveBeenCalledOnce();
      expect(materialize).toHaveBeenCalledTimes(1);
      await timers.shift()!();
      expect(scans.mock.calls[1]).toEqual(scans.mock.calls[0]);
      expect(deps.createReplacementRoom).not.toHaveBeenCalled();
      expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
      service.stop();
      await timers.shift()!();
      expect(scans).toHaveBeenCalledTimes(2);
      expect(materialize).toHaveBeenCalledTimes(2);
    } finally { service.stop(); }
  });

  it('registra identidad y fence en cuarentena local ante mapping incierto sin cerrar sala', async () => {
    // El adaptador lanza ante error de transporte: resultado incierto.
    const deps = createDependencies({ saveRecoveredRoomMapping: vi.fn().mockRejectedValue(new Error('timeout')) });
    const service = new CrashRecoveryService(deps);
    // Ejercita el método interno en aislamiento; no cambia el gate público.
    const internal = service as unknown as {
      createReplacement(checkpoint: typeof validCheckpoint): Promise<string | undefined>;
      quarantinedReplacements: Map<string, Array<{ gameId: string; originalRoomId: string; roomId?: string; fence?: number; ownerId: string; kind: string }>>;
    };
    await expect(internal.createReplacement(validCheckpoint)).resolves.toBeUndefined();
    expect(internal.quarantinedReplacements.get('game-1')).toEqual([expect.objectContaining({
      gameId: 'game-1', originalRoomId: 'original-room-1', roomId: 'recovered-room-1', fence: 1,
      ownerId: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'mapping_uncertain',
    })]);
    expect(deps.disposeReplacementRoom).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(deps.schedule).not.toHaveBeenCalled();
    service.stop();
  });
  it('registra claim incierto sin atribuir sala ni fence inventados', async () => {
    const deps = createDependencies({ claimRecoveryIncident: vi.fn().mockRejectedValue(new Error('timeout')) });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as {
      createReplacement(checkpoint: typeof validCheckpoint): Promise<string | undefined>;
      quarantinedReplacements: Map<string, Array<{ gameId: string; ownerId: string; kind: string; roomId?: string; fence?: number }>>;
    };
    await expect(internal.createReplacement(validCheckpoint)).resolves.toBeUndefined();
    expect(internal.quarantinedReplacements.get('game-1')).toEqual([expect.objectContaining({
      gameId: 'game-1', ownerId: expect.stringMatching(/^[0-9a-f-]{36}$/), kind: 'claim_uncertain',
    })]);
    expect(internal.quarantinedReplacements.get('game-1')?.[0]).not.toHaveProperty('roomId');
    expect(internal.quarantinedReplacements.get('game-1')?.[0]).not.toHaveProperty('fence');
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    service.stop();
  });
  it('reintenta el cierre local si falla tras confirmar manual_review', async () => {
    const timers: Array<{ callback: () => Promise<void>; delay: number }> = [];
    const dispose = vi.fn().mockRejectedValueOnce(new Error('cierre caído')).mockResolvedValueOnce(undefined);
    const deps = createDependencies({ disposeReplacementRoom: dispose, schedule: vi.fn((callback, delay) => { timers.push({ callback, delay }); }) });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as {
      replacementRoomIds: Map<string, string>;
      deferredReviewCleanup: { add(gameId: string, roomId: string): void };
      markManualReview(checkpoint: typeof validCheckpoint, reason: string): Promise<unknown>;
    };
    internal.replacementRoomIds.set('game-1', 'replacement-1');
    internal.deferredReviewCleanup.add('game-1', 'replacement-1');
    await expect(internal.markManualReview(validCheckpoint, 'lease perdido')).resolves.toMatchObject({ success: true, status: 'manual_review' });
    expect(dispose).toHaveBeenCalledWith('replacement-1');
    expect(internal.replacementRoomIds.get('game-1')).toBe('replacement-1');
    expect(timers.map(timer => timer.delay)).toEqual([1000]);
    await timers[0].callback();
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(internal.replacementRoomIds.has('game-1')).toBe(false);
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    service.stop();
  });
  it('aplica backoff al cierre y cancela el timer pendiente al detener el servicio', async () => {
    const timers: Array<{ callback: () => Promise<void>; delay: number }> = [];
    const cancel = vi.fn();
    const dispose = vi.fn().mockRejectedValue(new Error('cierre caído'));
    const deps = createDependencies({ disposeReplacementRoom: dispose, schedule: vi.fn((callback, delay) => { timers.push({ callback, delay }); return timers.length; }), cancelSchedule: cancel });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as { replacementRoomIds: Map<string, string>; deferredReviewCleanup: { add(gameId: string, roomId: string): void }; markManualReview(checkpoint: typeof validCheckpoint, reason: string): Promise<unknown> };
    internal.replacementRoomIds.set('game-1', 'replacement-1');
    internal.deferredReviewCleanup.add('game-1', 'replacement-1');
    await internal.markManualReview(validCheckpoint, 'lease perdido');
    await timers[0].callback();
    expect(timers.map(timer => timer.delay)).toEqual([1000, 2000]);
    service.stop();
    expect(cancel).toHaveBeenCalledWith(2);
    await timers[1].callback();
    expect(dispose).toHaveBeenCalledTimes(2);
  });
  it('no cierra una sala nueva al reintentar cleanup de la sala anterior', async () => {
    const timers: Array<() => Promise<void>> = [];
    const dispose = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const deps = createDependencies({ disposeReplacementRoom: dispose, schedule: vi.fn(callback => { timers.push(callback); }) });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as { replacementRoomIds: Map<string, string>; deferredReviewCleanup: { add(gameId: string, roomId: string): void }; markManualReview(checkpoint: typeof validCheckpoint, reason: string): Promise<unknown> };
    internal.replacementRoomIds.set('game-1', 'old-room');
    internal.deferredReviewCleanup.add('game-1', 'old-room');
    await internal.markManualReview(validCheckpoint, 'lease perdido');
    internal.replacementRoomIds.set('game-1', 'new-room');
    await timers[0]();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(internal.replacementRoomIds.get('game-1')).toBe('new-room');
    // La antigua no se puede confirmar como cerrada ni se debe olvidar.
    expect(timers).toHaveLength(2);
    await timers[1]();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(internal.replacementRoomIds.get('game-1')).toBe('new-room');
    expect(timers).toHaveLength(3);
    service.stop();
  });
  it('serializa confirmaciones concurrentes de revisión y cleanup', async () => {
    let resolve!: () => void;
    const dispose = vi.fn().mockImplementation(() => new Promise<void>(r => { resolve = r; }));
    const deps = createDependencies({ disposeReplacementRoom: dispose });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as { replacementRoomIds: Map<string, string>; deferredReviewCleanup: { add(gameId: string, roomId: string): void }; markManualReview(checkpoint: typeof validCheckpoint, reason: string): Promise<unknown> };
    internal.replacementRoomIds.set('game-1', 'replacement-1');
    internal.deferredReviewCleanup.add('game-1', 'replacement-1');
    const a = internal.markManualReview(validCheckpoint, 'lease perdido');
    const b = internal.markManualReview(validCheckpoint, 'lease perdido');
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    resolve();
    await Promise.all([a, b]);
    expect(dispose).toHaveBeenCalledOnce();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    service.stop();
  });
  it('stop no espera el cierre en vuelo ni programa retry si este falla después', async () => {
    let reject!: (error: Error) => void;
    const dispose = vi.fn().mockImplementation(() => new Promise<void>((_, r) => { reject = r; }));
    const schedule = vi.fn();
    const deps = createDependencies({ disposeReplacementRoom: dispose, schedule });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as { replacementRoomIds: Map<string, string>; deferredReviewCleanup: { add(gameId: string, roomId: string): void }; markManualReview(checkpoint: typeof validCheckpoint, reason: string): Promise<unknown> };
    internal.replacementRoomIds.set('game-1', 'replacement-1');
    internal.deferredReviewCleanup.add('game-1', 'replacement-1');
    const pending = internal.markManualReview(validCheckpoint, 'lease perdido');
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    expect(service.stop()).toBeUndefined();
    reject(new Error('offline tras stop'));
    await expect(pending).resolves.toMatchObject({ success: true, status: 'manual_review' });
    expect(schedule).not.toHaveBeenCalled();
  });
  it.each([
    new Date('2026-07-12T11:59:59.000Z'),
    new Date('2026-07-12T12:02:00.000Z'),
  ])('entrada pública falla cerrada con deadline %s aunque la consulta financiera sea negativa', async (recoveryDeadlineAt) => {
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([{ ...validCheckpoint, recoveryDeadlineAt }]),
    });
    const service = new CrashRecoveryService(dependencies);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(dependencies.createRecoveryIncident).toHaveBeenCalledOnce();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledWith(expect.objectContaining({ gameId: 'game-1' }));
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });
  it('sanitiza el error crudo al alertar sobre una carga fallida', async () => {
    const deps = createDependencies({ loadPendingRecoveryCheckpoints: vi.fn().mockRejectedValue(new Error('postgres password=SECRET')) });
    const service = new CrashRecoveryService(deps);
    await service.recoverPendingCheckpoints();
    expect(deps.emitRecoveryInfrastructureAlert).toHaveBeenCalledWith(expect.objectContaining({ event: 'checkpoint_load_failed' }));
    expect(JSON.stringify(vi.mocked(deps.emitRecoveryInfrastructureAlert).mock.calls)).not.toContain('SECRET');
    expect(deps.schedule).toHaveBeenCalled();
    service.stop();
  });
  it.each(['pendiente', 'rechazada'])('programa retry de carga aunque la alerta quede %s', async (alert) => {
    const callbacks: Array<() => Promise<void>> = [];
    const deps = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockRejectedValueOnce(new Error('sin base')).mockResolvedValue([]),
      emitRecoveryInfrastructureAlert: vi.fn().mockImplementation(() => alert === 'pendiente' ? new Promise(() => {}) : Promise.reject(new Error('sin alerta'))),
      schedule: vi.fn(cb => { callbacks.push(cb); }),
    });
    const service = new CrashRecoveryService(deps);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(callbacks).toHaveLength(1);
    await callbacks[0]();
    expect(deps.loadPendingRecoveryCheckpoints).toHaveBeenCalledTimes(2);
    service.stop();
  });

  it.each(['manual_review', 'resumed', 'cancelled_crash', 'closed'])('no reintenta una transición confirmada con estado terminal %s', async (status) => {
    const deps = createDependencies({ markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: true, status }) });
    await new CrashRecoveryService(deps).recoverPendingCheckpoints();
    expect(deps.schedule).not.toHaveBeenCalled();
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
  });

  it('reintenta si la respuesta indica fallo aunque mencione estado terminal', async () => {
    const deps = createDependencies({ markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: false, status: 'closed' }) });
    await new CrashRecoveryService(deps).recoverPendingCheckpoints();
    expect(deps.schedule).toHaveBeenCalledTimes(1);
  });
  it('reintenta la escritura mientras una alerta previa sigue pendiente', async () => {
    const callbacks: Array<() => Promise<void>> = [];
    const mark = vi.fn().mockResolvedValueOnce({ success: false }).mockResolvedValue({ success: true, status: 'manual_review' });
    const deps = createDependencies({
      markRecoveryIncidentManualReview: mark,
      emitRecoveryManualReviewAlert: vi.fn().mockImplementation(() => new Promise(() => {})),
      schedule: vi.fn(cb => { callbacks.push(cb); }),
    });
    const service = new CrashRecoveryService(deps);
    void service.recoverPendingCheckpoints();
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    void callbacks[0]();
    await vi.waitFor(() => expect(mark).toHaveBeenCalledTimes(2));
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it.each(['throw', 'failed'])('reintenta creación de incidente %s y procesa otros checkpoints', async (failure) => {
    const callbacks: Array<() => Promise<void>> = [];
    const second = { ...validCheckpoint, gameId: 'game-2', roomId: 'room-2' };
    const create = vi.fn().mockImplementation(async ({ gameId }) => {
      if (gameId === 'game-1' && create.mock.calls.filter(([arg]) => arg.gameId === 'game-1').length === 1) {
        if (failure === 'throw') throw new Error('timeout');
        return { success: false, error: 'offline' };
      }
      return { success: true };
    });
    const deps = createDependencies({ loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([validCheckpoint, second]), createRecoveryIncident: create, schedule: vi.fn(cb => { callbacks.push(cb); }) });
    const service = new CrashRecoveryService(deps);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ gameId: 'game-2' }));
    expect(callbacks).toHaveLength(1);
    await callbacks[0]();
    expect(create.mock.calls.filter(([arg]) => arg.gameId === 'game-1')).toHaveLength(2);
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledWith(expect.objectContaining({ gameId: 'game-1' }));
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });
  it('serializa escrituras concurrentes de revisión de la misma partida', async () => {
    let resolve!: (value: { success: boolean; status: string }) => void;
    const mark = vi.fn().mockReturnValue(new Promise(r => { resolve = r; }));
    const deps = createDependencies({ markRecoveryIncidentManualReview: mark });
    const service = new CrashRecoveryService(deps);
    const first = service.recoverPendingCheckpoints();
    const second = service.recoverPendingCheckpoints();
    await vi.waitFor(() => expect(mark).toHaveBeenCalledTimes(1));
    resolve({ success: true, status: 'manual_review' });
    await Promise.all([first, second]);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
  });

  it('programa un nuevo reintento si falla una solicitud posterior a una confirmación', async () => {
    const callbacks: Array<() => Promise<void>> = [];
    const mark = vi.fn().mockResolvedValueOnce({ success: true, status: 'manual_review' }).mockResolvedValueOnce({ success: false });
    const deps = createDependencies({ markRecoveryIncidentManualReview: mark, schedule: vi.fn(cb => { callbacks.push(cb); }) });
    const service = new CrashRecoveryService(deps);
    await service.recoverPendingCheckpoints();
    await service.recoverPendingCheckpoints();
    expect(callbacks).toHaveLength(1);
  });

  it('cancela timers y evita reprogramar tras detenerse con escritura en vuelo', async () => {
    let resolve!: (value: { success: boolean }) => void;
    const callbacks: Array<() => Promise<void>> = [];
    const cancel = vi.fn();
    const mark = vi.fn().mockResolvedValueOnce({ success: false }).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const deps = createDependencies({ markRecoveryIncidentManualReview: mark, schedule: vi.fn(cb => { callbacks.push(cb); return 'timer'; }), cancelSchedule: cancel });
    const service = new CrashRecoveryService(deps);
    await service.recoverPendingCheckpoints();
    const pending = callbacks[0]();
    await vi.waitFor(() => expect(mark).toHaveBeenCalledTimes(2));
    service.stop();
    resolve({ success: false });
    await pending;
    expect(callbacks).toHaveLength(1);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
  });

  it('cancela el timer pendiente al detener el servicio', async () => {
    const cancel = vi.fn();
    const deps = createDependencies({ markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: false }), schedule: vi.fn(() => 'timer'), cancelSchedule: cancel });
    const service = new CrashRecoveryService(deps);
    await service.recoverPendingCheckpoints();
    service.stop();
    expect(cancel).toHaveBeenCalledWith('timer');
  });

  it('no abre incidentes si se detiene mientras carga checkpoints', async () => {
    let resolve!: (value: typeof validCheckpoint[]) => void;
    const deps = createDependencies({ loadPendingRecoveryCheckpoints: vi.fn(() => new Promise<typeof validCheckpoint[]>(r => { resolve = r; })) });
    const service = new CrashRecoveryService(deps);
    const loading = service.recoverPendingCheckpoints();
    service.stop();
    resolve([validCheckpoint]);
    await loading;
    expect(deps.createRecoveryIncident).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
  });
  it.each(["throw", "failed", "uncertain"])("reintenta manual_review tras resultado %s incluso si falla la alerta", async (failure) => {
    const callbacks: Array<() => Promise<void>> = [];
    const mark = vi.fn();
    if (failure === "throw") mark.mockRejectedValueOnce(new Error("timeout"));
    else mark.mockResolvedValueOnce(failure === "failed" ? { success: false, error: "offline" } : { success: true });
    mark.mockResolvedValue({ success: true, status: "manual_review", updated: false });
    const metrics = createRecoveryMetrics();
    const observer = createRecoveryObserver({ metrics, logger: { log: vi.fn() } });
    const deps = createDependencies({
      markRecoveryIncidentManualReview: mark,
      emitRecoveryManualReviewAlert: vi.fn().mockRejectedValue(new Error("alerta caída")),
      schedule: vi.fn((callback) => { callbacks.push(callback); }),
    });
    const service = new CrashRecoveryService(deps, observer);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(callbacks).toHaveLength(1);
    await expect(callbacks[0]()).resolves.toBeUndefined();
    expect(mark).toHaveBeenCalledTimes(2);
    expect(mark.mock.calls[0][0]).toEqual(mark.mock.calls[1][0]);
    expect(metrics.snapshot().manual_review_total).toBeGreaterThan(0);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
  });

  it('deduplica reintentos concurrentes del mismo incidente', async () => {
    const callbacks: Array<() => Promise<void>> = [];
    const deps = createDependencies({
      markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: false }),
      schedule: vi.fn(callback => { callbacks.push(callback); }),
    });
    const service = new CrashRecoveryService(deps);
    await Promise.all([service.recoverPendingCheckpoints(), service.recoverPendingCheckpoints()]);
    expect(callbacks).toHaveLength(1);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
  });

  it('invalida un temporizador anterior cuando otra tentativa confirma manual_review', async () => {
    const callbacks: Array<() => Promise<void>> = [];
    const mark = vi.fn().mockResolvedValueOnce({ success: false }).mockResolvedValue({ success: true, status: 'manual_review' });
    const deps = createDependencies({ markRecoveryIncidentManualReview: mark, schedule: vi.fn(callback => callbacks.push(callback)) });
    const service = new CrashRecoveryService(deps);
    await service.recoverPendingCheckpoints();
    await service.recoverPendingCheckpoints();
    await callbacks[0]();
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('al reiniciar vuelve a intentar si el loader aún devuelve el checkpoint pendiente', async () => {
    const mark = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ success: true, status: 'manual_review' });
    const deps = createDependencies({ markRecoveryIncidentManualReview: mark });
    await new CrashRecoveryService(deps).recoverPendingCheckpoints();
    await new CrashRecoveryService(deps).recoverPendingCheckpoints();
    expect(mark).toHaveBeenCalledTimes(2);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
  });
  it("no reanuda ni reembolsa un checkpoint antiguo sin identidad financiera aunque la consulta indique ausencia de operaciones", async () => {
    const dependencies = createDependencies();
    await expect(new CrashRecoveryService(dependencies).recoverPendingCheckpoints()).resolves.toEqual({});
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalled();
  });
  it("no reanuda un checkpoint anterior a una liquidación financiera pendiente", async () => {
    const dependencies = Object.assign(createDependencies(), {
      hasUnresolvedFinancialOperation: vi.fn().mockResolvedValue({ success: true, unresolved: true }),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    // El cierre actual no confía ni siquiera en una consulta negativa aislada.
    expect(dependencies.hasUnresolvedFinancialOperation).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalled();
  });

  it.each([
    { success: false, error: "sin evidencia financiera" },
    { success: true },
  ])("bloquea reanudación y reembolso si no puede verificar la situación financiera: %j", async (result) => {
    const dependencies = createDependencies({
      hasUnresolvedFinancialOperation: vi.fn().mockResolvedValue(result),
    });

    await expect(new CrashRecoveryService(dependencies).recoverPendingCheckpoints()).resolves.toEqual({});
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
  });

  it("bloquea antes de crear sala o agendar expiración sin evidencia financiera", async () => {
    const dependencies = createDependencies({
      hasUnresolvedFinancialOperation: vi.fn()
        .mockResolvedValueOnce({ success: true, unresolved: false })
        .mockResolvedValueOnce({ success: false, error: "sin evidencia" }),
    });
    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it("distingue el fallo al cargar checkpoints de una lista vacía, degrada health y reintenta", async () => {
    resetRecoveryHealth();
    const metrics = createRecoveryMetrics();
    const observer = createRecoveryObserver({ metrics, logger: { log: vi.fn() } });
    let retry: (() => Promise<void>) | undefined;
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn()
        .mockRejectedValueOnce(new Error("database unavailable"))
        .mockResolvedValueOnce([]),
      schedule: vi.fn((callback) => {
        retry = callback;
      }),
    });
    const service = new CrashRecoveryService(dependencies, observer);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(metrics.snapshot().checkpoint_load_failed_total).toBe(1);
    expect(getRecoveryHealth()).toEqual({ status: "degraded", reason: "checkpoint_load_failed" });
    expect(dependencies.emitRecoveryInfrastructureAlert).toHaveBeenCalledWith({
      event: "checkpoint_load_failed",
      reason: "No se pudieron cargar los checkpoints de recuperación.",
    });
    expect(dependencies.schedule).toHaveBeenCalledWith(expect.any(Function), 1_000);

    await retry?.();

    expect(dependencies.loadPendingRecoveryCheckpoints).toHaveBeenCalledTimes(2);
    expect(getRecoveryHealth()).toEqual({ status: "ok" });
  });

  it("mantiene cerrado el recovery antes de intentar crear replacement aunque su cliente pueda fallar", async () => {
    const metrics = createRecoveryMetrics();
    const observer = createRecoveryObserver({ metrics, logger: { log: vi.fn() } });
    const dependencies = createDependencies({
      createReplacementRoom: vi.fn().mockRejectedValueOnce(new Error("Redis unavailable")),
    });
    const service = new CrashRecoveryService(dependencies, observer);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(metrics.snapshot().replacement_retry_total).toBe(0);
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no reclama ni agenda replacement sin evidencia aunque el claim ajeno terminara", async () => {
    const dependencies = createDependencies({
      claimRecoveryIncident: vi.fn()
        .mockResolvedValueOnce({ claimed: false })
        .mockResolvedValueOnce({ claimed: true, fence: 2 }),
    });
    const service = new CrashRecoveryService(dependencies);
    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("abre el incidente y exige revisión antes de crear la sala sin evidencia financiera", async () => {
    const dependencies = createDependencies();
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.createRecoveryIncident).toHaveBeenCalledWith({
      gameId: "game-1",
      roomId: "original-room-1",
      detectedAt: new Date("2026-07-12T12:00:00.000Z"),
      causeCode: "process_restart",
    });
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    service.stop();
  });

  it("registra detección y revisión sin publicar ni completar roster cuando el gate está cerrado", async () => {
    const metrics = createRecoveryMetrics();
    const observer = createRecoveryObserver({ metrics, logger: { log: vi.fn() } });
    const service = new CrashRecoveryService(createDependencies(), observer);

    await service.recoverPendingCheckpoints();

    expect(metrics.snapshot()).toMatchObject({
      recovery_detected_total: 1,
      replacement_created_total: 0,
      replacement_published_total: 0,
      manual_review_total: 1,
      roster_completed_total: 0,
    });
  });

  it.each([
    ["snapshot inválido", null, undefined],
    ["hash inválido", privateState, "hash-no-valido"],
  ])("abre incidente y escala a revisión manual para un checkpoint con %s", async (_caseName, invalidPrivateState, invalidStateHash) => {
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([
        {
          ...validCheckpoint,
          privateState: invalidPrivateState,
          stateHash: invalidStateHash ?? createHash("sha256").update(stableJson(invalidPrivateState)).digest("hex"),
        },
      ]),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.createRecoveryIncident).toHaveBeenCalledWith({
      gameId: "game-1",
      roomId: "original-room-1",
      detectedAt: new Date("2026-07-12T12:00:00.000Z"),
      causeCode: "invalid_checkpoint",
    });
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledWith({
      gameId: "game-1",
      reason: "Checkpoint inválido o no recuperable",
    });
    expect(dependencies.emitRecoveryManualReviewAlert).toHaveBeenCalledWith({
      gameId: "game-1",
      roomId: "original-room-1",
      reason: "Checkpoint inválido o no recuperable",
    });
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
  });

  it("envía fase no recuperable a revisión sin programar deadline ni refunds sin evidencia", async () => {
    const animatedPrivateState = { gameState: { phase: "COMPLETAR" } };
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([{
        ...validCheckpoint,
        privateState: animatedPrivateState,
        stateHash: createHash("sha256").update(stableJson(animatedPrivateState)).digest("hex"),
      }]),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.createRecoveryIncident).toHaveBeenCalledWith({
      gameId: "game-1",
      roomId: "original-room-1",
      detectedAt: new Date("2026-07-12T12:00:00.000Z"),
      causeCode: "unsupported_phase",
    });
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    service.stop();
  });

  it("emite una alerta sin persistir cuando faltan gameId o roomId", async () => {
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([
        {
          ...validCheckpoint,
          gameId: undefined as unknown as string,
          roomId: undefined as unknown as string,
        },
      ]),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.createRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
    expect(dependencies.emitRecoveryManualReviewAlert).toHaveBeenCalledWith({
      gameId: undefined,
      roomId: undefined,
      reason: "Checkpoint inválido sin identificadores de juego o sala",
    });
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
  });

  it("no crea una sala si no puede abrir el incidente", async () => {
    const dependencies = createDependencies({
      createRecoveryIncident: vi.fn().mockResolvedValue({
        success: false,
        error: "database unavailable",
      }),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
  });

  it("no solicita claim ni crea sala sin evidencia financiera", async () => {
    const dependencies = createDependencies({
      claimRecoveryIncident: vi.fn().mockResolvedValue({ claimed: false }),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
  });

  it("no reemplaza un mapping existente mientras el gate financiero está cerrado", async () => {
    const dependencies = createDependencies({
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([
        { ...validCheckpoint, recoveredRoomId: "lost-recovered-room" },
      ]),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
  });

  it("mantiene intacto un mapping vencido sin evidencia financiera durable", async () => {
    const mapping = {
      roomId: "recovered-on-dead-instance",
      ownerId: "00000000-0000-0000-0000-000000000001",
      fence: 4,
      leaseExpiresAt: new Date("2026-07-12T11:59:59.000Z"),
    };
    let ownerId = "00000000-0000-0000-0000-000000000002";
    let claimFence = 4;
    const dependencies: CrashRecoveryDependencies = {
      loadPendingRecoveryCheckpoints: async () => [{ ...validCheckpoint, recoveredRoomId: mapping.roomId }],
      hasUnresolvedFinancialOperation: async () => ({ success: true, unresolved: false }),
      createRecoveryIncident: async () => ({ success: true, recoveryDeadlineAt: validCheckpoint.recoveryDeadlineAt }),
      claimRecoveryIncident: async ({ ownerId: claimant }) => {
        if (mapping.leaseExpiresAt > new Date("2026-07-12T12:00:00.000Z")) return { claimed: false };
        ownerId = claimant;
        claimFence += 1;
        return { claimed: true, fence: claimFence };
      },
      saveRecoveredRoomMapping: async (input) => {
        if (input.ownerId !== ownerId || input.fence !== claimFence || mapping.leaseExpiresAt > new Date("2026-07-12T12:00:00.000Z")) {
          return { success: false, error: "claim sin fence vigente" };
        }
        mapping.roomId = input.recoveredRoomId;
        mapping.fence = input.fence;
        mapping.ownerId = input.ownerId;
        mapping.leaseExpiresAt = new Date("2026-07-12T12:00:30.000Z");
        return { success: true };
      },
      renewRecoveredRoomMappingLease: async () => ({ renewed: true }),
      createReplacementRoom: async () => ({ roomId: "recovered-after-second-crash" }),
      disposeReplacementRoom: async () => undefined,
      deriveRecoveryRefunds: async () => ({ success: true, refunds: [] }),
      expireRecoveryIncidentAndRefund: async () => ({ success: true }),
      markRecoveryIncidentManualReview: async () => ({ success: true, status: "manual_review" }),
      emitRecoveryManualReviewAlert: async () => undefined,
      emitRecoveryInfrastructureAlert: async () => undefined,
      schedule: () => undefined,
      now: () => new Date("2026-07-12T12:00:00.000Z"),
    };

    await expect(new CrashRecoveryService(dependencies).recoverPendingCheckpoints()).resolves.toEqual({});

    expect(mapping).toMatchObject({
      roomId: "recovered-on-dead-instance",
      fence: 4,
      ownerId: "00000000-0000-0000-0000-000000000001",
    });
  });

  it("no intenta mapping ni cierre cuando el gate financiero bloquea antes de crear sala", async () => {
    const dependencies = createDependencies({
      saveRecoveredRoomMapping: vi.fn().mockResolvedValue({
        success: false,
        error: "database unavailable",
      }),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it("no inicia retries de mapping fenced sin evidencia financiera", async () => {
    const dependencies = createDependencies({
      claimRecoveryIncident: vi.fn()
        .mockResolvedValueOnce({ claimed: true, fence: 1 })
        .mockResolvedValueOnce({ claimed: true, fence: 2 }),
      createReplacementRoom: vi.fn()
        .mockResolvedValueOnce({ roomId: "recovered-room-stale" })
        .mockResolvedValueOnce({ roomId: "recovered-room-current" }),
      saveRecoveredRoomMapping: vi.fn()
        .mockResolvedValueOnce({ success: false, error: "fence vencido" })
        .mockResolvedValueOnce({ success: true }),
    });
    const service = new CrashRecoveryService(dependencies);

    await expect(service.recoverPendingCheckpoints()).resolves.toEqual({});

    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no agenda ni renueva lease sin evidencia financiera", async () => {
    const dependencies = createDependencies({
      renewRecoveredRoomMappingLease: vi.fn()
        .mockResolvedValueOnce({ renewed: false, error: "lease ocupado" })
        .mockResolvedValueOnce({ renewed: true }),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.renewRecoveredRoomMappingLease).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("envía a revisión sin crear sala ni intentar renovar lease sin evidencia", async () => {
    const dependencies = createDependencies({
      renewRecoveredRoomMappingLease: vi.fn().mockRejectedValue(new Error("database unavailable")),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledWith({ gameId: "game-1", reason: "No existe evidencia financiera durable vinculada al checkpoint y fence" });
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.renewRecoveredRoomMappingLease).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no agenda expiración ni deriva refunds sin evidencia financiera", async () => {
    const dependencies = createDependencies();
    const service = new CrashRecoveryService(dependencies);

    await service.recoverPendingCheckpoints();

    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    service.stop();
  });

  it("no consulta refunds no derivables antes de confirmar evidencia financiera", async () => {
    const dependencies = createDependencies({
      deriveRecoveryRefunds: vi.fn().mockResolvedValue({
        success: false,
        error: "ledger incompleto",
      }),
    });
    const service = new CrashRecoveryService(dependencies);

    await service.recoverPendingCheckpoints();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledWith({ gameId: "game-1", reason: "No existe evidencia financiera durable vinculada al checkpoint y fence" });
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no intenta derivar refunds aunque la dependencia lanzaría una excepción", async () => {
    const dependencies = createDependencies({
      deriveRecoveryRefunds: vi.fn().mockRejectedValue(new Error("ledger timeout")),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no intenta persistir expiración si falta evidencia aunque la dependencia lanzaría", async () => {
    const dependencies = createDependencies({
      expireRecoveryIncidentAndRefund: vi.fn().mockRejectedValue(new Error("ledger write timeout")),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it("emite alerta si manual_review ya estaba persistido al bloquear por falta de evidencia", async () => {
    const dependencies = createDependencies({
      deriveRecoveryRefunds: vi.fn().mockResolvedValue({ success: false, error: "ledger incompleto" }),
      markRecoveryIncidentManualReview: vi.fn().mockResolvedValue({ success: true, status: "manual_review", updated: false }),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();

    expect(dependencies.emitRecoveryManualReviewAlert).toHaveBeenCalledTimes(1);
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledWith({ gameId: 'game-1', reason: 'No existe evidencia financiera durable vinculada al checkpoint y fence' });
    expect(dependencies.deriveRecoveryRefunds).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    service.stop();
  });

  it("no crea ni cierra replacement ni cancela con refunds sin evidencia", async () => {
    const dependencies = createDependencies();
    const service = new CrashRecoveryService(dependencies);

    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it("sin evidencia no consulta estado resumed ni crea sala", async () => {
    const dependencies = createDependencies({
      expireRecoveryIncidentAndRefund: vi.fn().mockResolvedValue({
        success: true,
        status: "resumed",
      }),
    });
    const service = new CrashRecoveryService(dependencies);

    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.createReplacementRoom).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });

  it("no programa expiración aunque la base devolvería recovery_pending", async () => {
    const dependencies = createDependencies({
      expireRecoveryIncidentAndRefund: vi.fn().mockResolvedValue({
        success: true,
        status: "recovery_pending",
      }),
    });

    const service = new CrashRecoveryService(dependencies);
    await service.recoverPendingCheckpoints();
    expect(dependencies.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(dependencies.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    expect(dependencies.schedule).not.toHaveBeenCalled();
    expect(dependencies.disposeReplacementRoom).not.toHaveBeenCalled();
    service.stop();
  });
});

describe('Continuidad de incidentes y permisos de recuperación', () => {
  // Las dependencias de estos ensayos son dobles locales. El arranque público
  // debe seguir rechazando la reanudación sin evidencia financiera durable.
  type Checkpoint = typeof validCheckpoint;
  type Internal = {
    createIncidentWithRetry(checkpoint:Checkpoint,input:{gameId:string; roomId:string; detectedAt:Date; causeCode:string}):Promise<{success:boolean;error?:string}>;
    retryDeferredCleanup(checkpoint:Checkpoint):Promise<void>;
    incidentRetries: Map<string,{attempt:number}>;
    manualReviewRetries: Map<string,{attempt:number}>;
    cleanupRetries: Map<string,{attempt:number}>;
    incidentInFlight:Map<string,Promise<unknown>>;
    manualReviewInFlight:Map<string,Promise<unknown>>;
    cleanupInFlight:Map<string,Promise<unknown>>;
    dependencies: CrashRecoveryDependencies;
    financialStateAllowsRecovery(checkpoint: Checkpoint): Promise<boolean>;
    createReplacement(checkpoint: Checkpoint): Promise<string | undefined>;
    expireRecovery(checkpoint: Checkpoint): Promise<void>;
    replacementRoomIds: Map<string,string>;
    markManualReview(checkpoint: Checkpoint, reason: string): Promise<{success:boolean; error?:string}>;
    scheduleTask(callback: () => Promise<void>, delay: number): () => void;
    disposeReplacementRoom(gameId: string): Promise<void>;
  };
  function controller(overrides: Partial<CrashRecoveryDependencies> = {}) {
    const queue: {run: () => Promise<void>; delay: number}[] = [];
    const deps = createDependencies({
      schedule: (run, delay) => queue.push({run,delay}),
      cancelSchedule: vi.fn(),
      ...overrides,
    });
    const service = new CrashRecoveryService(deps);
    const internal = service as unknown as Internal;
    async function next(delay: number) {
      const timer = queue.shift();
      expect(timer?.delay).toBe(delay);
      await timer!.run();
    }
    return {queue, deps, service, internal, next};
  }

  it.each([null, [], 7, {phase:12}])('un estado no interpretable se remite a revisión (%j)', async gameState => {
    const state = {gameState};
    const invalid = {...validCheckpoint, privateState:state, stateHash:createHash('sha256').update(stableJson(state)).digest('hex')};
    const {service,deps} = controller({loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValue([invalid])});
    expect(await service.start()).toEqual({});
    expect(deps.createRecoveryIncident).toHaveBeenCalledWith(expect.objectContaining({causeCode:'invalid_checkpoint'}));
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    service.stop();
  });

  it.each(['roomId','gameId'] as const)('conserva el identificador disponible si falta %s', async missing => {
    const incomplete = {...validCheckpoint, [missing]:' '};
    const {service,deps} = controller({loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValue([incomplete])});
    expect(await service.start()).toEqual({});
    expect(deps.emitRecoveryManualReviewAlert).toHaveBeenCalledExactlyOnceWith({
      gameId:missing==='gameId'?undefined:'game-1',
      roomId:missing==='roomId'?undefined:'original-room-1',
      reason:expect.stringContaining('identificadores'),
    });
    expect(deps.createRecoveryIncident).not.toHaveBeenCalled();
    service.stop();
  });

  it('descarta un fallo de lectura al detenerse y no programa más análisis', async () => {
    const delayed = Promise.withResolvers<never>();
    const {service,deps,queue} = controller({loadPendingRecoveryCheckpoints:vi.fn().mockReturnValueOnce(delayed.promise)});
    const scan = service.start();
    service.stop();
    delayed.reject(Error('cerrado'));
    expect(await scan).toEqual({});
    expect(await service.start()).toEqual({});
    expect(deps.loadPendingRecoveryCheckpoints).toHaveBeenCalledOnce();
    expect(deps.emitRecoveryInfrastructureAlert).not.toHaveBeenCalled();
    expect(queue).toHaveLength(0);
  });

  it('cancelar dos veces o programar tras stop no reactiva el temporizador',async()=>{
    const {internal,deps,service,next,queue}=controller();
    const effect=vi.fn().mockResolvedValue(undefined);
    const cancel=internal.scheduleTask(effect,125);
    cancel();
    cancel();
    await next(125);
    service.stop();
    internal.scheduleTask(effect,100)();
    expect(deps.cancelSchedule).toHaveBeenCalledExactlyOnceWith(1);
    expect(queue).toHaveLength(0);
    expect(effect).not.toHaveBeenCalled();
  });

  it.each(['revisión','sin evidencia'])('renueva el permiso original y tras cuatro fallos exige %s',async mode=>{
    const renew=vi.fn().mockResolvedValueOnce({renewed:false}).mockResolvedValueOnce({renewed:true})
      .mockRejectedValue(Error('permiso no renovado'));
    const {internal,service,deps,next,queue}=controller({
      renewRecoveredRoomMappingLease:renew,
      markRecoveryIncidentManualReview:vi.fn().mockResolvedValue({success:true,status:mode==='revisión'?'manual_review':'resumed',updated:true}),
    });
    try{
      expect(await internal.createReplacement(validCheckpoint)).toBe('recovered-room-1');
      const mapping=vi.mocked(deps.saveRecoveredRoomMapping).mock.calls[0][0];
      expect(mapping).toEqual({gameId:'game-1',originalRoomId:'original-room-1',recoveredRoomId:'recovered-room-1',ownerId:expect.any(String),fence:1});
      for(const delay of [10_000,1000,10_000,1000,2000,4000]){
        expect(deps.disposeReplacementRoom).not.toHaveBeenCalled();
        await next(delay);
      }
      expect(renew.mock.calls).toEqual(Array.from({length:6},()=>[mapping]));
      expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledExactlyOnceWith({
        gameId:'game-1', reason:expect.stringContaining('permiso no renovado'),
      });
      expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(mode==='revisión'?1:0);
      if(mode==='revisión') expect(deps.disposeReplacementRoom).toHaveBeenCalledWith('recovered-room-1');
      expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
      expect(queue).toHaveLength(0);
    }finally{service.stop()}
  });

  it.each(['claim','creación','mapping'])('un fallo de %s revalida el bloqueo antes de solicitar un segundo reemplazo',async cause=>{
    const {internal,service,deps,next,queue}=controller();
    if(cause==='claim') vi.mocked(deps.claimRecoveryIncident).mockResolvedValueOnce({claimed:false});
    if(cause==='creación') vi.mocked(deps.createReplacementRoom).mockRejectedValueOnce(Error('sin sala'));
    if(cause==='mapping') vi.mocked(deps.saveRecoveredRoomMapping).mockResolvedValueOnce({success:false});
    expect(await internal.createReplacement(validCheckpoint)).toBeUndefined();
    expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(cause==='mapping'?1:0);
    expect(internal.replacementRoomIds.has('game-1')).toBe(false);
    await next(1000);
    expect(deps.claimRecoveryIncident).toHaveBeenCalledOnce();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(queue).toHaveLength(0);
    expect(deps.deriveRecoveryRefunds).not.toHaveBeenCalled();
    service.stop();
  });

  it('si el plazo ya venció no reclama ni crea una sala',async()=>{
    const {internal,service,deps,queue}=controller();
    expect(await internal.createReplacement({...validCheckpoint,recoveryDeadlineAt:deps.now()})).toBeUndefined();
    expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(queue).toHaveLength(0);
    service.stop();
  });

  it.each(['futuro','sin fecha','vencido'])('con autorización simulada respeta el plazo persistido (%s)',async when=>{
    const date = when==='futuro'?validCheckpoint.recoveryDeadlineAt:when==='sin fecha'?undefined:new Date(0);
    const {internal,service,deps,queue}=controller({loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValue([{...validCheckpoint,recoveryDeadlineAt:date}])});
    // Simular una única autorización para ejercitar la coordinación posterior.
    // Al vencer, la política real vuelve a rechazar el acceso al dinero.
    const gate=vi.spyOn(internal,'financialStateAllowsRecovery').mockResolvedValueOnce(true);
    try{
      const rooms=await service.start();
      if(when==='futuro'){
        expect(rooms).toEqual({'original-room-1':'recovered-room-1'});
        expect(queue.map(item=>item.delay)).toEqual([120000,10000]);
        await queue[0].run();
        expect(deps.disposeReplacementRoom).toHaveBeenCalledExactlyOnceWith('recovered-room-1');
      }else{
        expect(rooms).toEqual({});
        expect(deps.createReplacementRoom).not.toHaveBeenCalled();
      }
      expect(gate).toHaveBeenCalledTimes(when==='sin fecha'?1:2);
      expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
      expect(deps.deriveRecoveryRefunds).not.toHaveBeenCalled();
    }finally{gate.mockRestore();service.stop()}
  });

  it.each(['cancelled_crash','recovery_pending','fallo de lectura'])(
    'la expiración aislada conserva las referencias y somete el reintento a revisión (%s)',async status=>{
      const {internal,service,deps,next}=controller();
      internal.replacementRoomIds.set('game-1','sala-copia');
      const gate=vi.spyOn(internal,'financialStateAllowsRecovery').mockResolvedValueOnce(true);
      if(status==='fallo de lectura') vi.mocked(deps.deriveRecoveryRefunds).mockRejectedValueOnce(Error('sin respaldo'));
      vi.mocked(deps.expireRecoveryIncidentAndRefund).mockResolvedValueOnce({success:true,status});
      try{
        await internal.expireRecovery(validCheckpoint);
        expect(deps.deriveRecoveryRefunds).toHaveBeenCalledExactlyOnceWith('game-1');
        if(status==='fallo de lectura'){
          expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
          expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledWith({gameId:'game-1',reason:'sin respaldo'});
        }else{
          expect(deps.expireRecoveryIncidentAndRefund).toHaveBeenCalledExactlyOnceWith({
            gameId:'game-1',refunds:[{userId:'player-1',amountCents:500000,operationId:expect.stringMatching(/^[a-f0-9-]{36}$/)}],
          });
        }
        if(status==='recovery_pending'){
          expect(deps.disposeReplacementRoom).not.toHaveBeenCalled();
          await next(1000);
          expect(gate).toHaveBeenCalledTimes(2);
          expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
          expect(deps.deriveRecoveryRefunds).toHaveBeenCalledOnce();
          expect(deps.expireRecoveryIncidentAndRefund).toHaveBeenCalledOnce();
        }
        expect(deps.disposeReplacementRoom).toHaveBeenCalledExactlyOnceWith('sala-copia');
      }finally{gate.mockRestore();service.stop()}
    },
  );
  it('los adaptadores mantienen el propietario, el permiso y las referencias de la operación', async () => {
    const service = new CrashRecoveryService();
    const ports = (service as unknown as Internal).dependencies;
    const {rooms,db,alerts} = replacements;
    const gameId='mano';
    const roomId='reemplazo';
    const ownerId='controlador';
    const context={ownerId,fence:9,checkpointVersion:4};
    const mapping={gameId,originalRoomId:'original',recoveredRoomId:roomId,ownerId,fence:9};
    const refunds=[{userId:'ana',amountCents:345,operationId:'anulación'}];
    db.claimRecoveryIncident.mockResolvedValueOnce({claimed:true,fence:9});
    db.saveRecoveredRoomMapping.mockResolvedValueOnce({success:true});
    db.renewRecoveredRoomMappingLease.mockResolvedValueOnce({renewed:false});
    db.deriveRecoveryRefunds.mockResolvedValueOnce({success:true,refunds:[{userId:'ana',amountCents:345}]});
    db.expireRecoveryIncidentAndRefund.mockResolvedValueOnce({success:true,status:'cancelled_crash'});
    rooms.createRoom.mockResolvedValueOnce({roomId,privateState:'no publicar'});
    try{
      expect(await ports.hasUnresolvedFinancialOperation(gameId)).toEqual({success:false,error:expect.stringContaining('evidencia financiera')});
      expect(await ports.claimRecoveryIncident({gameId,ownerId})).toEqual({claimed:true,fence:9});
      expect(db.claimRecoveryIncident).toHaveBeenCalledExactlyOnceWith({gameId,ownerId});
      expect(await ports.createReplacementRoom({recovery:privateState,recoveryContext:context})).toEqual({roomId});
      expect(rooms.createRoom).toHaveBeenCalledExactlyOnceWith('mesa',{recovery:privateState,recoveryContext:context});
      expect(await ports.saveRecoveredRoomMapping(mapping)).toEqual({success:true});
      expect(db.saveRecoveredRoomMapping).toHaveBeenCalledExactlyOnceWith(mapping);
      expect(await ports.renewRecoveredRoomMappingLease(mapping)).toEqual({renewed:false});
      expect(db.renewRecoveredRoomMappingLease).toHaveBeenCalledExactlyOnceWith(mapping);
      expect(await ports.deriveRecoveryRefunds(gameId)).toEqual({success:true,refunds:[{userId:'ana',amountCents:345}]});
      expect(db.deriveRecoveryRefunds).toHaveBeenCalledExactlyOnceWith(gameId);
      expect(await ports.expireRecoveryIncidentAndRefund({gameId,refunds})).toEqual({success:true,status:'cancelled_crash'});
      expect(db.expireRecoveryIncidentAndRefund).toHaveBeenCalledExactlyOnceWith({gameId,refunds});
      await ports.disposeReplacementRoom(roomId);
      expect(rooms.remoteRoomCall).toHaveBeenCalledExactlyOnceWith(roomId,'discardFailedRecoveryReplacement');
      await ports.emitRecoveryManualReviewAlert({roomId,reason:'sin partida'});
      expect(alerts.recoveryManualReview).not.toHaveBeenCalled();
      await ports.emitRecoveryManualReviewAlert({roomId,reason:'inconsistente',gameId});
      expect(alerts.recoveryManualReview).toHaveBeenCalledExactlyOnceWith(gameId,roomId);
      await ports.emitRecoveryInfrastructureAlert({roomId,gameId,event:'replacement_retry',reason:'sin permiso'});
      expect(alerts.emitAsync).toHaveBeenCalledExactlyOnceWith({
        severity:'critical',category:'recovery_infrastructure',title:'Reintento de sala de recuperación',
        message:'sin permiso',game_id:gameId,room_id:roomId,metadata:{event:'replacement_retry',reason:'sin permiso'},
      });
    }finally{service.stop()}
  });

  it('una lectura parcial no ejecuta la siguiente mano si tampoco se puede avisar',async()=>{
    const partial = new IncompleteRecoveryBatch([{gameId:'g1',roomId:'s1'},{gameId:'g2',roomId:'s2'}]);
    const deps = createDependencies({
      loadPendingRecoveryCheckpoints:vi.fn().mockRejectedValueOnce(partial),
      emitRecoveryManualReviewAlert:vi.fn().mockRejectedValueOnce(Error('sin canal')),
    });
    const log=vi.fn();
    const service=new CrashRecoveryService(deps,createRecoveryObserver({logger:{log},metrics:createRecoveryMetrics()}));
    try{
      expect(await service.start()).toEqual({});
      await vi.waitFor(()=>expect(log).toHaveBeenCalledWith(expect.objectContaining({
        event:'manual_review',errCode:'checkpoint_load_alert_failed',gameId:'g1',roomId:'s1',
      })));
      expect(deps.emitRecoveryManualReviewAlert).toHaveBeenCalledTimes(2);
      expect(deps.createRecoveryIncident).not.toHaveBeenCalled();
      expect(deps.expireRecoveryIncidentAndRefund).not.toHaveBeenCalled();
    }finally{service.stop();resetRecoveryHealth()}
  });

  it.each([Error('fallo'), 'sin respuesta', undefined])('un alta fallida conserva una única alarma de reintento (%s)',async failure=>{
    const save=vi.fn().mockResolvedValue({success:true});
    if(failure===undefined) save.mockResolvedValueOnce({success:false});
    else save.mockRejectedValueOnce(failure);
    const {service,deps,next,queue}=controller({createRecoveryIncident:save,emitRecoveryManualReviewAlert:vi.fn().mockRejectedValueOnce(Error('sin transporte'))});
    try{
      expect(await service.start()).toEqual({});
      expect(deps.emitRecoveryManualReviewAlert).toHaveBeenCalledExactlyOnceWith({
        roomId:'original-room-1',gameId:'game-1',reason:failure instanceof Error?failure.message:failure??'No se pudo abrir el incidente',
      });
      await next(1000);
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
      expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
      expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
      expect(queue).toHaveLength(0);
    }finally{service.stop()}
  });

  it('si la revisión falla dos veces con mensajes de transporte comparte el reintento',async()=>{
    const save=vi.fn().mockRejectedValueOnce('sin respuesta').mockRejectedValueOnce(Error('sin conexión'))
      .mockResolvedValueOnce({success:true,status:'manual_review',updated:true});
    const {service,internal,queue,next}=controller({markRecoveryIncidentManualReview:save});
    expect(await internal.markManualReview(validCheckpoint,'comprobar')).toEqual({success:false,error:'sin respuesta'});
    expect(await internal.markManualReview(validCheckpoint,'comprobar')).toEqual({success:false,error:'sin conexión'});
    expect(queue).toHaveLength(1);
    await next(1000);
    expect(save).toHaveBeenCalledTimes(3);
    expect(queue).toHaveLength(0);
    service.stop();
    expect(await internal.markManualReview(validCheckpoint,'tarde')).toEqual({success:false,error:'Servicio detenido'});
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('dos resultados inciertos del mismo claim comparten una sola entrada de cuarentena',async()=>{
    const {service,deps,internal}=controller({claimRecoveryIncident:vi.fn().mockRejectedValue(Error('sin conexión'))});
    await internal.createReplacement(validCheckpoint);
    await internal.createReplacement(validCheckpoint);
    const {quarantinedReplacements}=internal as unknown as {quarantinedReplacements:Map<string,unknown[]>};
    expect(quarantinedReplacements.get('game-1')).toHaveLength(1);
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.saveRecoveredRoomMapping).not.toHaveBeenCalled();
    service.stop();
  });
  it.each(['antes de abrir','durante el alta','antes de clasificar','entre lecturas'])(
    'una parada %s impide programar trabajo nuevo', async point=>{
      const reserve=Promise.withResolvers<number>();
      const scan = vi.fn().mockReturnValue(reserve.promise);
      const materialize=vi.fn();
      const {service,internal,deps,queue}=controller({
        loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValue(point==='entre lecturas'?[]:[{...validCheckpoint,privateState:null}]),
        ...(point==='entre lecturas'?{reserveExpiredResumedReviews:scan,materializeSuccessorDiscards:materialize}:{}),
      });
      if(point==='antes de abrir'){
        service.stop();
        expect(await internal.createIncidentWithRetry(validCheckpoint,{
          roomId:'s',gameId:'g',detectedAt:deps.now(),causeCode:'process_restart',
        })).toEqual({success:false,error:'Servicio detenido'});
        expect(deps.createRecoveryIncident).not.toHaveBeenCalled();
      }else{
        vi.mocked(deps.createRecoveryIncident).mockImplementationOnce(async()=>{
          service.stop();
          return {success:point==='antes de clasificar'};
        });
        const run=service.start();
        if(point==='entre lecturas'){
          expect(scan).toHaveBeenCalledOnce();
          service.stop();
          reserve.resolve(1);
        }
        expect(await run).toEqual({});
      }
      expect(materialize).not.toHaveBeenCalled();
      expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
      expect(deps.createReplacementRoom).not.toHaveBeenCalled();
      expect(queue).toHaveLength(0);
    },
  );

  it.each(['deadline','replacement'] as const)('detener antes de %s interrumpe la continuación autorizada',async boundary=>{
    const {service,internal,deps}=controller();
    // Inyectar la parada en la frontera entre dos callbacks asíncronos.
    const original=coordination.continueIncident;
    const spy=vi.spyOn(coordination,'continueIncident').mockImplementationOnce((cause,ports)=>original(cause,{
      ...ports,
      [boundary]:()=>{ service.stop(); return ports[boundary](); },
    }));
    vi.spyOn(internal,'financialStateAllowsRecovery').mockResolvedValueOnce(true);
    try{
      expect(await service.start()).toEqual({});
      expect(spy).toHaveBeenCalledOnce();
      expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
      expect(deps.createReplacementRoom).not.toHaveBeenCalled();
      expect(deps.cancelSchedule).toHaveBeenCalledTimes(boundary==='replacement'?1:0);
    }finally{spy.mockRestore();service.stop()}
  });

  it.each(['fase no admitida','checkpoint inválido'])('jamás reanuda un alta rechazada por %s',async mode=>{
    const state={gameState:{phase:'BARAJANDO'}};
    const stateHash=mode==='fase no admitida'?createHash('sha256').update(stableJson(state)).digest('hex'):'distinto';
    const {service,deps,next,queue}=controller({
      loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValue([{...validCheckpoint,privateState:state,stateHash}]),
      createRecoveryIncident:vi.fn().mockResolvedValue({success:false,error:'ocupada'}),
    });
    try{
      expect(await service.start()).toEqual({});
      expect(await service.start()).toEqual({});
      expect(queue).toHaveLength(1);
      await next(1000);
      expect(queue.map(t=>t.delay)).toEqual([2000]);
      expect(deps.createRecoveryIncident).toHaveBeenCalledTimes(3);
      expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
      expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
    }finally{service.stop()}
  });

  it('un motivo externo al motor solo reintenta el alta, sin inventar una continuación', async()=>{
    const open=vi.fn().mockResolvedValueOnce({success:false}).mockResolvedValueOnce({success:true});
    const {service,internal,deps,next,queue}=controller({createRecoveryIncident:open});
    const input={gameId:'game-1',roomId:'original-room-1',detectedAt:deps.now(),causeCode:'operator_review'};
    await internal.createIncidentWithRetry(validCheckpoint,input);
    await next(1000);
    expect(open.mock.calls).toEqual([[input],[input]]);
    expect(queue).toHaveLength(0);
    expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
    service.stop();
  });

  it.each(['incident','manualReview','cleanup'] as const)(
    'un reintento obsoleto de %s deja intacto el trabajo que lo reemplazó',async kind=>{
      const {service,internal,deps,next,queue}=controller();
      if(kind==='incident'){
        vi.mocked(deps.createRecoveryIncident).mockResolvedValueOnce({success:false,error:'base ocupada'});
        await service.start();
      }else if(kind==='manualReview'){
        vi.mocked(deps.markRecoveryIncidentManualReview).mockRejectedValueOnce(Error('timeout'));
        await internal.markManualReview(validCheckpoint,'comprobar');
      }else{
        internal.replacementRoomIds.set('game-1','sala');
        vi.mocked(deps.disposeReplacementRoom).mockRejectedValueOnce(Error('transporte'));
        await internal.expireRecovery(validCheckpoint);
      }
      // El temporizador anterior ya fue entregado al planificador. Simular el
      // reemplazo de su entrada antes de que el event loop ejecute la tarea.
      const retryMap = internal[`${kind}Retries`];
      const replacement={attempt:2};
      retryMap.set('game-1',replacement);
      await next(1000);
      expect(retryMap.get('game-1')).toBe(replacement);
      expect(queue).toHaveLength(0);
      expect(deps.createRecoveryIncident).toHaveBeenCalledTimes(kind==='incident'?1:0);
      expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledTimes(kind==='incident'?0:1);
      expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(kind==='cleanup'?1:0);
      service.stop();
    },
  );

  it.each(['incident','manualReview','cleanup'] as const)(
    'la respuesta en vuelo de %s no borra el trabajo posterior de la misma mano',async kind=>{
      const {service,internal,deps}=controller();
      const inFlight=internal[`${kind}InFlight`];
      const started=Promise.withResolvers<void>();
      const finish=Promise.withResolvers<void>();
      const wait=async()=>{started.resolve();await finish.promise};
      let task:Promise<unknown>;
      if(kind==='incident'){
        vi.mocked(deps.createRecoveryIncident).mockImplementationOnce(async()=>{await wait();return {success:true}});
        task=service.start();
      }else if(kind==='manualReview'){
        vi.mocked(deps.markRecoveryIncidentManualReview).mockImplementationOnce(async()=>{await wait();return {success:true,status:'manual_review'}});
        task=internal.markManualReview(validCheckpoint,'diagnóstico');
      }else{
        internal.replacementRoomIds.set('game-1','sala');
        vi.mocked(deps.disposeReplacementRoom).mockImplementationOnce(wait);
        task=internal.expireRecovery(validCheckpoint);
      }
      await started.promise;
      expect(inFlight.has('game-1')).toBe(true);
      const duplicate=kind==='cleanup'?internal.retryDeferredCleanup(validCheckpoint):undefined;
      const later=Promise.resolve();
      inFlight.set('game-1',later);
      finish.resolve();
      await Promise.all([task,duplicate]);
      expect(inFlight.get('game-1')).toBe(later);
      expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(kind==='cleanup'?1:0);
      service.stop();
      await internal.retryDeferredCleanup(validCheckpoint);
      expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(kind==='cleanup'?1:0);
    },
  );

  it('un mapping rechazado solo descarta la sala original si ya hay otra posterior',async()=>{
    const {service,internal,deps}=controller();
    vi.mocked(deps.saveRecoveredRoomMapping).mockImplementationOnce(async()=>{
      internal.replacementRoomIds.set('game-1','sala-nueva');
      return {success:false};
    });
    expect(await internal.createReplacement(validCheckpoint)).toBeUndefined();
    expect(deps.disposeReplacementRoom).toHaveBeenCalledExactlyOnceWith('recovered-room-1');
    expect(internal.replacementRoomIds.get('game-1')).toBe('sala-nueva');
    service.stop();
  });
});

describe('Recuperación automática de las decisiones estables', () => {
  const capture = () => {
    const deck = createDeck();
    const players = validCheckpoint.rosterUserIds.map((supabaseUserId, index) => {
      const id = 'seat-' + index;
      return {
        sessionId:id, publicState:{id, chips:500, roundBet:10, cardCount:4},
        serverState:{supabaseUserId, pendingDiscardCards:[], totalMainBet:10, cards:deck.splice(0,4).join(',')},
      };
    });
    return {
      recoveryProtocol:2, version:1, currentGameId:validCheckpoint.gameId, players, deck,
      rosterUserIds:validCheckpoint.rosterUserIds, seatOrder:players.map(p=>p.sessionId),
      gameState:{phase:'GUERRA', turnPlayerId:'seat-0', activeManoId:'seat-1', bottomCard:deck.shift(),
        currentMaxBet:10, pot:20, piquePot:2},
      runtime:{
        apuesta4OriginalManoId:'seat-1', pasoPendienteIds:[], currentTimeline:[], rngCounter:0,
        juegoCallers:[], pendingPiqueWinnerId:'', pendingPiqueWinnerIds:[], pendingPiqueContestantIds:[],
        pendingPiqueContinuation:'DESCARTE',pendingPiqueReopenCallers:[], pendingLlevoJuegoPlayerId:'',
        piqueVoters:[], piqueProposerId:'', piquePassPlayerIds:[], piquePreBetPasserIds:[],
        piqueReopenActive:false, piqueReopenPendingIds:[], dealerRotatedThisGame:false, piqueRestartCount:0,
        piqueFoldCount:[], forcedShowdownRevealWinnerId:'', pendingPasoJuegoPlayerId:'', pendingPasoJuegoPhase:'',
        phaseBeforePiqueReveal:'', piqueContributions:[['seat-0',1],['seat-1',1]], piqueStaked:[],
      },
    };
  };
  const state = capture();
  const checkpoint = {...validCheckpoint, privateState:state, stateHash:createHash('sha256').update(stableJson(state)).digest('hex')};
  const automatic = (overrides:Partial<CrashRecoveryDependencies> = {}) => {
    const deps = createDependencies({
      loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValue([checkpoint]),
      checkGameRecovery:vi.fn().mockResolvedValue('verified'),
      expireVerifiedGame:vi.fn().mockResolvedValue('cancelled_crash'),
      ...overrides,
    });
    const service = new CrashRecoveryService(deps);
    const tick = async (delay:number) => {
      const calls = vi.mocked(deps.schedule).mock.calls;
      const index = calls.findIndex(([, ms])=> ms===delay);
      expect(index).toBeGreaterThanOrEqual(0);
      await calls.splice(index,1)[0][0]();
    };
    return {deps, service, tick};
  };
  beforeEach(() => { vi.stubEnv('MESA_AUTOMATIC_RECOVERY','true'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('distingue la baraja íntegra de cartas, asientos o aportes corruptos', () => {
    expect(isPlayableRecoverySnapshot(state)).toBe(true);
    const withoutBottom = capture();
    withoutBottom.deck.push(withoutBottom.gameState.bottomCard!);
    withoutBottom.gameState.bottomCard = '';
    expect(isPlayableRecoverySnapshot(withoutBottom)).toBe(true);
    const invalid: Array<(s:ReturnType<typeof capture>)=>void> = [
      s => { s.recoveryProtocol = 1; },
      s => { s.gameState.turnPlayerId = 'ausente'; },
      s => { s.gameState.activeManoId = 'ausente'; },
      s => { Reflect.deleteProperty(s.runtime,'piqueContributions'); },
      s => { Reflect.deleteProperty(s.runtime,'piqueStaked'); },
      s => { s.players[0].publicState.id = 'otro'; },
      s => { Reflect.deleteProperty(s.players[0].serverState,'cards'); },
      s => { s.players[0].publicState.cardCount--; },
      s => { s.players[0].serverState.cards += ','+s.deck.pop(); s.players[0].publicState.cardCount++; },
      s => { s.runtime.piqueContributions.push(['seat-0',2]); },
      s => { s.runtime.piqueContributions[0][0]='ausente'; },
      s => { s.runtime.piqueContributions[0][1]=-2; },
      s => { s.gameState.pot=-2; },
      s => { s.gameState.pot=0.5; },
      s => { s.deck.pop(); },
      s => { s.deck[0]=s.deck[1]; },
      s => { s.deck[0]='carta desconocida'; },
    ];
    for (const damage of invalid) {
      const broken = capture();
      damage(broken);
      expect(isPlayableRecoverySnapshot(broken), String(damage)).toBe(false);
    }
  });

  it('con la recuperación apagada deja constancia de la causa aun si la captura está íntegra',async()=>{
    vi.stubEnv('MESA_AUTOMATIC_RECOVERY',undefined);
    const {service,deps} = automatic();
    expect(await service.start()).toEqual({});
    expect(deps.checkGameRecovery).not.toHaveBeenCalled();
    expect(deps.createReplacementRoom).not.toHaveBeenCalled();
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledWith(expect.objectContaining({
      gameId:checkpoint.gameId, reason:'Recuperación automática desactivada en el motor',
    }));
    service.stop();
  });

  it('publica una sola vez y deja de renovar cuando PostgreSQL confirma el cambio de propietario', async () => {
    const {deps,service,tick} = automatic({renewRecoveredRoomMappingLease:vi.fn().mockResolvedValue({renewed:false,inactive:true})});
    expect(await service.start()).toEqual({[checkpoint.roomId]:'recovered-room-1'});
    await tick(10_000);
    expect(deps.renewRecoveredRoomMappingLease).toHaveBeenCalledOnce();
    await tick(120_000);
    expect(deps.disposeReplacementRoom).toHaveBeenCalledWith('recovered-room-1');
    expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
    service.stop();
  });

  it.each(['resumed','inactive','manual_review','review','stale'])('un temporizador tardío respeta el resultado %s', async status => {
    const {deps,service,tick} = automatic({expireVerifiedGame:vi.fn().mockResolvedValue(status)});
    await service.start();
    await tick(120_000);
    await tick(10_000);
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledTimes(Number(status==='review'));
    expect(deps.disposeReplacementRoom).toHaveBeenCalledTimes(Number(['manual_review','review'].includes(status)));
    expect(deps.deriveRecoveryRefunds).not.toHaveBeenCalled();
    service.stop();
  });

  it('conserva la referencia al reconsultar tras vencimiento prematuro o acuse perdido', async () => {
    const expire = vi.fn().mockResolvedValueOnce('recovery_pending').mockRejectedValueOnce(Error('red')).mockResolvedValue('review');
    const {service,tick,deps} = automatic({expireVerifiedGame:expire,now:()=>new Date('2026-07-12T12:03:00Z')});
    await service.start();
    await tick(1_000);
    await tick(5_000);
    expect(expire.mock.calls.map(([c])=>c)).toEqual([checkpoint,checkpoint,checkpoint]);
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    service.stop();
    await service['expireRecovery'](checkpoint);
    await service['inspectExpiredResumedRooms']();
    expect(expire).toHaveBeenCalledTimes(3);
  });

  it('rescata el incidente si se pierde el acuse de la reapertura y el siguiente barrido devuelve cero', async () => {
    const reopen = vi.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(Error('acuse perdido')).mockResolvedValue(0);
    const {service, deps, tick} = automatic({
      reopenExpiredRecoveredGames: reopen,
      reserveExpiredResumedReviews: vi.fn().mockResolvedValue([]),
      loadPendingRecoveryCheckpoints: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([
        {...checkpoint, recoveryDeadlineAt:undefined}, {...checkpoint, recoveredRoomId:'viva'}, checkpoint,
      ]),
    });
    await service.start();
    await tick(15_000);
    await tick(15_000);
    expect(reopen).toHaveBeenCalledTimes(3);
    expect(deps.createReplacementRoom).toHaveBeenCalledOnce();
    expect(deps.checkGameRecovery).toHaveBeenCalledOnce();
    service.stop();
  });

  it('relee el estado tras error o cambio de versión y omite mesas vivas durante el barrido', async () => {
    const check = vi.fn().mockRejectedValueOnce(Error('red')).mockResolvedValueOnce('stale')
      .mockResolvedValueOnce('inactive').mockResolvedValueOnce('review');
    const {deps,service,tick} = automatic({
      checkGameRecovery:check,reopenExpiredRecoveredGames:vi.fn().mockResolvedValue(1),
      loadPendingRecoveryCheckpoints:vi.fn().mockResolvedValueOnce([checkpoint]).mockResolvedValue([
        {...checkpoint,recoveryDeadlineAt:undefined}, {...checkpoint,recoveredRoomId:'viva'}, checkpoint,
      ]),
    });
    await service.start();
    await tick(1_000);
    await tick(1_000);
    expect(check).toHaveBeenCalledTimes(3);
    expect(deps.markRecoveryIncidentManualReview).not.toHaveBeenCalled();
    await service['inspectExpiredResumedRooms']();
    expect(check).toHaveBeenCalledTimes(4);
    expect(deps.markRecoveryIncidentManualReview).toHaveBeenCalledOnce();
    expect(deps.claimRecoveryIncident).not.toHaveBeenCalled();
    service.stop();
  });

  it('descarta una captura ajena antes de consultar la base y delega las consultas válidas', async () => {
    const service = new CrashRecoveryService();
    replacements.db.checkGameRecovery.mockResolvedValueOnce('verified');
    replacements.db.expireVerifiedGame.mockResolvedValueOnce('inactive');
    expect(await service['financialStateAllowsRecovery'](checkpoint)).toBe(true);
    await service['expireRecovery'](checkpoint);
    expect(replacements.db.expireVerifiedGame).toHaveBeenCalledWith(checkpoint);
    service.stop();
    const {service:other,deps} = automatic();
    for (const item of [{...checkpoint,gameId:'otro'},{...checkpoint,rosterUserIds:['otro']}]) {
      expect(await other['financialStateAllowsRecovery'](item)).toBe(false);
    }
    expect(deps.checkGameRecovery).not.toHaveBeenCalled();
    other.stop();
  });
});
