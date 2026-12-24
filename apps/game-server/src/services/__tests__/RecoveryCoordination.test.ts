import { describe, expect, it, vi } from 'vitest';
import * as coordination from '../RecoveryCoordination';
import { createRecoveryMetrics, createRecoveryObserver, type RecoveryEvent } from '../RecoveryObservability';

describe('caracterización de segundo crash con almacenamiento simulado', () => {
  it('el claim simulado compartido no publica dos replacements', async () => {
    let claimed = false;
    const created = vi.fn();
    const claim = vi.fn(async () => {
      if (claimed) return { claimed: false };
      claimed = true;
      return { claimed: true, fence: 1 };
    });
    const ports = () => ({
      claim, create: vi.fn(async (_fence: number) => { created(); return 'room-1'; }),
      created: vi.fn(), mapping: vi.fn(async (_room: string, _fence: number) => ({ success: true })),
      dispose: vi.fn(async (_room: string) => {}),
    });
    await expect(coordination.coordinateReplacement(ports())).resolves.toEqual({ kind: 'published', roomId: 'room-1', fence: 1 });
    await expect(coordination.coordinateReplacement(ports())).resolves.toEqual({ kind: 'claim_retry' });
    expect(created).toHaveBeenCalledOnce();
    expect(claim).toHaveBeenCalledTimes(2);
  });
  it('un ledger simulado idempotente aplica una vez los mismos IDs tras reintento', async () => {
    const applied = new Map<string, { userId: string; amountCents: number }>();
    const requests: string[][] = [];
    const ports = () => coordination.bindRecoveryExpiration('game-1', {
      derive: async () => ({ success: true, refunds: [
        { userId: 'a', amountCents: 500000 }, { userId: 'b', amountCents: 500000 }, { userId: 'c', amountCents: 500000 },
      ] }),
      persist: async ({ refunds }) => {
        requests.push(refunds.map(refund => refund.operationId));
        for (const refund of refunds) if (!applied.has(refund.operationId)) applied.set(refund.operationId, refund);
        return { success: true, status: 'cancelled_crash' };
      },
      review: async () => ({ success: true, status: 'manual_review' }),
      dispose: async () => {}, retry: () => {},
    });
    await coordination.coordinateExpiration(ports());
    await coordination.coordinateExpiration(ports());
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(new Set(requests[0]).size).toBe(3);
    expect([...applied.values()].map(item => item.userId)).toEqual(['a', 'b', 'c']);
    expect([...applied.values()].reduce((sum, item) => sum + item.amountCents, 0)).toBe(1500000);
  });
});

describe('efectos integrados simulados al vencer recovery', () => {
  function setup() {
    const timers: Array<{ run: () => Promise<void>; delay: number }> = [];
    let room: string | undefined = 'recovered-room-1';
    const gate = vi.fn(async () => true);
    const derive = vi.fn(async (_gameId: string) => ({ success: true, refunds: [{ userId: 'player-1', amountCents: 500000 }] as Array<{ userId: string; amountCents: number }> | undefined, error: undefined as string | undefined }));
    const persist = vi.fn(async (_input: { gameId: string; refunds: Array<{ userId: string; amountCents: number; operationId: string }> }) => ({ success: true, status: 'cancelled_crash', error: undefined as string | undefined }));
    const mark = vi.fn(async (_input: { gameId: string; reason: string }) => ({ success: true, status: 'manual_review' }));
    const alert = vi.fn(async (_input: { gameId: string; roomId: string; reason: string }) => {});
    const dispose = vi.fn(async (_room: string) => {});
    const close = () => coordination.discardTrackedReplacement({ current: () => room, forget: () => { room = undefined; }, dispose });
    const run = (): Promise<void> => coordination.coordinateGuardedExpiration({ gate, onBlocked: close, onAllowed: () => coordination.coordinateExpiration(coordination.bindRecoveryExpiration('game-1', {
      derive, persist, dispose: close,
      review: async reason => {
        const result = await mark({ gameId: 'game-1', reason });
        await alert({ gameId: 'game-1', roomId: 'original-room-1', reason });
        return result;
      },
      retry: delay => { timers.push({ run, delay }); },
    })) });
    const start = () => coordination.coordinateDeadline(new Date(121000), 1000, {
      schedule: (run, delay) => { timers.push({ run, delay }); }, expire: run, review: async () => {},
    });
    return { timers, gate, derive, persist, mark, alert, dispose, start };
  }
  it('ledger no derivable: revisa y alerta sin acreditar', async () => {
    const p = setup(); p.derive.mockResolvedValue({ success: false, refunds: undefined, error: 'ledger incompleto' });
    await p.start(); expect(p.timers.map(t => t.delay)).toEqual([120000]);
    await p.timers[0].run();
    expect(p.derive).toHaveBeenCalledWith('game-1');
    expect(p.persist).not.toHaveBeenCalled();
    expect(p.mark).toHaveBeenCalledWith({ gameId: 'game-1', reason: 'ledger incompleto' });
    expect(p.alert).toHaveBeenCalledWith({ gameId: 'game-1', roomId: 'original-room-1', reason: 'ledger incompleto' });
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-1');
  });
  it('excepción de derivación: revisa y alerta sin persistir', async () => {
    const p = setup(); p.derive.mockRejectedValue(new Error('ledger timeout'));
    await p.start(); await p.timers[0].run();
    expect(p.persist).not.toHaveBeenCalled();
    expect(p.mark).toHaveBeenCalledWith({ gameId: 'game-1', reason: 'ledger timeout' });
    expect(p.alert).toHaveBeenCalledWith({ gameId: 'game-1', roomId: 'original-room-1', reason: 'ledger timeout' });
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-1');
  });
  it('excepción de persistencia: revisa y descarta tras confirmación', async () => {
    const p = setup(); p.persist.mockRejectedValue(new Error('ledger write timeout'));
    await p.start(); await p.timers[0].run();
    expect(p.persist).toHaveBeenCalledWith({ gameId: 'game-1', refunds: [{ userId: 'player-1', amountCents: 500000, operationId: coordination.stableRecoveryRefundOperationId('game-1', 'player-1') }] });
    expect(p.mark).toHaveBeenCalledWith({ gameId: 'game-1', reason: 'ledger write timeout' });
    expect(p.alert).toHaveBeenCalledWith({ gameId: 'game-1', roomId: 'original-room-1', reason: 'ledger write timeout' });
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-1');
  });
  it('cancelación con refunds derivados descarta la sala correcta', async () => {
    const p = setup(); await p.start(); await p.timers[0].run();
    expect(p.persist).toHaveBeenCalledWith({ gameId: 'game-1', refunds: [{ userId: 'player-1', amountCents: 500000, operationId: coordination.stableRecoveryRefundOperationId('game-1', 'player-1') }] });
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-1');
    expect(p.mark).not.toHaveBeenCalled();
  });
  it('incidente resumed al deadline no descarta replacement ni reprograma', async () => {
    const p = setup(); p.persist.mockResolvedValueOnce({ success: true, status: 'resumed', error: undefined });
    await p.start(); await p.timers[0].run();
    expect(p.persist).toHaveBeenCalledWith({ gameId: 'game-1', refunds: [{ userId: 'player-1', amountCents: 500000, operationId: coordination.stableRecoveryRefundOperationId('game-1', 'player-1') }] });
    expect(p.dispose).not.toHaveBeenCalled();
    expect(p.timers).toHaveLength(1);
  });
  it('recovery pendiente agenda otro intento y no descarta', async () => {
    const p = setup(); p.persist.mockResolvedValueOnce({ success: true, status: 'recovery_pending', error: undefined });
    await p.start(); await p.timers[0].run();
    expect(p.persist).toHaveBeenCalledOnce();
    expect(p.timers.map(t => t.delay)).toEqual([120000, 1000]);
    expect(p.dispose).not.toHaveBeenCalled();
    await p.timers[1].run();
    expect(p.gate).toHaveBeenCalledTimes(2);
    expect(p.persist).toHaveBeenCalledTimes(2);
  });
});

