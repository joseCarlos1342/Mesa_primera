import { defineServer, defineRoom, LobbyRoom, matchMaker } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import cors from "cors";
import express from "express";
import { MesaRoom } from "./rooms/MesaRoom";
import { ReplayFileService } from "./services/ReplayFileService";
import { emitBroadcastToClients } from "./services/socket";
import { isDraining } from "./runtime-state";
import { isInternalRequest } from "./services/internal-api";
import { getRecoveryHealth, recoveryMetrics } from "./services/RecoveryObservability";
import { adminRooms } from "./services/admin-rooms";
import { createLiveKitAuthorizationHandler } from "./services/LiveKitAuthorizationService";

export default defineServer({
    // index.ts coordina en un solo lugar el cierre de salas, colas y sockets.
    gracefullyShutdown: false,
    transport: new WebSocketTransport({
        pingInterval: 5000,
        pingMaxRetries: 3,
    }),

    rooms: {
        "lobby": defineRoom(LobbyRoom),
        "mesa": defineRoom(MesaRoom, { requireRecoveryClaim: true }).enableRealtimeListing(),
    },

    express: (app) => {
        // Iniciar job de limpieza de replays antiguos (>7 días)
        ReplayFileService.startCleanupJob();

        app.use(cors({
            origin: (origin, callback) => callback(null, true),
            credentials: true
        }));
        app.use(express.json());

        app.get("/health", async (req, res) => {
            const draining = isDraining();
            let activeRooms = 0;
            let activePlayers = 0;
            let activeGames = 0;
            let roomCountersReliable = true;
            try {
                const rooms = await matchMaker.query({ name: "mesa" });
                activeRooms = rooms.length;
                for (const r of rooms) {
                    const meta: any = r.metadata || {};
                    const ap = typeof meta.activePlayers === "number"
                        ? meta.activePlayers
                        : (typeof r.clients === "number" ? r.clients : 0);
                    activePlayers += ap;
                    if (ap > 0) activeGames += 1;
                }
            } catch (err) {
                // Si matchMaker no está listo aún, devolvemos contadores en cero
                // pero no fallamos el endpoint para no romper healthchecks.
                console.warn("[/health] matchMaker.query failed:", (err as Error).message);
                roomCountersReliable = false;
            }

            res.status(draining ? 503 : 200).json({
                status: draining ? "draining" : "ok",
                version: "0.18.9",
                timestamp: new Date().toISOString(),
                draining,
                activeRooms,
                activePlayers,
                activeGames,
                roomCountersReliable,
                recovery: {
                    ...getRecoveryHealth(),
                    metrics: recoveryMetrics.snapshot(),
                },
            });
        });

        // ── Replay API: el archivo crudo solo es accesible entre servicios ──

        const requireInternalReplayAccess = (req: express.Request, res: express.Response): boolean => {
            if (isInternalRequest(req.headers["x-internal-secret"], process.env.INTERNAL_API_SECRET)) {
                return true;
            }
            res.status(403).json({ ok: false, error: "Forbidden" });
            return false;
        };

        app.get("/api/replays", (req, res) => {
            if (!requireInternalReplayAccess(req, res)) return;
            const roomId = typeof req.query.roomId === 'string' ? req.query.roomId : undefined;
            const limit = parseInt(String(req.query.limit || '100'), 10);
            const replays = ReplayFileService.list({ roomId, limit: Math.min(limit, 500) });
            res.json({ ok: true, count: replays.length, data: replays });
        });

        app.get("/api/replays/:gameId", (req, res) => {
            if (!requireInternalReplayAccess(req, res)) return;
            const replay = ReplayFileService.load(req.params.gameId);
            if (!replay) {
                res.status(404).json({ ok: false, error: "Replay not found" });
                return;
            }
            res.json({ ok: true, data: replay });
        });

        // ── Broadcast API: emit broadcast to all connected Socket.IO clients ──

        app.post("/api/internal/broadcast", (req, res) => {
            const secret = process.env.INTERNAL_API_SECRET;
            const authHeader = req.headers["x-internal-secret"];
            if (!secret || authHeader !== secret) {
                res.status(403).json({ ok: false, error: "Forbidden" });
                return;
            }

            const { broadcastId, type, title, body, createdAt } = req.body;
            if (!broadcastId || !type || !title || !body) {
                res.status(400).json({ ok: false, error: "Missing required fields" });
                return;
            }

            emitBroadcastToClients({ broadcastId, type, title, body, createdAt: createdAt || new Date().toISOString() });
            res.json({ ok: true });
        });

        app.post("/api/internal/admin/rooms", adminRooms);
        app.post("/api/internal/livekit/authorize", createLiveKitAuthorizationHandler());

        app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
            if (req.path === "/api/internal/livekit/authorize") {
                res.status(400).json({ ok: false, error: "Invalid request" });
                return;
            }
            next(err);
        });
    },
});
