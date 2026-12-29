import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installCrashProcessHandlers } from "../CrashProcessHandlers";

describe("installCrashProcessHandlers", () => {
  it.each([
    { scenario: 'no inicia servicios secundarios si shutdown ocurre durante recovery', early: true },
    { scenario: 'inicia y detiene el dispatcher OneSignal sin cargar VAPID', early: false },
    { scenario: 'drena una sola vez tras un fallo de recuperación y otra señal', early:false, crash:true },
    { scenario: 'una caída durante el drenaje eleva el código de salida sin cerrar dos veces', early:false, crashDuring:true },
    { scenario: 'si una cola falla igualmente cierra las demás', early:false, queueFails:true },
    { scenario: 'espera las salas al reiniciar antes de cerrar las colas y salir', early:false, waitRooms:true },
    { scenario: 'si falla el cierre de salas no interrumpe las demás limpiezas', early:false, roomsFail:true },
    { scenario: 'un error de HTTP por callback también informa del fallo', early:false, httpFails:true },
    { scenario: 'un error al cerrar Socket.IO no cancela el drenaje', early:false, ioFails:true },
    { scenario: 'una caída del transporte al apagar termina con error', early:false, closeFails:true },
    { scenario: 'si Socket.IO no cierra el plazo se agota a los treinta segundos', early:false, stuck:true },
    { scenario: 'una señal antes de escuchar cancela el arranque', early:true, beforeListen:true },
  ])('$scenario', async options => {
    const { early } = options;
    const crash = 'crash' in options;
    const beforeListen = 'beforeListen' in options;
    const stuck = 'stuck' in options;
    const closeFails = 'closeFails' in options;
    let ready!: () => void;
    const listening = new Promise<void>(resolve => {ready = resolve});
    if (!beforeListen) ready();
    const closeIo = vi.fn(async (done: (error?: Error) => void) => {
      if (stuck) return new Promise<void>(() => {});
      done('ioFails' in options ? new Error('socket bloqueado') : undefined);
    });
    const closeHttp = vi.fn((done: (error?: Error) => void) => {
      if (closeFails) throw new Error('transporte cerrado');
      done('httpFails' in options ? new Error('error en HTTP') : undefined);
    });
    let drain!: (source:string) => void;
    let finishRecovery!: () => void;
    const recovery = new Promise<void>(resolve => { finishRecovery = resolve; });
    const boot = vi.fn(() => crash ? Promise.reject(new Error('offline')) : recovery);
    const starts = vi.fn();
    const stopDispatcher = vi.fn();
    const startDispatcher = vi.fn(() => stopDispatcher);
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
    vi.doMock('@colyseus/tools', () => ({ listen: vi.fn(() => listening) }));
    const rooms = Promise.withResolvers<void>();
    const shutdownRooms = vi.fn().mockResolvedValue(undefined);
    if ('waitRooms' in options) shutdownRooms.mockReturnValueOnce(rooms.promise);
    if ('roomsFail' in options) shutdownRooms.mockRejectedValueOnce(new Error('salas pendientes'));
    vi.doMock('../../app.config', () => ({ default: { gracefullyShutdown: shutdownRooms } }));
    vi.doMock('../../cron/integrityCheck', () => ({ startIntegrityCron: starts }));
    vi.doMock('../../cron/antiCollusion', () => ({ startAntiCollusionCron: starts }));
    vi.doMock('../socket', async (importOriginal) => ({
      ...await importOriginal<typeof import('../socket.js')>(),
      initializeSocketIOServer: starts.mockReturnValue({io:{close:closeIo},httpServer:{listening:true,close:closeHttp}}),
    }));
    vi.doMock('../../runtime-state', () => ({ setDraining: vi.fn() }));
    const closed = { close: vi.fn().mockResolvedValue(undefined) };
    if ('queueFails' in options) closed.close.mockRejectedValueOnce(new Error('cola no disponible'));
    vi.doMock('../../workers', () => ({ ledgerQueue: closed, ledgerQueueEvents: closed, ledgerWorker: closed }));
    vi.doMock('../CrashRecoveryService', () => ({ CrashRecoveryService: class { start() { return boot(); } stop() {} } }));
    vi.doMock('../CrashProcessHandlers', () => ({ installCrashProcessHandlers: (opts: {drain:typeof drain}) => { drain = opts.drain; } }));
    vi.doMock('../notification-dispatcher', () => ({ startNotificationDispatcher: startDispatcher }));
    vi.doMock('../ReplayFileService', () => ({ ReplayFileService: { stopCleanupJob: vi.fn() } }));
    try {
      if (beforeListen) vi.stubGlobal('WebSocket',undefined);
      await import('../../index.js');
      if (beforeListen) expect(globalThis.WebSocket).toBeTypeOf('function');
      await vi.waitFor(() => expect(listeners.has('SIGTERM')).toBe(true));
      if (!early) {
        finishRecovery();
        await vi.waitFor(() => expect(startDispatcher).toHaveBeenCalledTimes(1));
      }
      if (stuck) vi.useFakeTimers();
      if (crash) drain('uncaughtException');
      else if ('waitRooms' in options) listeners.get('SIGUSR2')!();
      else listeners.get('SIGTERM')!();
      if ('crashDuring' in options) drain('uncaughtException');
      listeners.get('SIGINT')!();
      if (beforeListen) ready();
      if (early) finishRecovery();
      if ('waitRooms' in options) {
        await vi.waitFor(() => expect(shutdownRooms).toHaveBeenCalledExactlyOnceWith(false));
        expect(exit).not.toHaveBeenCalled();
        expect(closed.close).not.toHaveBeenCalled();
        rooms.resolve();
      }
      if (stuck) {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(exit).not.toHaveBeenCalled();
        expect(closeIo).toHaveBeenCalledTimes(1);
        expect(closeHttp).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(exit).toHaveBeenCalledExactlyOnceWith(1);
        return;
      }
      await vi.waitFor(() => expect(exit).toHaveBeenCalled());
      const failed = crash || 'crashDuring' in options || closeFails || 'queueFails' in options ||
        'httpFails' in options || 'ioFails' in options || 'roomsFail' in options;
      expect(shutdownRooms).toHaveBeenCalledExactlyOnceWith(false);
      expect(shutdownRooms).toHaveBeenCalledBefore(closed.close);
      expect(exit).toHaveBeenCalledExactlyOnceWith(failed ? 1 : 0);
      expect(boot).toHaveBeenCalledTimes(beforeListen ? 0 : 1);
      expect(closed.close).toHaveBeenCalledTimes(3);
      expect(closeIo).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(closeHttp).toHaveBeenCalledTimes(early ? 0 : 1);
      if (!early) expect(closeIo).toHaveBeenCalledBefore(closeHttp);
      if (early) {
        expect(starts).not.toHaveBeenCalled();
        expect(startDispatcher).not.toHaveBeenCalled();
      }
      expect(stopDispatcher).toHaveBeenCalledTimes(early ? 0 : 1);
      expect(loadWebPush).not.toHaveBeenCalled();
      expect(queues).not.toContain('push-notifications');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      on.mockRestore(); exit.mockRestore(); vi.doUnmock('@colyseus/tools'); vi.resetModules();
    }
  });
  it('las dependencias predeterminadas observan el fallo y activan el drenaje sin compensaciones', async () => {
    const event = new EventEmitter();
    vi.doUnmock('../CrashProcessHandlers');
    vi.resetModules();
    const { installCrashProcessHandlers: install } = await import('../CrashProcessHandlers.js');
    const { AlertService } = await import('../AlertService.js');
    const { recoveryObserver } = await import('../RecoveryObservability.js');
    const critical = vi.spyOn(AlertService,'emit').mockImplementation(() => {});
    const record = vi.spyOn(recoveryObserver,'record').mockImplementation(() => {});
    const drain = vi.fn();
    const on = vi.spyOn(process,'on').mockImplementation(((name:string, handler:()=>void) => {
      event.on(name,handler);
      return process;
    }) as typeof process.on);
    try {
      install({drain});
      event.emit('unhandledRejection',new Error('sin conexión'));
      expect(record).toHaveBeenCalledExactlyOnceWith({level:'error',event:'critical_process_failure',errCode:'unhandled_rejection'});
      expect(critical).toHaveBeenCalledWith(expect.objectContaining({category:'process_crash',message:'sin conexión'}));
      expect(drain).toHaveBeenCalledExactlyOnceWith('unhandledRejection');
    } finally {
      on.mockRestore();
      critical.mockRestore();
      record.mockRestore();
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
