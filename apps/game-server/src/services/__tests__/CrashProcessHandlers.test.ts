import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installCrashProcessHandlers } from "../CrashProcessHandlers";

describe("installCrashProcessHandlers", () => {
  it.each([
    { scenario: 'no inicia servicios secundarios si shutdown ocurre durante recovery', early: true },
    { scenario: 'inicia y detiene el dispatcher OneSignal sin cargar VAPID', early: false },
  ])('$scenario', async ({ early }) => {
    let finishRecovery!: () => void;
    const recovery = new Promise<void>(resolve => { finishRecovery = resolve; });
    const starts = vi.fn();
    const stopDispatcher = vi.fn();
    const startDispatcher = vi.fn(() => stopDispatcher);
    const stopVoiceCleanup = vi.fn();
    const startVoiceCleanup = vi.fn(() => stopVoiceCleanup);
    const loadWebPush = vi.fn(() => ({ default: { setVapidDetails: vi.fn() } }));
    vi.doMock('web-push', loadWebPush);
    const queues: string[] = [];
    class BullResource {
      constructor(name: string) { queues.push(name); }
      on = vi.fn();
      close = vi.fn();
    }
    vi.doMock('bullmq', () => ({ Queue: BullResource, Worker: BullResource }));
    vi.doMock('../SupabaseService', () => ({ SupabaseService: {} }));
    const listeners = new Map<string, () => void>();
    const on = vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => { listeners.set(event, listener); return process; }) as typeof process.on);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.doMock('@colyseus/tools', () => ({ listen: vi.fn().mockResolvedValue(undefined) }));
    vi.doMock('../../app.config', () => ({ default: {} }));
    vi.doMock('../../cron/integrityCheck', () => ({ startIntegrityCron: starts }));
    vi.doMock('../../cron/antiCollusion', () => ({ startAntiCollusionCron: starts }));
    vi.doMock('../../cron/beta-voice-cleanup', () => ({ startBetaVoiceCleanup: startVoiceCleanup }));
    vi.doMock('../socket', async (importOriginal) => ({
      ...await importOriginal<typeof import('../socket')>(),
      initializeSocketIOServer: starts.mockReturnValue({}),
    }));
    vi.doMock('../../runtime-state', () => ({ setDraining: vi.fn() }));
    const closed = { close: vi.fn().mockResolvedValue(undefined) };
    vi.doMock('../../workers', () => ({ ledgerQueue: closed, ledgerQueueEvents: closed, ledgerWorker: closed }));
    vi.doMock('../CrashRecoveryService', () => ({ CrashRecoveryService: class { start() { return recovery; } stop() {} } }));
    vi.doMock('../CrashProcessHandlers', () => ({ installCrashProcessHandlers: vi.fn() }));
    vi.doMock('../notification-dispatcher', () => ({ startNotificationDispatcher: startDispatcher }));
    vi.doMock('../ReplayFileService', () => ({ ReplayFileService: { stopCleanupJob: vi.fn() } }));
    try {
      vi.stubEnv('MESA_BETA_TARGET', 'local');
      vi.stubEnv('SUPABASE_URL', 'http://localhost:54321');
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321');
      await import('../../index');
      await vi.waitFor(() => expect(listeners.has('SIGTERM')).toBe(true));
      if (!early) {
        finishRecovery();
        await vi.waitFor(() => expect(startDispatcher).toHaveBeenCalledTimes(1));
      }
      listeners.get('SIGTERM')!();
      if (early) finishRecovery();
      await vi.waitFor(() => expect(exit).toHaveBeenCalled());
      if (early) {
        expect(starts).not.toHaveBeenCalled();
        expect(startDispatcher).not.toHaveBeenCalled();
      }
      expect(stopDispatcher).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(startVoiceCleanup).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(stopVoiceCleanup).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(loadWebPush).not.toHaveBeenCalled();
      expect(queues).not.toContain('push-notifications');
    } finally {
      vi.unstubAllEnvs();
      on.mockRestore(); exit.mockRestore(); vi.doUnmock('@colyseus/tools'); vi.resetModules();
    }
  });
  it("alerta y drena ante una excepción no capturada sin ejecutar compensaciones", () => {
    const processEvents = new EventEmitter();
    const alertCritical = vi.fn();
    const drain = vi.fn();
    const record = vi.fn();

    installCrashProcessHandlers({
      processEvents,
      alertCritical,
      drain,
      observer: { record },
    });
    processEvents.emit("uncaughtException", new Error("database unavailable"));

    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      level: "error",
      event: "critical_process_failure",
      errCode: "uncaught_exception",
    }));
    expect(alertCritical).toHaveBeenCalledWith(expect.objectContaining({
      severity: "critical",
      category: "process_crash",
    }));
    expect(drain).toHaveBeenCalledWith("uncaughtException");
  });

  it("trata un rejection no manejado como fallo crítico", () => {
    const processEvents = new EventEmitter();
    const drain = vi.fn();
    const record = vi.fn();

    installCrashProcessHandlers({
      processEvents,
      alertCritical: vi.fn(),
      drain,
      observer: { record },
    });
    processEvents.emit("unhandledRejection", "worker failed");

    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      errCode: "unhandled_rejection",
    }));
    expect(drain).toHaveBeenCalledWith("unhandledRejection");
  });
});