describe('descarte de sala registrada', () => {
  it('conserva la referencia si falla el cierre y permite volver a intentar', async () => {
    let room: string | undefined = 'old';
    const dispose = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    const ports = { current: () => room, forget: () => { room = undefined; }, dispose };
    await expect(coordination.discardTrackedReplacement(ports)).rejects.toThrow('offline');
    expect(room).toBe('old');
    await coordination.discardTrackedReplacement(ports);
    expect(dispose).toHaveBeenNthCalledWith(1, 'old');
    expect(dispose).toHaveBeenNthCalledWith(2, 'old');
    expect(room).toBeUndefined();
  });
  it('no olvida una sala nueva registrada mientras se cierra la anterior', async () => {
    let room: string | undefined = 'old';
    let finish!: () => void;
    const dispose = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = coordination.discardTrackedReplacement({ current: () => room, forget: () => { room = undefined; }, dispose });
    room = 'new';
    finish();
    await pending;
    expect(dispose).toHaveBeenCalledWith('old');
    expect(room).toBe('new');
  });
});

describe('adaptador de replacement con argumentos y métricas', () => {
  function setup() {
    const timers: Array<{ run: () => Promise<void>; delay: number }> = [];
    const events: string[] = [];
    const metrics = createRecoveryMetrics();
    const observer = createRecoveryObserver({ metrics, logger: { log: vi.fn() } });
    const state = { gameId: 'game-1', roomId: 'original-room-1', phase: 'APUESTA_4_CARTAS', ownerId: 'owner-1', checkpointVersion: 7, recovery: { phase: 'snapshot' }, deadlineMs: 121000 };
    const p = {
      now: () => 1000, getAttempt: () => 0, setAttempt: vi.fn(), resetAttempt: vi.fn(),
      schedule: (run: () => Promise<void>, delay: number) => { timers.push({ run, delay }); },
      gate: vi.fn(async () => true), expire: vi.fn(async () => {}),
      claim: vi.fn(async (_input: { gameId: string; ownerId: string }) => ({ claimed: true, fence: 1 })),
      create: vi.fn(async (_input: { recovery: Record<string, unknown>; recoveryContext: { ownerId: string; fence: number } }) => ({ roomId: 'recovered-room-2' })),
      mapping: vi.fn(async (_input: { gameId: string; originalRoomId: string; recoveredRoomId: string; ownerId: string; fence: number }) => ({ success: true })),
      dispose: vi.fn(async (_room: string) => {}), remember: vi.fn(), forget: vi.fn(),
      event: vi.fn((event: RecoveryEvent, code?: string) => {
        events.push(event);
        observer.record({ event, level: event === 'replacement_retry' ? 'warn' : 'info', gameId: state.gameId, roomId: state.roomId, phase: state.phase, errCode: code });
      }),
      alert: vi.fn(async (_input: { event: 'replacement_retry'; gameId: string; roomId: string; reason: string }) => {}),
      lease: vi.fn(),
      quarantine: vi.fn(async (_input: coordination.ReplacementQuarantine) => {}),
    };
    return { state, p, events, metrics, timers, ports: coordination.bindReplacementLifecycle(state, p) };
  }
  it('propaga identidad, argumentos, alerta y timer tras fallo transitorio antes de publicar', async () => {
    const { state, p, events, metrics, timers, ports } = setup();
    p.create.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.alert).toHaveBeenCalledWith({ event: 'replacement_retry', gameId: 'game-1', roomId: 'original-room-1', reason: 'Redis unavailable' });
    expect(events).toEqual(['replacement_retry']);
    expect(timers.map(t => t.delay)).toEqual([1000]);
    await timers[0].run();
    expect(p.claim).toHaveBeenCalledTimes(2);
    expect(p.claim).toHaveBeenCalledWith({ gameId: 'game-1', ownerId: 'owner-1' });
    expect(p.create).toHaveBeenLastCalledWith({ recovery: state.recovery, recoveryContext: { ownerId: 'owner-1', fence: 1, checkpointVersion: 7 } });
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
    expect(events).toEqual(['replacement_retry', 'replacement_created', 'replacement_published']);
    expect(metrics.snapshot()).toMatchObject({ replacement_retry_total: 1, replacement_created_total: 1, replacement_published_total: 1, roster_completed_total: 0 });
    expect(p.lease).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
  });
  it('reintenta claim ajeno y publica con el fence propio y argumentos completos', async () => {
    const { state, p, events, metrics, timers, ports } = setup();
    p.claim.mockResolvedValueOnce({ claimed: false, fence: 0 }).mockResolvedValueOnce({ claimed: true, fence: 2 });
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(timers.map(t => t.delay)).toEqual([1000]);
    await timers[0].run();
    expect(p.gate).toHaveBeenCalledOnce();
    expect(p.claim).toHaveBeenCalledTimes(2);
    expect(p.claim).toHaveBeenLastCalledWith({ gameId: 'game-1', ownerId: 'owner-1' });
    expect(p.create).toHaveBeenCalledWith({ recovery: state.recovery, recoveryContext: { ownerId: 'owner-1', fence: 2, checkpointVersion: 7 } });
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 2 });
    expect(p.lease).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 2 });
    expect(events).toEqual(['replacement_created', 'replacement_published']);
    expect(metrics.snapshot()).toMatchObject({ replacement_retry_total: 0, replacement_created_total: 1, replacement_published_total: 1, roster_completed_total: 0 });
  });
  it('crea y publica el replacement con identidad de partida y fence del claim', async () => {
    const { state, p, events, metrics, timers, ports } = setup();
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBe('recovered-room-2');
    expect(p.claim).toHaveBeenCalledWith({ gameId: 'game-1', ownerId: 'owner-1' });
    expect(p.create).toHaveBeenCalledWith({ recovery: state.recovery, recoveryContext: { ownerId: 'owner-1', fence: 1, checkpointVersion: 7 } });
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
    expect(p.lease).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
    expect(events).toEqual(['replacement_created', 'replacement_published']);
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 1, replacement_published_total: 1, replacement_retry_total: 0, roster_completed_total: 0 });
    expect(timers).toEqual([]);
  });
  it('al cerrar el gate tras crear sala, el deadline descarta sin derivar ni acreditar', async () => {
    const { state, p, events, metrics, timers, ports } = setup();
    const derive = vi.fn(async () => ({ success: true, refunds: [] }));
    const persist = vi.fn(async () => ({ success: true, status: 'cancelled_crash' }));
    let trackedRoom: string | undefined;
    p.remember.mockImplementation((room: string) => { trackedRoom = room; });
    p.gate.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const expire = () => coordination.coordinateGuardedExpiration({
      gate: p.gate,
      onBlocked: () => coordination.discardTrackedReplacement({
        current: () => trackedRoom,
        forget: () => { trackedRoom = undefined; },
        dispose: p.dispose,
      }),
      onAllowed: () => coordination.coordinateExpiration({ derive, expire: persist, review: async () => ({ success: true, status: 'manual_review' }), dispose: async () => {}, retry: () => {} }),
    });
    await expect(coordination.continueIncident('process_restart', {
      gate: p.gate, invalid: async () => {},
      deadline: () => coordination.coordinateDeadline(new Date(state.deadlineMs), 1000, {
        schedule: p.schedule, expire, review: async () => {},
      }),
      replacement: () => coordination.runReplacementLifecycle(state.deadlineMs, ports),
    })).resolves.toBe('recovered-room-2');
    expect(timers.map(t => t.delay)).toEqual([120000]);
    expect(events).toEqual(['replacement_created', 'replacement_published']);
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 1, replacement_published_total: 1, replacement_retry_total: 0, roster_completed_total: 0 });
    expect(p.dispose).not.toHaveBeenCalled();
    await timers[0].run();
    expect(p.gate).toHaveBeenCalledTimes(2);
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-2');
    expect(derive).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });
  it('conserva la referencia si falla el cierre tras rechazar un mapping', async () => {
    const { state, p, ports } = setup();
    p.mapping.mockResolvedValue({ success: false });
    p.dispose.mockRejectedValue(new Error('cierre offline'));
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.remember).toHaveBeenCalledWith('recovered-room-2');
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-2');
    expect(p.forget).not.toHaveBeenCalled();
    expect(p.quarantine).toHaveBeenCalledWith({ roomId: 'recovered-room-2', fence: 1, kind: 'cleanup_uncertain' });
  });
  it('mapping con resultado incierto: bloquea, alerta y no crea ni destruye otra sala', async () => {
    const { state, p, timers, ports } = setup();
    p.mapping.mockRejectedValue(new Error('database password=SECRET'));
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.quarantine).toHaveBeenCalledWith({ roomId: 'recovered-room-2', fence: 1, kind: 'mapping_uncertain' });
    expect(p.dispose).not.toHaveBeenCalled();
    expect(p.forget).not.toHaveBeenCalled();
    expect(p.lease).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
    expect(JSON.stringify(p.alert.mock.calls)).not.toContain('SECRET');
    expect(p.alert).toHaveBeenCalledOnce();
  });
  // Contrato del adaptador: un error de transporte lanza (incierto); success:false es rechazo confirmado.
  it('mapping con transporte fallido no demuestra rollback: conserva sala y no reintenta', async () => {
    const { state, p, timers, ports } = setup();
    p.mapping.mockRejectedValue(new Error('timeout tras commit posible'));
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.quarantine).toHaveBeenCalledWith({ roomId: 'recovered-room-2', fence: 1, kind: 'mapping_uncertain' });
    expect(p.dispose).not.toHaveBeenCalled();
    expect(p.forget).not.toHaveBeenCalled();
    expect(p.lease).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
  });
  it.each(['throw', 'error'])('claim incierto por %s no crea sala ni reintenta', async kind => {
    const { state, p, timers, ports } = setup();
    if (kind === 'throw') p.claim.mockRejectedValue(new Error('timeout'));
    else p.claim.mockResolvedValue({ claimed: false, fence: 0, error: 'timeout' } as { claimed: boolean; fence: number });
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.create).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
    expect(p.quarantine).toHaveBeenCalledWith({ kind: 'claim_uncertain' });
    expect(p.event).toHaveBeenCalledWith('replacement_retry', 'claim_uncertain');
  });
  it('claim ajeno confirmado no crea sala y reintenta sin cuarentena', async () => {
    const { state, p, timers, ports } = setup();
    p.claim.mockResolvedValue({ claimed: false, fence: 0 });
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.create).not.toHaveBeenCalled();
    expect(p.quarantine).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
  });
  it('claim positivo con error contradictorio no autoriza creación', async () => {
    const { state, p, timers, ports } = setup();
    p.claim.mockResolvedValue({ claimed: true, fence: 1, error: 'timeout' } as { claimed: boolean; fence: number });
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.quarantine).toHaveBeenCalledWith({ kind: 'claim_uncertain' });
    expect(p.create).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
  });
  it('mapping positivo con error contradictorio no autoriza publicación', async () => {
    const { state, p, ports } = setup();
    p.mapping.mockResolvedValue({ success: true, error: 'timeout' } as { success: boolean });
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.quarantine).toHaveBeenCalledWith({ kind: 'mapping_uncertain', roomId: 'recovered-room-2', fence: 1 });
    expect(p.lease).not.toHaveBeenCalled();
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('cierre fallido tras rechazo de mapping: conserva sala y remite a revisión sin nuevo replacement', async () => {
    const { state, p, timers, ports } = setup();
    p.mapping.mockResolvedValue({ success: false });
    p.dispose.mockRejectedValue(new Error('cierre offline'));
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.quarantine).toHaveBeenCalledWith({ roomId: 'recovered-room-2', fence: 1, kind: 'cleanup_uncertain' });
    expect(p.forget).not.toHaveBeenCalled();
    expect(p.lease).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
    expect(p.alert).toHaveBeenCalledOnce();
  });
  it.each(['pendiente', 'rechazada'])('programa retry aunque la alerta esté %s', async stateAlert => {
    const { state, p, timers, ports } = setup();
    p.create.mockRejectedValueOnce(new Error('creación no disponible'));
    p.alert.mockImplementation(() => stateAlert === 'pendiente' ? new Promise<void>(() => {}) : Promise.reject(new Error('alerta offline')));
    const run = coordination.runReplacementLifecycle(state.deadlineMs, ports);
    void run.catch(() => {});
    await vi.waitFor(() => expect(timers.map(timer => timer.delay)).toEqual([1000]));
    await expect(run).resolves.toBeUndefined();
    expect(p.claim).toHaveBeenCalledOnce();
    expect(p.lease).not.toHaveBeenCalled();
  });
  it('descarta la sala tras mapping rechazado antes de programar retry y no publica', async () => {
    const { state, p, timers, metrics, ports } = setup();
    p.mapping.mockResolvedValue({ success: false });
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBeUndefined();
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
    expect(p.dispose).toHaveBeenCalledWith('recovered-room-2');
    expect(p.dispose).toHaveBeenCalledBefore(p.forget);
    expect(p.forget).toHaveBeenCalledWith('recovered-room-2');
    expect(p.alert).toHaveBeenCalledWith({ event: 'replacement_retry', gameId: 'game-1', roomId: 'original-room-1', reason: 'No se pudo persistir el mapping fenced de la sala recuperada' });
    expect(timers.map(t => t.delay)).toEqual([1000]);
    expect(p.lease).not.toHaveBeenCalled();
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 1, replacement_retry_total: 1, replacement_published_total: 0 });
  });
  it('reintenta tras mapping fenced fallido y publica exclusivamente con nuevo fence', async () => {
    const { state, p, timers, metrics, ports } = setup();
    p.claim.mockResolvedValueOnce({ claimed: true, fence: 1 }).mockResolvedValueOnce({ claimed: true, fence: 2 });
    p.create.mockResolvedValueOnce({ roomId: 'stale' }).mockResolvedValueOnce({ roomId: 'current' });
    p.mapping.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.dispose).toHaveBeenCalledWith('stale');
    expect(timers.map(t => t.delay)).toEqual([1000]);
    await timers[0].run();
    expect(p.gate).toHaveBeenCalledOnce();
    expect(p.claim).toHaveBeenCalledTimes(2);
    expect(p.mapping).toHaveBeenNthCalledWith(1, { gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'stale', ownerId: 'owner-1', fence: 1 });
    expect(p.mapping).toHaveBeenNthCalledWith(2, { gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'current', ownerId: 'owner-1', fence: 2 });
    expect(p.lease).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'current', ownerId: 'owner-1', fence: 2 });
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 2, replacement_retry_total: 1, replacement_published_total: 1 });
  });
  it('con claim ajeno agenda deadline y retry sin crear ni publicar sala', async () => {
    const { state, p, events, timers, metrics, ports } = setup();
    p.claim.mockResolvedValue({ claimed: false, fence: 0 });
    await coordination.continueIncident('process_restart', {
      gate: p.gate, invalid: async () => {},
      deadline: () => coordination.coordinateDeadline(new Date(state.deadlineMs), 1000, { schedule: p.schedule, expire: p.expire, review: async () => {} }),
      replacement: () => coordination.runReplacementLifecycle(state.deadlineMs, ports),
    });
    expect(timers.map(t => t.delay)).toEqual([120000, 1000]);
    expect(p.claim).toHaveBeenCalledWith({ gameId: 'game-1', ownerId: 'owner-1' });
    expect(p.create).not.toHaveBeenCalled();
    expect(p.mapping).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 0, replacement_published_total: 0 });
  });
  it('solo sustituye mapping después del claim y conserva sus argumentos', async () => {
    const { state, p, ports, metrics } = setup();
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    expect(p.claim).toHaveBeenCalledBefore(p.create);
    expect(p.create).toHaveBeenCalledBefore(p.mapping);
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
    expect(metrics.snapshot()).toMatchObject({ replacement_created_total: 1, replacement_published_total: 1, roster_completed_total: 0 });
  });
  it('reemplaza mapping vencido únicamente con el owner y fence reclamados', async () => {
    const { state, p, ports } = setup();
    const stored = { roomId: 'lost-room', ownerId: 'old-owner', fence: 4, expired: true };
    let fence = 4;
    let owner = '';
    p.claim.mockImplementation(async input => {
      if (!stored.expired) return { claimed: false, fence: 0 };
      owner = input.ownerId;
      return { claimed: true, fence: ++fence };
    });
    p.mapping.mockImplementation(async input => {
      if (!stored.expired || input.ownerId !== owner || input.fence !== fence) return { success: false };
      Object.assign(stored, { roomId: input.recoveredRoomId, ownerId: input.ownerId, fence: input.fence, expired: false });
      return { success: true };
    });
    await expect(coordination.runReplacementLifecycle(state.deadlineMs, ports)).resolves.toBe('recovered-room-2');
    expect(p.claim).toHaveBeenCalledBefore(p.mapping);
    expect(p.mapping).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 5 });
    expect(stored).toEqual({ roomId: 'recovered-room-2', ownerId: 'owner-1', fence: 5, expired: false });
  });
  it.each(['transitorio', 'agotado'])('tras publicación coordina timers de lease con resultado %s', async mode => {
    const { state, p, ports, timers } = setup();
    const renew = vi.fn();
    if (mode === 'transitorio') renew.mockResolvedValueOnce({ renewed: false, error: 'lease ocupado' }).mockResolvedValueOnce({ renewed: true });
    else renew.mockRejectedValue(new Error('database unavailable'));
    const register = vi.fn();
    const alert = vi.fn(async (_payload: { gameId: string; roomId: string; reason: string }) => {});
    const review = vi.fn(async ({ gameId, reason }: { gameId: string; reason: string }) => {
      await alert({ gameId, roomId: state.roomId, reason });
      return { success: true, status: 'manual_review' };
    });
    const dispose = vi.fn(async () => {});
    p.lease.mockImplementation((mapping: { gameId: string; originalRoomId: string; recoveredRoomId: string; ownerId: string; fence: number }) => {
      const schedule = (delay: number, attempt: number) => {
        p.schedule(() => coordination.coordinateLeaseAttempt(attempt, leasePorts), delay);
      };
      const leasePorts = coordination.bindLeaseRenewal(mapping, { renew, schedule, register, review, dispose });
      schedule(10000, 0);
    });
    await coordination.runReplacementLifecycle(state.deadlineMs, ports);
    await timers[0].run();
    await timers[1].run();
    if (mode === 'transitorio') {
      expect(timers.map(t => t.delay)).toEqual([10000, 1000, 10000]);
      expect(renew).toHaveBeenCalledTimes(2);
      expect(review).not.toHaveBeenCalled();
    } else {
      await timers[2].run();
      await timers[3].run();
      expect(timers.map(t => t.delay)).toEqual([10000, 1000, 2000, 4000]);
      expect(register).toHaveBeenCalledWith('game-1', 'recovered-room-2');
      expect(alert).toHaveBeenCalledWith({ gameId: 'game-1', roomId: 'original-room-1', reason: 'No se pudo renovar el lease de la sala recuperada: database unavailable' });
      expect(dispose).toHaveBeenCalledOnce();
    }
    expect(renew).toHaveBeenCalledWith({ gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-2', ownerId: 'owner-1', fence: 1 });
  });
});

