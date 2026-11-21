import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installCrashProcessHandlers } from "../CrashProcessHandlers";

describe("installCrashProcessHandlers", () => {
  it('no inicia servicios secundarios si shutdown ocurre durante recovery', async () => {
    let finishRecovery!: () => void;
    const recovery = new Promise<void>(resolve => { finishRecovery = resolve; });
    const starts = vi.fn();
    const listeners = new Map<string, () => void>();
    const on = vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => { listeners.set(event, listener); return process; }) as typeof process.on);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.doMock('@colyseus/tools', () => ({ listen: vi.fn().mockResolvedValue(undefined) }));
    vi.doMock('../../app.config', () => ({ default: {} }));
    vi.doMock('../../cron/integrityCheck', () => ({ startIntegrityCron: starts }));
    vi.doMock('../../cron/antiCollusion', () => ({ startAntiCollusionCron: starts }));
    vi.doMock('../socket', () => ({ initializeSocketIOServer: starts }));
    vi.doMock('../../runtime-state', () => ({ setDraining: vi.fn() }));
    const closed = { close: vi.fn().mockResolvedValue(undefined) };
    vi.doMock('../../workers', () => ({ ledgerQueue: closed, ledgerQueueEvents: closed, ledgerWorker: closed }));
    vi.doMock('../CrashRecoveryService', () => ({ CrashRecoveryService: class { start() { return recovery; } stop() {} } }));
    vi.doMock('../CrashProcessHandlers', () => ({ installCrashProcessHandlers: vi.fn() }));
    vi.doMock('../notification-dispatcher', () => ({ startNotificationDispatcher: starts }));
    vi.doMock('../../workers/push.worker', () => ({ pushWorker: closed }));
    vi.doMock('../ReplayFileService', () => ({ ReplayFileService: { stopCleanupJob: vi.fn() } }));
    try {
      await import('../../index');
      await vi.waitFor(() => expect(listeners.has('SIGTERM')).toBe(true));
      listeners.get('SIGTERM')!();
      finishRecovery();
      await vi.waitFor(() => expect(exit).toHaveBeenCalled());
      expect(starts).not.toHaveBeenCalled();
    } finally {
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
