import { listen } from "@colyseus/tools";
import type { Server as HTTPServer } from "http";
import type { Server as SocketIOServer } from "socket.io";
import app from "./app.config";
import { startIntegrityCron } from "./cron/integrityCheck";
import { startAntiCollusionCron } from "./cron/antiCollusion";
import { initializeSocketIOServer } from "./services/socket";
import { setDraining } from "./runtime-state";
import { ledgerQueue, ledgerQueueEvents, ledgerWorker } from "./workers";
import { CrashRecoveryService } from "./services/CrashRecoveryService";
import { installCrashProcessHandlers } from "./services/CrashProcessHandlers";
import { startVoiceRemovals } from "./services/voice-removals";
import { startNotificationDispatcher } from "./services/notification-dispatcher";
import { ReplayFileService } from "./services/ReplayFileService";

// Fallback WebSocket para el runtime Node 24 con Colyseus 0.18.
if (typeof WebSocket === "undefined") {
    const WS = require("ws");
    (globalThis as any).WebSocket = WS;
}

let socketHttpServer: HTTPServer | null = null;
let socketIo: SocketIOServer | null = null;
let shuttingDown = false;
let exitCode = 0;
let stopVoiceRemovals: (() => void) | undefined;
let stopNotificationDispatcher: (() => void) | null = null;
const crashRecoveryService = new CrashRecoveryService();

listen(app, 2567).then(async () => {
    if (shuttingDown) return;
    console.log("⚔️  Listening on http://0.0.0.0:2567");

    try {
        await crashRecoveryService.start();
    } catch (error) {
        console.error("[recovery] No se pudieron recuperar partidas pendientes:", error);
    }
    if (shuttingDown) return;

    // Iniciar tareas en segundo plano (CronJobs sin costo adicional)
    startIntegrityCron();
    startAntiCollusionCron();
    stopVoiceRemovals = startVoiceRemovals();
    stopNotificationDispatcher = startNotificationDispatcher();

    // Start Socket.IO for chat and notifications
    const { io, httpServer } = initializeSocketIOServer();
    socketIo = io;
    socketHttpServer = httpServer;
});

/**
 * Apagado limpio para que el script `mesa-deploy` pueda recrear el contenedor
 * sin perder apuestas activas. El guardrail del script garantiza que no haya
 * jugadores cuando se entra aquí; igual cerramos todo de forma ordenada con
 * un timeout de 30s como red de seguridad.
 */
async function gracefulShutdown(signal: string, requestedCode = 0): Promise<void> {
    // Una caída durante el drenaje también debe llegar al supervisor.
    exitCode = Math.max(exitCode, requestedCode);
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Recibido ${signal}, iniciando apagado limpio...`);
    setDraining(true);
    const forceExitTimer = setTimeout(() => {
        console.error("[shutdown] Timeout de 30s alcanzado, forzando exit(1)");
        process.exit(1);
    }, 30_000);
    forceExitTimer.unref();

    // Un recurso averiado no puede cancelar el cierre de los demás ni
    // comunicar al supervisor que el proceso terminó correctamente.
    function failed(resource: string) {
        exitCode = 1;
        console.error(`[shutdown] Falló el cierre de ${resource}`);
    }
    async function close(resource: string, stop: () => unknown) {
        try {
            await stop();
        } catch {
            failed(resource);
        }
    }

    try {
        await close("recuperación", () => crashRecoveryService.stop());
        // false deja al proceso decidir cuándo salir. Colyseus debe esperar
        // las devoluciones de onDispose antes de cerrar los demás recursos.
        await close("salas", () => app.gracefullyShutdown(false));
        await close("voz", () => stopVoiceRemovals?.());
        const io = socketIo;
        if (io) {
            await close("Socket.IO", () => io.close(error => {
                if (error) failed("Socket.IO");
            }));
        }
        await close("notificaciones", () => stopNotificationDispatcher?.());
        await close("repeticiones", () => ReplayFileService.stopCleanupJob());
        const http = socketHttpServer;
        if (http?.listening) {
            await close("HTTP", () => new Promise<void>((resolve, reject) => {
                http.close(error => error ? reject(error) : resolve());
            }));
        }
        await Promise.all([
            close("worker del ledger", () => ledgerWorker.close()),
            close("cola del ledger", () => ledgerQueue.close()),
            close("eventos del ledger", () => ledgerQueueEvents.close()),
        ]);
    } finally {
        clearTimeout(forceExitTimer);
        console.log(`[shutdown] Saliendo con código ${exitCode}`);
        process.exit(exitCode);
    }
}

process.on("SIGTERM", () => { void gracefulShutdown("SIGTERM"); });
process.on("SIGINT", () => { void gracefulShutdown("SIGINT"); });
process.on("SIGUSR2", () => { void gracefulShutdown("SIGUSR2"); });
installCrashProcessHandlers({
    drain: (source) => { void gracefulShutdown(source, 1); },
});