describe('secuencia aislada de expiración con gate', () => {
  function setup() {
    const scheduled: Array<{ run: () => Promise<void>; delay: number }> = [];
    const gate = vi.fn(async () => true);
    const dispose = vi.fn(async () => {});
    const derive = vi.fn(async () => ({ success: true, refunds: [{ userId: 'player-1', amountCents: 500000 }] }));
    const persist = vi.fn(async (_refunds: Array<{ userId: string; amountCents: number }>) => ({ success: true, status: 'cancelled_crash' }));
    const review = vi.fn(async (_reason: string) => ({ success: true, status: 'manual_review' }));
    const onAllowed = vi.fn();
    const run = async (): Promise<void> => coordination.coordinateGuardedExpiration({
      gate, onBlocked: dispose,
      onAllowed: async () => {
        onAllowed();
        await coordination.coordinateExpiration({ derive, expire: persist, review, dispose,
          retry: (delay) => { scheduled.push({ run, delay }); } });
      },
    });
    return { gate, dispose, derive, persist, review, onAllowed, scheduled, run };
  }
  it('si el gate se cierra en el deadline descarta sin derivar ni acreditar', async () => {
    const p = setup();
    p.gate.mockResolvedValue(false);
    await p.run();
    expect(p.dispose).toHaveBeenCalledOnce();
    expect(p.onAllowed).not.toHaveBeenCalled();
    expect(p.derive).not.toHaveBeenCalled();
    expect(p.persist).not.toHaveBeenCalled();
  });
  it('con gate simulado positivo persiste exactamente lo derivado y cierra la sala', async () => {
    const p = setup();
    await p.run();
    expect(p.persist).toHaveBeenCalledWith([{ userId: 'player-1', amountCents: 500000 }]);
    expect(p.dispose).toHaveBeenCalledOnce();
    expect(p.review).not.toHaveBeenCalled();
  });
  it('recomprueba gate en el retry de expiración pendiente y evita efectos financieros si se cierra', async () => {
    const p = setup();
    p.persist.mockResolvedValueOnce({ success: true, status: 'recovery_pending' });
    await p.run();
    expect(p.scheduled.map(timer => timer.delay)).toEqual([1000]);
    expect(p.dispose).not.toHaveBeenCalled();
    p.gate.mockResolvedValue(false);
    await p.scheduled[0].run();
    expect(p.gate).toHaveBeenCalledTimes(2);
    expect(p.persist).toHaveBeenCalledOnce();
    expect(p.dispose).toHaveBeenCalledOnce();
  });
  it('agenda el deadline absoluto y al vencer persiste solo importes derivados', async () => {
    const p = setup();
    const schedule = vi.fn((run: () => Promise<void>, delay: number) => { p.scheduled.push({ run, delay }); });
    await expect(coordination.coordinateDeadline(new Date(121000), 1000, {
      schedule, expire: p.run, review: async () => {},
    })).resolves.toBe(true);
    expect(p.scheduled.map(timer => timer.delay)).toEqual([120000]);
    expect(p.derive).not.toHaveBeenCalled();
    await p.scheduled[0].run();
    expect(p.gate).toHaveBeenCalledOnce();
    expect(p.persist).toHaveBeenCalledWith([{ userId: 'player-1', amountCents: 500000 }]);
    expect(p.dispose).toHaveBeenCalledOnce();
  });
  it('deadline de fase no soportada agenda expiración sin crear replacement', async () => {
    const p = setup();
    const replacement = vi.fn(async () => 'room');
    const result = await coordination.continueIncident('unsupported_phase', {
      gate: p.gate, invalid: async () => {}, replacement,
      deadline: () => coordination.coordinateDeadline(new Date(121000), 1000, {
        schedule: (run, delay) => { p.scheduled.push({ run, delay }); },
        expire: p.run, review: async () => {},
      }),
    });
    expect(result).toBeUndefined();
    expect(replacement).not.toHaveBeenCalled();
    expect(p.scheduled.map(timer => timer.delay)).toEqual([120000]);
    expect(p.persist).not.toHaveBeenCalled();
    await p.scheduled[0].run();
    expect(p.persist).toHaveBeenCalledWith([{ userId: 'player-1', amountCents: 500000 }]);
    expect(replacement).not.toHaveBeenCalled();
  });
});

