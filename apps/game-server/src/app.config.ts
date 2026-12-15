import { defineServer, defineRoom, LobbyRoom, matchMaker } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { Server, type IncomingMessage, type ServerResponse } from "node:http";
import express from "express";
import { BetaMesaRoom } from "./rooms/BetaMesaRoom";
import { ReplayFileService } from "./services/ReplayFileService";
import { emitBroadcastToClients } from "./services/socket";
import { allowedOrigin, requestBudget } from "./services/engine-access";
import { isInternalRequest } from "./services/internal-api";
import { liveness, readiness } from "./services/engine-health";
import { adminRooms } from "./services/admin-rooms";
import { createLiveKitAuthorizationHandler } from "./services/LiveKitAuthorizationService";

// Colyseus instala su propio prependListener('request') antes de Express y
// responde OPTIONS directamente. Rechazar aquí impide que llegue a cualquiera
// de los dos enrutadores, incluso para POST simples sin preflight.
class EngineHttpServer extends Server {
  private readonly operations = requestBudget(60);
  private readonly matchmaking = requestBudget(120);

  override emit(event: string, ...args: unknown[]): boolean {
    if (event === 'request') {
      const [req, res] = args as [IncomingMessage, ServerResponse];
      const budget = req.url?.startsWith('/matchmake/') ? this.matchmaking : this.operations;
      if (!allowedOrigin(req.headers.origin)) {
        res.writeHead(403).end();
        return true;
      }
      if (!budget(req)) {
        res.writeHead(429, { 'Retry-After': '60' }).end();
        return true;
      }
    }
    return super.emit(event, ...args);
  }
}

// Colyseus agrega estas cabeceras globalmente, también a las rutas de Express.
Reflect.deleteProperty(matchMaker.controller.DEFAULT_CORS_HEADERS, 'Access-Control-Allow-Origin');
matchMaker.controller.getCorsHeaders = (headers) => {
    const origin = headers.get('origin');
    const result: Record<string, string> = { Vary: 'Origin' };
    if (origin && allowedOrigin(origin)) result['Access-Control-Allow-Origin'] = origin;
    return result;
};

const allowUpgrade = requestBudget(60);

export default defineServer({
    transport: new WebSocketTransport({
        server: new EngineHttpServer(),
        verifyClient: ({ req }: { req: IncomingMessage }, accept: (ok: boolean, code?: number) => void) => {
            if (!allowedOrigin(req.headers.origin)) return accept(false, 403);
            if (!allowUpgrade(req)) return accept(false, 429);
            accept(true);
        },
        pingInterval: 5000,
        pingMaxRetries: 3,
    }),

    rooms: {
        "lobby": defineRoom(LobbyRoom),
        "mesa": defineRoom(BetaMesaRoom).enableRealtimeListing(),
    },

    express: (app) => {
        // Iniciar job de limpieza de replays antiguos (>7 días)
        ReplayFileService.startCleanupJob();

        app.use(express.json({ limit: '32kb' }));
        app.get("/live", liveness);
        app.get(["/health", "/ready"], readiness);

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
