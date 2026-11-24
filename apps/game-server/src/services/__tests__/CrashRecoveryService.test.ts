import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
// Los tests inyectan dependencias; impedir la inicialización de clientes reales.
vi.mock('colyseus', () => ({ matchMaker: {} }));
vi.mock('../SupabaseService', () => ({ SupabaseService: {} }));
vi.mock('../AlertService', () => ({ AlertService: {} }));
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
    const deps = createDependencies({ loadPendingRecoveryCheckpoints: vi.fn(() => new Promise(r => { resolve = r; })) });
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
    ["snapshot inválido", null],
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