describe('programación aislada de deadline', () => {
  it('en recuperación programada expira en deadline y usa solo refunds derivados con IDs estables', async () => {
    const timers: Array<{ run: () => Promise<void>; delay: number }> = [];
    const derive = vi.fn(async (_game: string) => ({ success: true, refunds: [{ userId: 'player-1', amountCents: 500000 }] }));
    const persist = vi.fn(async (_input: { gameId: string; refunds: Array<{ userId: string; amountCents: number; operationId: string }> }) => ({ success: true, status: 'cancelled_crash' }));
    const gate = vi.fn(async () => true);
    const dispose = vi.fn(async () => {});
    const expire = () => coordination.coordinateGuardedExpiration({ gate, onBlocked: dispose,
      onAllowed: () => coordination.coordinateExpiration(coordination.bindRecoveryExpiration('game-1', {
        derive, persist, review: async () => ({ success: true, status: 'manual_review' }), dispose, retry: () => {},
      })) });
    const replacement = vi.fn(async () => 'recovered-room-1');
    await expect(coordination.continueIncident('process_restart', { gate, invalid: async () => {}, replacement,
      deadline: () => coordination.coordinateDeadline(new Date(121000), 1000, {
        schedule: (run, delay) => { timers.push({ run, delay }); }, expire, review: async () => {},
      }) })).resolves.toBe('recovered-room-1');
    expect(timers.map(t => t.delay)).toEqual([120000]);
    expect(derive).not.toHaveBeenCalled();
    await timers[0].run();
    expect(gate).toHaveBeenCalledTimes(2);
    expect(derive).toHaveBeenCalledWith('game-1');
    expect(persist).toHaveBeenCalledWith({ gameId: 'game-1', refunds: [{ userId: 'player-1', amountCents: 500000, operationId: coordination.stableRecoveryRefundOperationId('game-1', 'player-1') }] });
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('fase no soportada: al deadline persiste únicamente refunds derivados con ID estable', async () => {
    const timers: Array<{ run: () => Promise<void>; delay: number }> = [];
    const derive = vi.fn(async (_game: string) => ({ success: true, refunds: [{ userId: 'player-1', amountCents: 500000 }] }));
    const persist = vi.fn(async (_input: { gameId: string; refunds: Array<{ userId: string; amountCents: number; operationId: string }> }) => ({ success: true, status: 'cancelled_crash' }));
    const dispose = vi.fn(async () => {});
    const replacement = vi.fn(async () => 'room');
    const expire = () => coordination.coordinateExpiration(coordination.bindRecoveryExpiration('game-1', {
      derive, persist, review: async () => ({ success: true, status: 'manual_review' }), dispose, retry: () => {},
    }));
    await coordination.continueIncident('unsupported_phase', {
      gate: async () => true, invalid: async () => {}, replacement,
      deadline: () => coordination.coordinateDeadline(new Date(121000), 1000, {
        schedule: (run, delay) => { timers.push({ run, delay }); }, expire, review: async () => {},
      }),
    });
    expect(timers.map(t => t.delay)).toEqual([120000]);
    expect(persist).not.toHaveBeenCalled();
    expect(replacement).not.toHaveBeenCalled();
    await timers[0].run();
    expect(derive).toHaveBeenCalledWith('game-1');
    expect(persist).toHaveBeenCalledWith({ gameId: 'game-1', refunds: [{ userId: 'player-1', amountCents: 500000, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) }] });
    const operationId = persist.mock.calls[0][0].refunds[0].operationId;
    expect(operationId).toBe(coordination.stableRecoveryRefundOperationId('game-1', 'player-1'));
    expect(operationId).not.toBe(coordination.stableRecoveryRefundOperationId('game-2', 'player-1'));
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('agenda exactamente hasta el deadline y solo expira al ejecutar el timer', async () => {
    let timer: (() => Promise<void>) | undefined;
    const expire = vi.fn(async () => {});
    const schedule = vi.fn((run: () => Promise<void>, _delay: number) => { timer = run; });
    const review = vi.fn(async () => {});
    await expect(coordination.coordinateDeadline(new Date(121000), 1000, { schedule, expire, review })).resolves.toBe(true);
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 120000);
    expect(expire).not.toHaveBeenCalled();
    if (!timer) throw new Error('timer ausente');
    await timer();
    expect(expire).toHaveBeenCalledOnce();
  });
  it('expira inmediatamente si venció y revisa si no hay deadline válido', async () => {
    const ports = { schedule: vi.fn(), expire: vi.fn(async () => {}), review: vi.fn(async () => {}) };
    await expect(coordination.coordinateDeadline(new Date(1000), 1000, ports)).resolves.toBe(false);
    expect(ports.expire).toHaveBeenCalledOnce();
    await expect(coordination.coordinateDeadline(undefined, 1000, ports)).resolves.toBe(false);
    expect(ports.review).toHaveBeenCalledOnce();
    expect(ports.schedule).not.toHaveBeenCalled();
  });
});

describe('ciclo inyectado de replacement', () => {
  function setup() {
    let now = 1000;
    let attempt = 0;
    const timers: Array<{ delay: number; run: () => Promise<void> }> = [];
    const ports = {
      now: () => now,
      getAttempt: () => attempt,
      setAttempt: (value: number) => { attempt = value; },
      resetAttempt: () => { attempt = 0; },
      schedule: (run: () => Promise<void>, delay: number) => { timers.push({ run, delay }); },
      gate: vi.fn(async () => true),
      expire: vi.fn(async () => {}),
      retryAlert: vi.fn(async (_kind: string, _error: string) => {}),
      quarantine: vi.fn(async (_input: coordination.ReplacementQuarantine) => {}),
      published: vi.fn(async (_room: string, _fence: number) => {}),
      replacement: {
        claim: vi.fn(async () => ({ claimed: true, fence: 1 })),
        create: vi.fn(async (_fence: number) => 'new-room'),
        created: vi.fn(),
        mapping: vi.fn(async (_room: string, _fence: number) => ({ success: true, error: undefined as string | undefined })),
        dispose: vi.fn(async (_room: string) => {}),
      },
    };
    return { ports, timers, setNow: (value: number) => { now = value; } };
  }
  it('reintenta creación, vuelve a comprobar el gate y publica tras mapping con fence', async () => {
    const { ports, timers } = setup();
    ports.replacement.create.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('new-room');
    await expect(coordination.runReplacementLifecycle(5000, ports)).resolves.toBeUndefined();
    expect(ports.retryAlert).toHaveBeenCalledWith('creation_retry', 'offline');
    expect(timers.map(x => x.delay)).toEqual([1000]);
    await timers[0].run();
    expect(ports.gate).toHaveBeenCalledOnce();
    expect(ports.replacement.claim).toHaveBeenCalledTimes(2);
    expect(ports.replacement.mapping).toHaveBeenCalledWith('new-room', 1);
    expect(ports.published).toHaveBeenCalledWith('new-room', 1);
  });
  it('no reintenta si el gate se cierra antes del timer', async () => {
    const { ports, timers } = setup();
    ports.replacement.claim.mockResolvedValue({ claimed: false, fence: 1 });
    await coordination.runReplacementLifecycle(5000, ports);
    ports.gate.mockResolvedValue(false);
    await timers[0].run();
    expect(ports.replacement.claim).toHaveBeenCalledOnce();
    expect(ports.published).not.toHaveBeenCalled();
  });
  it('rechaza mapping con fence vencido, descarta y publica solo tras nuevo claim', async () => {
    const { ports, timers } = setup();
    ports.replacement.claim.mockResolvedValueOnce({ claimed: true, fence: 1 }).mockResolvedValueOnce({ claimed: true, fence: 2 });
    ports.replacement.create.mockResolvedValueOnce('stale').mockResolvedValueOnce('current');
    ports.replacement.mapping.mockResolvedValueOnce({ success: false, error: 'fence vencido' }).mockResolvedValueOnce({ success: true, error: undefined });
    await coordination.runReplacementLifecycle(5000, ports);
    expect(ports.replacement.dispose).toHaveBeenCalledWith('stale');
    expect(ports.retryAlert).toHaveBeenCalledWith('mapping_retry', 'fence vencido');
    expect(ports.published).not.toHaveBeenCalled();
    expect(timers[0].delay).toBe(1000);
    await timers[0].run();
    expect(ports.gate).toHaveBeenCalledOnce();
    expect(ports.replacement.mapping).toHaveBeenLastCalledWith('current', 2);
    expect(ports.published).toHaveBeenCalledOnce();
    expect(ports.published).toHaveBeenCalledWith('current', 2);
  });
  it('reintenta claim ajeno antes de crear y propaga el nuevo fence', async () => {
    const { ports, timers } = setup();
    ports.replacement.claim.mockResolvedValueOnce({ claimed: false, fence: 1 }).mockResolvedValueOnce({ claimed: true, fence: 2 });
    await coordination.runReplacementLifecycle(5000, ports);
    expect(ports.replacement.create).not.toHaveBeenCalled();
    expect(timers[0].delay).toBe(1000);
    await timers[0].run();
    expect(ports.replacement.create).toHaveBeenCalledWith(2);
    expect(ports.replacement.mapping).toHaveBeenCalledWith('new-room', 2);
    expect(ports.published).toHaveBeenCalledWith('new-room', 2);
  });
  it('limita el timer al deadline y expira sin crear otra sala al vencer', async () => {
    const { ports, timers, setNow } = setup();
    ports.replacement.claim.mockResolvedValue({ claimed: false, fence: 1 });
    await coordination.runReplacementLifecycle(1500, ports);
    expect(timers[0].delay).toBe(500);
    setNow(1500);
    await timers[0].run();
    expect(ports.expire).toHaveBeenCalledOnce();
    expect(ports.replacement.claim).toHaveBeenCalledOnce();
  });
});

describe('continuación de incidente aislada', () => {
  it('tras incidencia reintentada con evidencia válida agenda deadline y crea replacement', async () => {
    const events: string[] = [];
    const ports = {
      gate: vi.fn(async () => { events.push('gate'); return true; }),
      invalid: vi.fn(async () => {}),
      deadline: vi.fn(async () => { events.push('deadline'); return true; }),
      replacement: vi.fn(async () => { events.push('replacement'); return 'room-new'; }),
    };
    await expect(coordination.continueIncident('process_restart', ports)).resolves.toBe('room-new');
    expect(events).toEqual(['gate', 'deadline', 'replacement']);
  });
  it('no continúa cuando el gate rechaza y no crea sala en fase no soportada', async () => {
    const ports = { gate: vi.fn(async () => false), invalid: vi.fn(async () => {}), deadline: vi.fn(async () => true), replacement: vi.fn(async () => 'room') };
    await coordination.continueIncident('process_restart', ports);
    expect(ports.deadline).not.toHaveBeenCalled();
    ports.gate.mockResolvedValue(true);
    await coordination.continueIncident('unsupported_phase', ports);
    expect(ports.deadline).toHaveBeenCalledOnce();
    expect(ports.replacement).not.toHaveBeenCalled();
  });
});

describe('limpieza diferida tras revisión', () => {
  it('el retry de revisión del lease limpia solo la sala registrada al confirmarse', async () => {
    const dispose = vi.fn(async (_game: string, _room: string) => {});
    const registry = coordination.createDeferredReviewCleanup(dispose);
    const write = vi.fn().mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true, status: 'manual_review' });
    const pending: Array<() => Promise<void>> = [];
    const review = async () => {
      const result = await write();
      await registry.confirm('game', result);
      if (!result.success) pending.push(async () => { await review(); });
      return result;
    };
    await coordination.coordinateLeaseAttempt(3, {
      renew: async () => ({ renewed: false }), schedule: vi.fn(),
      review: async () => { registry.add('game', 'room-old'); return review(); },
      dispose: vi.fn(async () => {}),
    });
    expect(dispose).not.toHaveBeenCalled();
    expect(pending).toHaveLength(1);
    await pending[0]();
    expect(dispose).toHaveBeenCalledWith('game', 'room-old');
    expect(write).toHaveBeenCalledTimes(2);
  });
  it('conserva la limpieza tras fallo y la ejecuta al confirmar manual_review', async () => {
    const dispose = vi.fn(async (_game: string, _room: string) => {});
    const registry = coordination.createDeferredReviewCleanup(dispose);
    registry.add('game', 'room-old');
    await registry.confirm('game', { success: false, status: 'manual_review' });
    expect(dispose).not.toHaveBeenCalled();
    await registry.confirm('game', { success: true, status: 'manual_review' });
    expect(dispose).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledWith('game', 'room-old');
    await registry.confirm('game', { success: true, status: 'manual_review' });
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('no descarta si el incidente confirma otro estado terminal', async () => {
    const dispose = vi.fn(async (_game: string, _room: string) => {});
    const registry = coordination.createDeferredReviewCleanup(dispose);
    registry.add('game', 'room-old');
    await registry.confirm('game', { success: true, status: 'resumed' });
    expect(dispose).not.toHaveBeenCalled();
    await registry.confirm('game', { success: true, status: 'manual_review' });
    expect(dispose).not.toHaveBeenCalled();
  });
});

describe('expiración aislada', () => {
  function ports() {
    return {
      derive: vi.fn(async () => ({ success: true, refunds: [{ userId: 'u1', amountCents: 42 }] as Array<{ userId: string; amountCents: number }> | undefined, error: undefined as string | undefined })),
      expire: vi.fn(async (_refunds: Array<{ userId: string; amountCents: number }>) => ({ success: true, status: 'cancelled_crash' as string | undefined, error: undefined as string | undefined })),
      review: vi.fn(async (_reason: string) => ({ success: true, status: 'manual_review' as string | undefined })),
      dispose: vi.fn(async () => {}), retry: vi.fn(),
    };
  }
  it('persiste importes derivados y descarta solo tras cancelación', async () => {
    const p = ports();
    await coordination.coordinateExpiration(p);
    expect(p.expire).toHaveBeenCalledWith([{ userId: 'u1', amountCents: 42 }]);
    expect(p.dispose).toHaveBeenCalledOnce();
    expect(p.review).not.toHaveBeenCalled();
  });
  it('reprograma sin descartar si el incidente aún está pendiente', async () => {
    const p = ports(); p.expire.mockResolvedValue({ success: true, status: 'recovery_pending', error: undefined });
    await coordination.coordinateExpiration(p);
    expect(p.retry).toHaveBeenCalledWith(1000);
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('conserva la sala cuando la base indica que el incidente fue reanudado', async () => {
    const p = ports(); p.expire.mockResolvedValue({ success: true, status: 'resumed', error: undefined });
    await coordination.coordinateExpiration(p);
    expect(p.expire).toHaveBeenCalledWith([{ userId: 'u1', amountCents: 42 }]);
    expect(p.retry).not.toHaveBeenCalled();
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('revisa y no descarta sin confirmación cuando falla la escritura de expiración', async () => {
    const p = ports();
    p.expire.mockResolvedValue({ success: false, status: undefined, error: 'escritura fallida' });
    p.review.mockResolvedValue({ success: false, status: undefined });
    await coordination.coordinateExpiration(p);
    expect(p.review).toHaveBeenCalledWith('escritura fallida');
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it.each(['resultado', 'excepción'])('si falla derivación por %s pide revisión y no acredita', async (kind) => {
    const p = ports();
    if (kind === 'resultado') p.derive.mockResolvedValue({ success: false, refunds: undefined, error: 'no derivable' });
    else p.derive.mockRejectedValue(new Error('no derivable'));
    await coordination.coordinateExpiration(p);
    expect(p.review).toHaveBeenCalledWith('no derivable');
    expect(p.expire).not.toHaveBeenCalled();
    expect(p.dispose).toHaveBeenCalledOnce();
  });
  it('ante excepción al persistir pide revisión y no descarta si no está confirmada', async () => {
    const p = ports(); p.expire.mockRejectedValue(new Error('offline'));
    p.review.mockResolvedValue({ success: false, status: undefined });
    await coordination.coordinateExpiration(p);
    expect(p.review).toHaveBeenCalledWith('offline');
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('no descarta si la revisión falla aunque devuelva manual_review', async () => {
    const p = ports();
    p.derive.mockResolvedValue({ success: false, refunds: undefined, error: 'ledger incompleto' });
    p.review.mockResolvedValue({ success: false, status: 'manual_review' });
    await coordination.coordinateExpiration(p);
    expect(p.review).toHaveBeenCalledOnce();
    expect(p.dispose).not.toHaveBeenCalled();
  });
});

describe('renovación aislada del lease', () => {
  it('adaptador renueva mapping fenced, reintenta y vuelve al timer normal', async () => {
    const mapping = { gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-1', ownerId: 'owner-1', fence: 7 };
    const renew = vi.fn().mockResolvedValueOnce({ renewed: false, error: 'lease ocupado' }).mockResolvedValueOnce({ renewed: true });
    const schedule = vi.fn();
    const review = vi.fn();
    const ports = coordination.bindLeaseRenewal(mapping, { renew, schedule, register: vi.fn(), review, dispose: vi.fn() });
    await coordination.coordinateLeaseAttempt(0, ports);
    expect(renew).toHaveBeenCalledWith(mapping);
    expect(schedule).toHaveBeenCalledWith(1000, 1);
    await coordination.coordinateLeaseAttempt(1, ports);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(schedule).toHaveBeenLastCalledWith(10000, 0);
    expect(review).not.toHaveBeenCalled();
  });
  it('adaptador agota retries y solicita revisión con partida y sala exactas', async () => {
    const mapping = { gameId: 'game-1', originalRoomId: 'original-room-1', recoveredRoomId: 'recovered-room-1', ownerId: 'owner-1', fence: 7 };
    const renew = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const schedule = vi.fn();
    const register = vi.fn();
    const review = vi.fn().mockResolvedValue({ success: true, status: 'manual_review' });
    const dispose = vi.fn(async () => {});
    const ports = coordination.bindLeaseRenewal(mapping, { renew, schedule, register, review, dispose });
    for (let attempt = 0; attempt < 4; attempt++) await coordination.coordinateLeaseAttempt(attempt, ports);
    expect(schedule.mock.calls).toEqual([[1000, 1], [2000, 2], [4000, 3]]);
    expect(renew).toHaveBeenCalledTimes(4);
    expect(renew).toHaveBeenLastCalledWith(mapping);
    expect(register).toHaveBeenCalledWith('game-1', 'recovered-room-1');
    expect(review).toHaveBeenCalledWith({ gameId: 'game-1', reason: 'No se pudo renovar el lease de la sala recuperada: database unavailable' });
    expect(dispose).toHaveBeenCalledOnce();
  });
  function ports() {
    return {
      renew: vi.fn(async () => ({ renewed: true, error: undefined as string | undefined })),
      schedule: vi.fn(),
      review: vi.fn(async (_reason: string) => ({ success: true, status: 'manual_review' })),
      dispose: vi.fn(async () => {}),
    };
  }
  it('reinicia reintentos y agenda renovación normal tras renovar', async () => {
    const p = ports();
    await coordination.coordinateLeaseAttempt(2, p);
    expect(p.schedule).toHaveBeenCalledWith(10_000, 0);
    expect(p.review).not.toHaveBeenCalled();
  });
  it('reintenta fallo transitorio con backoff y conserva contador', async () => {
    const p = ports();
    p.renew.mockResolvedValue({ renewed: false, error: 'offline' });
    await coordination.coordinateLeaseAttempt(1, p);
    expect(p.schedule).toHaveBeenCalledWith(2_000, 2);
    expect(p.review).not.toHaveBeenCalled();
  });
  it('tras agotar reintentos pide revisión y descarta tras confirmación', async () => {
    const p = ports();
    p.renew.mockRejectedValue(new Error('offline'));
    await coordination.coordinateLeaseAttempt(3, p);
    expect(p.review).toHaveBeenCalledWith('No se pudo renovar el lease de la sala recuperada: offline');
    expect(p.dispose).toHaveBeenCalledOnce();
    expect(p.schedule).not.toHaveBeenCalled();
  });
  it('no descarta si la revisión no se confirma', async () => {
    const p = ports();
    p.renew.mockResolvedValue({ renewed: false, error: undefined });
    p.review.mockResolvedValue({ success: false, status: 'pending' });
    await coordination.coordinateLeaseAttempt(3, p);
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it.each([
    { success: false, status: 'manual_review' },
    { success: true, status: 'resumed' },
    { success: true, status: undefined },
  ])('no descarta sin confirmación de manual_review: %j', async result => {
    const p = ports();
    p.renew.mockResolvedValue({ renewed: false, error: undefined });
    p.review.mockResolvedValue(result as { success: boolean; status: string });
    await coordination.coordinateLeaseAttempt(3, p);
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('reintenta un fallo transitorio y vuelve al intervalo normal cuando renueva', async () => {
    const p = ports();
    p.renew.mockResolvedValueOnce({ renewed: false, error: 'lease ocupado' }).mockResolvedValueOnce({ renewed: true, error: undefined });
    const scheduled: Array<{ delay: number; run: () => Promise<void> }> = [];
    p.schedule.mockImplementation((delay: number, attempts: number) => {
      scheduled.push({ delay, run: () => coordination.coordinateLeaseAttempt(attempts, p) });
    });
    await coordination.coordinateLeaseAttempt(0, p);
    expect(scheduled.map(x => x.delay)).toEqual([1000]);
    await scheduled[0].run();
    expect(p.renew).toHaveBeenCalledTimes(2);
    expect(scheduled.map(x => x.delay)).toEqual([1000, 10000]);
    expect(p.review).not.toHaveBeenCalled();
  });
  it('encadena los tres backoffs antes de revisar y descartar', async () => {
    const p = ports(); p.renew.mockRejectedValue(new Error('database unavailable'));
    const scheduled: Array<{ delay: number; run: () => Promise<void> }> = [];
    p.schedule.mockImplementation((delay: number, attempts: number) => {
      scheduled.push({ delay, run: () => coordination.coordinateLeaseAttempt(attempts, p) });
    });
    await coordination.coordinateLeaseAttempt(0, p);
    for (let i = 0; i < 3; i++) await scheduled[i].run();
    expect(scheduled.map(x => x.delay)).toEqual([1000, 2000, 4000]);
    expect(p.renew).toHaveBeenCalledTimes(4);
    expect(p.review).toHaveBeenCalledWith('No se pudo renovar el lease de la sala recuperada: database unavailable');
    expect(p.dispose).toHaveBeenCalledOnce();
  });
});

describe('secuencia aislada de replacement', () => {
  function ports() {
    const events: string[] = [];
    return {
      events,
      claim: vi.fn(async () => { events.push('claim'); return { claimed: true, fence: 7 }; }),
      create: vi.fn(async (fence: number) => { events.push(`create:${fence}`); return 'new-room'; }),
      mapping: vi.fn(async (room: string, fence: number) => { events.push(`map:${room}:${fence}`); return { success: true }; }),
      dispose: vi.fn(async (room: string) => { events.push(`dispose:${room}`); }),
      created: vi.fn((room: string) => { events.push(`created:${room}`); }),
    };
  }
  it('ejecuta claim, creación y mapping en orden con el mismo fence', async () => {
    const p = ports();
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'published', roomId: 'new-room', fence: 7 });
    expect(p.events).toEqual(['claim', 'create:7', 'created:new-room', 'map:new-room:7']);
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('no crea sala sin claim válido', async () => {
    const p = ports();
    p.claim.mockImplementation(async () => { p.events.push('claim'); return { claimed: true, fence: 0 }; });
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'claim_retry' });
    expect(p.events).toEqual(['claim']);
  });
  it('descarta la sala cuando el mapping es rechazado', async () => {
    const p = ports();
    p.mapping.mockImplementation(async (room, fence) => { p.events.push(`map:${room}:${fence}`); return { success: false }; });
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'mapping_retry', error: undefined });
    expect(p.events).toEqual(['claim', 'create:7', 'created:new-room', 'map:new-room:7', 'dispose:new-room']);
  });
  it('devuelve el error de creación sin intentar mapping', async () => {
    const p = ports();
    p.create.mockRejectedValue(new Error('sin sala'));
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'creation_retry', error: 'sin sala' });
    expect(p.mapping).not.toHaveBeenCalled();
    expect(p.dispose).not.toHaveBeenCalled();
  });
  it('reclama de nuevo tras rechazo de mapping y publica solo con el fence nuevo', async () => {
    const p = ports();
    p.claim.mockResolvedValueOnce({ claimed: true, fence: 1 }).mockResolvedValueOnce({ claimed: true, fence: 2 });
    p.create.mockResolvedValueOnce('room-stale').mockResolvedValueOnce('room-current');
    p.mapping.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'mapping_retry', error: undefined });
    expect(p.dispose).toHaveBeenCalledWith('room-stale');
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'published', roomId: 'room-current', fence: 2 });
    expect(p.mapping).toHaveBeenNthCalledWith(1, 'room-stale', 1);
    expect(p.mapping).toHaveBeenNthCalledWith(2, 'room-current', 2);
    expect(p.claim).toHaveBeenCalledTimes(2);
  });
  it('un claim ajeno no crea y un claim posterior usa su propio fence', async () => {
    const p = ports();
    p.claim.mockResolvedValueOnce({ claimed: false, fence: 1 }).mockResolvedValueOnce({ claimed: true, fence: 5 });
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'claim_retry' });
    expect(p.create).not.toHaveBeenCalled();
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'published', roomId: 'new-room', fence: 5 });
    expect(p.mapping).toHaveBeenCalledWith('new-room', 5);
  });
  it('sustituye un mapping vencido solo con el fence asignado por el claim', async () => {
    const mapping = { roomId: 'sala-anterior', fence: 4, owner: 'otro', expired: true };
    let currentFence = 4;
    let claimed = false;
    const events: string[] = [];
    const p = {
      claim: vi.fn(async () => {
        events.push('claim');
        if (!mapping.expired) return { claimed: false };
        claimed = true;
        return { claimed: true, fence: ++currentFence };
      }),
      create: vi.fn(async (fence: number) => { events.push(`create:${fence}`); return 'sala-nueva'; }),
      created: vi.fn(),
      mapping: vi.fn(async (roomId: string, fence: number) => {
        events.push(`mapping:${fence}`);
        if (!claimed || fence !== currentFence || !mapping.expired) return { success: false };
        Object.assign(mapping, { roomId, fence, owner: 'actual', expired: false });
        return { success: true };
      }),
      dispose: vi.fn(async (_roomId: string) => {}),
    };
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'published', roomId: 'sala-nueva', fence: 5 });
    expect(events).toEqual(['claim', 'create:5', 'mapping:5']);
    expect(mapping).toEqual({ roomId: 'sala-nueva', fence: 5, owner: 'actual', expired: false });
  });
  it('reintenta la creación en un nuevo claim después de un error transitorio', async () => {
    const p = ports();
    p.create.mockRejectedValueOnce(new Error('sin sala')).mockResolvedValueOnce('room-2');
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'creation_retry', error: 'sin sala' });
    expect(p.mapping).not.toHaveBeenCalled();
    await expect(coordination.coordinateReplacement(p)).resolves.toEqual({ kind: 'published', roomId: 'room-2', fence: 7 });
    expect(p.claim).toHaveBeenCalledTimes(2);
    expect(p.mapping).toHaveBeenCalledWith('room-2', 7);
  });
});

