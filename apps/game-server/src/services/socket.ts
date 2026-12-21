import { installCommunity } from "./community";
import { Server as SocketIOServer, type Namespace, type Socket } from "socket.io";
import { createServer } from "http";
import { SupabaseService, type SocketIdentity } from "./SupabaseService";

let notifNamespace: Namespace | null = null;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isTicketId(value: unknown): value is string {
    return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isCurrent(identity: SocketIdentity | null): identity is SocketIdentity & { exp: number } {
    return !!identity && typeof identity.exp === 'number' && Number.isSafeInteger(identity.exp)
        && identity.exp * 1000 > Date.now()
        && (identity.role === 'player' || (identity.role === 'admin' && identity.aal === 'aal2'));
}

async function authenticate(socket: Socket, next: (error?: Error) => void) {
    try {
        const identity = await SupabaseService.getSocketIdentity(socket.handshake.auth?.accessToken);
        if (!isCurrent(identity)) return next(new Error("unauthorized"));
        socket.data.identity = identity;
    } catch {
        return next(new Error("unauthorized"));
    }
    next();
}

function scheduleExpiry(socket: Socket) {
    let timer: NodeJS.Timeout;
    function check() {
        const identity: SocketIdentity = socket.data.identity;
        if (!isCurrent(identity)) {
            socket.disconnect();
            return false;
        }
        const delay = Math.min(identity.exp * 1000 - Date.now(), 2_147_483_647);
        timer = setTimeout(check, delay).unref();
        return true;
    }
    socket.on('disconnect', () => clearTimeout(timer));
    return check();
}

// El event loop puede retrasar el temporizador. Validar también al entregar,
// incluso cuando el destinatario es un lector pasivo.
function deliver(namespace: Namespace, event: string, payload: unknown, rooms?: string[], exclude?: string) {
    // Un administrador puede pertenecer a la consulta y a la bandeja a la vez.
    const ids = rooms
        ? new Set(rooms.flatMap(room => [...(namespace.adapter.rooms.get(room) ?? [])]))
        : namespace.sockets.keys();
    for (const id of ids) {
        const recipient = namespace.sockets.get(id);
        if (!recipient || id === exclude) continue;
        if (isCurrent(recipient.data.identity)) recipient.emit(event, payload);
        else recipient.disconnect();
    }
}

/** Broadcast a notification to all connected clients in /notifications */
export function emitBroadcastToClients(payload: {
    broadcastId: string;
    type: string;
    title: string;
    body: string;
    createdAt: string;
}) {
    if (!notifNamespace) {
        console.warn("[Socket.IO] /notifications namespace not initialized");
        return;
    }
    deliver(notifNamespace, "notification", payload);
    console.log(`[Socket.IO] Broadcast emitted to /notifications:`, payload.broadcastId);
}

export function initializeSocketIOServer() {
    const httpServer = createServer();
    const io = new SocketIOServer(httpServer, {
        cors: {
            origin: (origin, callback) => callback(null, true),
            credentials: true
        }
    });

    const community = io.of("/community");
    community.use(authenticate);
    installCommunity(community, scheduleExpiry);

    // --- Support Chat Namespace ---
    const supportNamespace = io.of("/support");

    supportNamespace.use(authenticate);

    supportNamespace.on("connection", (socket) => {
        if (!scheduleExpiry(socket)) return;
        const identity = socket.data.identity as SocketIdentity;
        const active = () => socket.connected && isCurrent(identity);
        const authorized = async (ticketId: string) => active() && isTicketId(ticketId)
            && await SupabaseService.canAccessSupportTicket(ticketId, identity) && active();
        console.log(`[Socket.IO] New connection in /support: ${socket.id}`);

        if (identity.role === 'admin' && identity.aal === 'aal2') socket.join('support:admins');

        // Una salida o un reintento invalida la autorización en curso de esa consulta.
        const pendingJoins = new Map<string, symbol>();
        socket.on("support:join", async (ticketId: string) => {
            if (!isTicketId(ticketId)) return;
            const request = Symbol();
            pendingJoins.set(ticketId, request);
            try {
                if (!await authorized(ticketId) || !active() || pendingJoins.get(ticketId) !== request) return;
                socket.join(`ticket:${ticketId}`);
            } finally {
                if (pendingJoins.get(ticketId) === request) pendingJoins.delete(ticketId);
            }
        });

        socket.on("support:leave", (ticketId: string) => {
            if (!isTicketId(ticketId)) return;
            pendingJoins.delete(ticketId);
            socket.leave(`ticket:${ticketId}`);
        });

        // New ticket created by player — notify admins
        socket.on("support:ticket-created", async (data: {
            ticketId: string;
            username: string;
            preview: string;
        }) => {
            if (!data || typeof data !== 'object') return;
            if (identity.role !== 'player' || !isTicketId(data.ticketId)) return;
            if (!await authorized(data.ticketId) || !active()) return;
            deliver(supportNamespace, "support:ticket-created", {
                ticketId: data.ticketId,
                userId: identity.userId,
                username: typeof data.username === 'string' ? data.username.slice(0, 120) : '',
                preview: typeof data.preview === 'string' ? data.preview.slice(0, 200) : '',
            }, ['support:admins']);
        });

        // Message appended (player or admin) — broadcast to ticket room
        socket.on("support:message-created", async (data: {
            ticketId: string;
            messageId: string;
            message?: string;
            from?: "player" | "admin";
            userId?: string;
            username?: string;
            timestamp?: string;
        }) => {
            if (!data || typeof data !== 'object') return;
            if (!isTicketId(data.ticketId) || typeof data.messageId !== 'string') return;
            if (!await authorized(data.ticketId)) return;
            const event = await SupabaseService.getSupportMessageEvent(data.messageId, data.ticketId, identity);
            if (!event || !active()) return;
            deliver(supportNamespace, "support:message-created", event, [`ticket:${data.ticketId}`, 'support:admins'], socket.id);
        });

        // Ticket attended (auto-transition when admin replies)
        socket.on("support:ticket-attended", async (data: {
            ticketId: string;
        }) => {
            if (!data || typeof data !== 'object') return;
            if (identity.role !== 'admin' || !isTicketId(data.ticketId)) return;
            if (!await authorized(data.ticketId)) return;
            const state = await SupabaseService.getSupportTicketEventState(data.ticketId);
            if (!active() || state?.status !== 'attended' || state.lastMessageFrom !== 'admin') return;
            deliver(supportNamespace, "support:ticket-attended", data, [`ticket:${data.ticketId}`, 'support:admins'], socket.id);
        });

        // Ticket finalized (bilateral close)
        socket.on("support:ticket-finalized", async (data: {
            ticketId: string;
            closedByRole?: "player" | "admin";
        }) => {
            if (!data || typeof data !== 'object') return;
            if (!await authorized(data.ticketId)) return;
            const state = await SupabaseService.getSupportTicketEventState(data.ticketId);
            if (!active() || state?.status !== 'finalized' || state.closedByRole !== identity.role) return;
            const event = { ticketId: data.ticketId, closedByRole: state.closedByRole };
            deliver(supportNamespace, "support:ticket-finalized", event, [`ticket:${data.ticketId}`, 'support:admins'], socket.id);
        });

        // Attachment added
        socket.on("support:attachment-added", async (data: {
            ticketId: string;
            fileName: string;
            mimeType: string;
        }) => {
            if (!data || typeof data !== 'object') return;
            if (!await authorized(data.ticketId) || !active()) return;
            deliver(supportNamespace, "support:attachment-added", data, [`ticket:${data.ticketId}`], socket.id);
        });

    });

    // --- Notifications Namespace ---
    notifNamespace = io.of("/notifications");
    notifNamespace.use(authenticate);
    notifNamespace.on("connection", (socket) => {
        if (!scheduleExpiry(socket)) return;
        console.log(`[Socket.IO] New connection in /notifications: ${socket.id}`);

        socket.on("register", () => {
            const identity = socket.data.identity as SocketIdentity;
            if (!socket.connected || !isCurrent(identity)) return;
            socket.join(identity.userId);
            console.log(`[Socket.IO] User ${identity.userId} registered for notifications`);
        });

    });

    const PORT = process.env.SOCKET_PORT || 2568;
    httpServer.listen(PORT, () => {
        console.log(`💬 Socket.IO Listening on http://0.0.0.0:${PORT}`);
    });
    
    return { io, httpServer };
}
