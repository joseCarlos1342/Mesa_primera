import { listen } from "@colyseus/tools";
// Colyseus carga el entorno. Validarlo antes de importar salas y workers.
import "./services/beta-target";
import type { Server as HTTPServer } from "http";
import type { Server as SocketIOServer } from "socket.io";
import app from "./app.config";
import { startIntegrityCron } from "./cron/integrityCheck";
import { startAntiCollusionCron } from "./cron/antiCollusion";
import { startBetaVoiceCleanup } from "./cron/beta-voice-cleanup";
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
let stopVoiceRemovals: (() => void) | undefined;
let stopNotificationDispatcher: (() => void) | null = null;
let stopBetaVoiceCleanup: (() => void) | null = null;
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
    stopBetaVoiceCleanup = startBetaVoiceCleanup();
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
async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Recibido ${signal}, iniciando apagado limpio...`);
    setDraining(true);
    crashRecoveryService.stop();
    stopVoiceRemovals?.();
    stopBetaVoiceCleanup?.();

    const forceExitTimer = setTimeout(() => {
        console.error("[shutdown] Timeout de 30s alcanzado, forzando exit(1)");
        process.exit(1);
    }, 30_000);
    forceExitTimer.unref();

    try {
        if (socketIo) {
            await new Promise<void>((resolve) => {
                socketIo!.close(() => resolve());
            });
            console.log("[shutdown] Socket.IO cerrado");
        }
        stopNotificationDispatcher?.();
        ReplayFileService.stopCleanupJob();
        if (socketHttpServer && socketHttpServer.listening) {
            await new Promise<void>((resolve) => {
                socketHttpServer!.close(() => resolve());
            });
            console.log("[shutdown] HTTP server (Socket.IO) cerrado");
        }

        await Promise.allSettled([
            ledgerWorker.close(),
            ledgerQueue.close(),
            ledgerQueueEvents.close(),
        ]);
        console.log("[shutdown] BullMQ workers/queues cerrados");
    } catch (err) {
        console.error("[shutdown] Error durante apagado:", err);
    } finally {
        clearTimeout(forceExitTimer);
        console.log(`[shutdown] Saliendo con código ${exitCode}`);
        process.exit(exitCode);
    }
}

process.on("SIGTERM", () => { void gracefulShutdown("SIGTERM"); });
process.on("SIGINT", () => { void gracefulShutdown("SIGINT"); });
installCrashProcessHandlers({
    drain: (source) => { void gracefulShutdown(source, 1); },
});