describe('coordinación pura de recovery', () => {
  it('orquesta claim, creación y publicación con el mismo fence mediante intenciones puras', () => {
    const claim = coordination.planReplacementTransition({ kind: 'claimed', claimed: true, fence: 7 });
    expect(claim).toEqual({ kind: 'create', fence: 7 });
    if (claim.kind !== 'create') throw new Error('claim inválido');
    const created = coordination.planReplacementTransition({ kind: 'created', fence: claim.fence, roomId: 'room-new' });
    expect(created).toEqual({ kind: 'map', fence: 7, roomId: 'room-new' });
    if (created.kind !== 'map') throw new Error('sala inválida');
    expect(coordination.planReplacementTransition({ kind: 'mapped', fence: created.fence, roomId: created.roomId, success: true })).toEqual({ kind: 'publish', fence: 7, roomId: 'room-new' });
  });

  it('ante claim inválido, error de creación o mapping rechazado produce intenciones de retry y limpieza', () => {
    expect(coordination.planReplacementTransition({ kind: 'claimed', claimed: true, fence: 0 })).toEqual({ kind: 'retry' });
    expect(coordination.planReplacementTransition({ kind: 'creation_failed' })).toEqual({ kind: 'retry' });
    expect(coordination.planReplacementTransition({ kind: 'mapped', fence: 9, roomId: 'room-stale', success: false })).toEqual({ kind: 'dispose_and_retry', roomId: 'room-stale' });
  });
  it('limita el retry del replacement al deadline y aumenta el backoff', () => {
    expect(coordination.decideReplacementRetry(5000, 1000, 0)).toEqual({ kind: 'retry', delayMs: 1000 });
    expect(coordination.decideReplacementRetry(5000, 1000, 2)).toEqual({ kind: 'retry', delayMs: 4000 });
    expect(coordination.decideReplacementRetry(2200, 1000, 2)).toEqual({ kind: 'retry', delayMs: 1200 });
    expect(coordination.decideReplacementRetry(1000, 1000, 0)).toEqual({ kind: 'expire' });
  });
  it('decide claims fenced y mappings sin crear salas ni mover fondos', () => {
    expect(coordination.decideClaim(true, 3)).toBe('create');
    expect(coordination.decideClaim(false, 3)).toBe('retry');
    expect(coordination.decideClaim(true, 0)).toBe('retry');
    expect(coordination.decideMapping(true)).toBe('publish');
    expect(coordination.decideMapping(false)).toBe('dispose_and_retry');
  });

  it('distingue deadline inválido, vencido y vigente', () => {
    expect(coordination.decideDeadline(undefined, 100)).toEqual({ kind: 'manual_review' });
    expect(coordination.decideDeadline(new Date(100), 100)).toEqual({ kind: 'expire' });
    expect(coordination.decideDeadline(new Date(150), 100)).toEqual({ kind: 'wait', delayMs: 50 });
  });

  it('decide renovar leases y clasifica expiraciones sin autorizar refunds', () => {
    expect(coordination.decideLease(false, 0)).toEqual({ kind: 'retry', delayMs: 1000 });
    expect(coordination.decideLease(false, 2)).toEqual({ kind: 'retry', delayMs: 4000 });
    expect(coordination.decideLease(false, 3)).toEqual({ kind: 'manual_review' });
    expect(coordination.decideLease(true, 2)).toEqual({ kind: 'renew' });
    expect(coordination.decideExpiration('recovery_pending')).toBe('retry');
    expect(coordination.decideExpiration('manual_review')).toBe('dispose');
    expect(coordination.decideExpiration('cancelled_crash')).toBe('dispose');
    expect(coordination.decideExpiration('resumed')).toBe('none');
  });
});

