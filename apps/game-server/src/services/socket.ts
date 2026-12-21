import { installCommunity } from "./community";
import { Server as SocketIOServer, type Namespace, type Socket } from "socket.io";
import { createServer } from "http";
import { allowedOrigin, requestBudget } from "./engine-access";
import { SupportSignals, type SupportSignal } from "./support-signals";
import { setEngineReady } from "../runtime-state";
import { SupabaseService, type SocketIdentity } from "./SupabaseService";

let notifNamespace: Namespace | null = null;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value: unknown): string | null {
    return typeof value === 'string' && UUID_PATTERN.test(value) ? value.toLowerCase() : null;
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
}

export function initializeSocketIOServer() {
    const httpServer = createServer();
    const allowHandshake = requestBudget(60);
    const io = new SocketIOServer(httpServer, {
        allowRequest: (req, callback) => callback(null, allowedOrigin(req.headers.origin) && allowHandshake(req)),
        cors: {
            origin: (origin, callback) => callback(null, allowedOrigin(origin)),
            credentials: true
        }
    });

    const community = io.of("/community");
    community.use(authenticate);
    installCommunity(community, scheduleExpiry);

    // --- Support Chat Namespace ---
    const supportNamespace = io.of("/support");

    const signals = new SupportSignals();
    supportNamespace.use(authenticate);

    supportNamespace.on("connection", (socket) => {
        if (!scheduleExpiry(socket)) return;
        const identity = socket.data.identity as SocketIdentity;
        const active = () => socket.connected && isCurrent(identity);
        const authorized = async (ticketId: string) => active()
            && await SupabaseService.canAccessSupportTicket(ticketId, identity) && active();

        if (identity.role === 'admin' && identity.aal === 'aal2') socket.join('support:admins');

        // Una salida o un reintento invalida la autorización en curso de esa consulta.
        const pendingJoins = new Map<string, symbol>();
        socket.on("support:join", async (input: unknown) => {
            const ticketId = uuid(input);
            if (!ticketId || !active() || !signals.allow(socket.request, identity.userId, 'join')) return;
            const request = Symbol();
            pendingJoins.set(ticketId, request);
            try {
                if (!await authorized(ticketId) || !active() || pendingJoins.get(ticketId) !== request) return;
                socket.join(`ticket:${ticketId}`);
            } catch {
                // La consulta puede reintentarse al recuperar la conexión.
            } finally {
                if (pendingJoins.get(ticketId) === request) pendingJoins.delete(ticketId);
            }
        });

        socket.on("support:leave", (input: unknown) => {
            const ticketId = uuid(input);
            if (!ticketId) return;
            pendingJoins.delete(ticketId);
            socket.leave(`ticket:${ticketId}`);
        });

        // El navegador aporta únicamente referencias a filas ya persistidas.
        const listen = (signal: SupportSignal) => {
            const event = 'support:' + signal;
            socket.on(event, async (data: { ticketId?: unknown; messageId?: unknown; attachmentId?: unknown }) => {
                const ticketId = uuid(data?.ticketId);
                if (!ticketId || !active()) return;
                if (signal === 'ticket-created' && identity.role !== 'player') return;
                if (signal === 'ticket-attended' && identity.role !== 'admin') return;
                const id = signal === 'message-created' ? uuid(data.messageId)
                    : signal === 'attachment-added' ? uuid(data.attachmentId) : ticketId;
                if (!id) return;

                await signals.once(socket.request, identity.userId, signal, ticketId + ':' + id, async () => {
                    if (!await authorized(ticketId)) return false;
                    const rooms = [`ticket:${ticketId}`, 'support:admins'];
                    if (signal === 'message-created') {
                        const row = await SupabaseService.getSupportMessageEvent(id, ticketId, identity);
                        if (!active() || row?.messageId !== id || row.ticketId !== ticketId) return false;
                        const { message, timestamp, from } = row;
                        deliver(supportNamespace, event, { ticketId, messageId: id, message, timestamp, from }, rooms, socket.id);
                    } else if (signal === 'attachment-added') {
                        if (!await SupabaseService.ownsSupportAttachment(id, ticketId, identity.userId) || !active()) return false;
                        deliver(supportNamespace, event, { ticketId }, [rooms[0]], socket.id);
                    } else {
                        const state = await SupabaseService.getSupportTicketEventState(ticketId);
                        if (!active() || !state) return false;
                        if (signal === 'ticket-created') {
                            if (state.status !== 'pending' || state.lastMessageFrom !== 'player') return false;
                            deliver(supportNamespace, event, { ticketId }, ['support:admins']);
                        } else if (signal === 'ticket-attended') {
                            if (state.status !== 'attended' || state.lastMessageFrom !== 'admin') return false;
                            deliver(supportNamespace, event, { ticketId }, rooms, socket.id);
                        } else {
                            if (state.status !== 'finalized' || state.closedByRole !== identity.role) return false;
                            deliver(supportNamespace, event, { ticketId, closedByRole: state.closedByRole }, rooms, socket.id);
                        }
                    }
                    return true;
                });
            });
        };

        listen('ticket-created');
        listen('message-created');
        listen('ticket-attended');
        listen('ticket-finalized');
        listen('attachment-added');
    });

    // --- Notifications Namespace ---
    notifNamespace = io.of("/notifications");
    notifNamespace.use(authenticate);
    notifNamespace.on("connection", (socket) => {
        if (!scheduleExpiry(socket)) return;

        socket.on("register", () => {
            const identity = socket.data.identity as SocketIdentity;
            if (!socket.connected || !isCurrent(identity)) return;
            socket.join(identity.userId);
        });

    });

    const PORT = process.env.SOCKET_PORT || 2568;
    httpServer.listen(PORT, () => {
        setEngineReady(true);
        console.log(`💬 Socket.IO Listening on http://0.0.0.0:${PORT}`);
    });
    
    return { io, httpServer };
}