describe('Recuperación ante fallos de transporte',()=>{
  it('no olvida una sala pendiente si otra revisión reemplaza su registro durante el descarte',async()=>{
    const wait=Promise.withResolvers<void>();
    const dispose=vi.fn().mockReturnValueOnce(wait.promise).mockResolvedValue(undefined);
    const work=coordination.createDeferredReviewCleanup(dispose);
    const confirm=(status:string)=>work.confirm('partida',{success:true,status});
    work.add('partida','anterior');
    await confirm('recovery_pending');
    expect(dispose).not.toHaveBeenCalled();
    const pending=confirm('manual_review');
    expect(dispose).toHaveBeenCalledExactlyOnceWith('partida','anterior');
    await confirm('closed');
    work.add('partida','siguiente');
    wait.resolve();
    await pending;
    await confirm('manual_review');
    expect(dispose.mock.calls).toEqual([['partida','anterior'],['partida','siguiente']]);
    work.add('partida','cancelada');
    await confirm('cancelled_crash');
    await confirm('manual_review');
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('una sala ausente no requiere una segunda orden de descarte',async()=>{
    const dispose=vi.fn(), forget=vi.fn();
    await coordination.discardTrackedReplacement({current:()=>undefined,dispose,forget});
    expect(dispose).not.toHaveBeenCalled();
    expect(forget).not.toHaveBeenCalled();
  });

  it.each(['sin tiempo','aviso fallido'])('cierra el intento de reemplazo sin publicar por %s',async cause=>{
    const expire=vi.fn(), schedule=vi.fn(), alertFailed=vi.fn(), published=vi.fn(), quarantine=vi.fn();
    const claim=vi.fn().mockResolvedValue({claimed:true,fence:9});
    if(cause==='aviso fallido') claim.mockRejectedValueOnce('remoto');
    const create=vi.fn().mockRejectedValueOnce('permiso perdido');
    const retryAlert=vi.fn().mockRejectedValueOnce(Error('sin canal'));
    const result=await coordination.runReplacementLifecycle(1500,{
      now:vi.fn().mockReturnValueOnce(0).mockReturnValue(1500),getAttempt:()=>0,resetAttempt:vi.fn(),setAttempt:vi.fn(),
      expire,schedule,alertFailed,published,quarantine,retryAlert,gate:vi.fn(),
      replacement:{claim,create,created:vi.fn(),mapping:vi.fn(),dispose:vi.fn()},
    });
    expect(result).toBeUndefined();
    await vi.waitFor(()=>expect(alertFailed).toHaveBeenCalledOnce());
    expect(expire).toHaveBeenCalledTimes(cause==='sin tiempo'?1:0);
    expect(quarantine).toHaveBeenCalledTimes(cause==='aviso fallido'?1:0);
    if(cause==='sin tiempo') expect(retryAlert).toHaveBeenCalledWith('creation_retry','permiso perdido');
    expect(published).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });

  it('al agotarse el último intento de renovación conserva el motivo si el transporte rechaza con texto',async()=>{
    const review=vi.fn().mockResolvedValue({success:false}),dispose=vi.fn(),schedule=vi.fn();
    await coordination.coordinateLeaseAttempt(3,{renew:vi.fn().mockRejectedValue('interrumpido'),review,dispose,schedule});
    expect(review).toHaveBeenCalledWith(expect.stringContaining('interrumpido'));
    expect(dispose).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
  });

  it.each([
    ['derive','interrumpido','interrumpido'],['derive',null,'No se pudieron derivar refunds desde el ledger'],
    ['expire','sin respuesta','sin respuesta'],['expire',null,'La expiración del incidente falló'],
  ] as const)('una incidencia de %s conserva el motivo %s sin autorizar el cierre', async (step,error,reason)=>{
    const derive=vi.fn().mockResolvedValue({success:true,refunds:[{userId:'jugador',amountCents:100}]});
    const expire=vi.fn();
    const target=step==='derive'?derive:expire;
    if(error) target.mockRejectedValueOnce(error);
    else target.mockResolvedValueOnce({success:false});
    const review=vi.fn().mockResolvedValue({success:false}),dispose=vi.fn(),retry=vi.fn();
    await coordination.coordinateExpiration({derive,expire,review,dispose,retry});
    expect(review).toHaveBeenCalledExactlyOnceWith(reason);
    expect(expire).toHaveBeenCalledTimes(step==='derive'?0:1);
    expect(dispose).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
  });
});
