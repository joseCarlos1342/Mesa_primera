import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  getSocketIdentity,
  canAccessSupportTicket,
  getSupportMessageEvent,
  getSupportTicketEventState,
  ownsSupportAttachment,
} = vi.hoisted(() => ({
  getSocketIdentity: vi.fn(),
  canAccessSupportTicket: vi.fn(),
  getSupportMessageEvent: vi.fn(),
  getSupportTicketEventState: vi.fn(),
  ownsSupportAttachment: vi.fn(),
}));

vi.mock('../SupabaseService', () => ({
  SupabaseService: {
    getSocketIdentity,
    canAccessSupportTicket,
    getSupportMessageEvent,
    getSupportTicketEventState,
    ownsSupportAttachment,
  },
}));

describe('socket service', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('warns instead of emitting broadcast before notifications namespace is initialized', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { emitBroadcastToClients } = await import('../socket');

    emitBroadcastToClients({
      broadcastId: 'broadcast-1',
      type: 'info',
      title: 'Titulo',
      body: 'Cuerpo',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(warnSpy).toHaveBeenCalledWith('[Socket.IO] /notifications namespace not initialized');
  });

  it('initializes support and notifications namespaces without opening a real port', async () => {
    const listen = vi.fn((_port: number | string, callback: () => void) => callback());
    vi.doMock('http', () => ({ createServer: vi.fn(() => ({ listen })) }));

    const namespaces: Record<string, any> = {};
    const socketServer = {
      of: vi.fn((name: string) => {
        const namespace = {
          name,
          emit: vi.fn(),
          to: vi.fn(() => ({ emit: vi.fn() })),
          use: vi.fn((middleware: (...args: any[]) => void) => {
            namespace.middlewares.push(middleware);
          }),
          on: vi.fn((event: string, handler: (...args: any[]) => void) => {
            namespace.handlers[event] = handler;
          }),
          handlers: {} as Record<string, (...args: any[]) => void>,
          middlewares: [] as Array<(...args: any[]) => void>,
        };
        namespaces[name] = namespace;
        return namespace;
      }),
    };
    vi.doMock('socket.io', () => ({
      Server: vi.fn(function Server() {
        return socketServer;
      }),
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const { initializeSocketIOServer, emitBroadcastToClients } = await import('../socket');
    const result = initializeSocketIOServer();

    expect(result.io).toBe(socketServer);
    expect(socketServer.of).toHaveBeenCalledWith('/community');
    expect(socketServer.of).toHaveBeenCalledWith('/support');
    expect(socketServer.of).toHaveBeenCalledWith('/notifications');
    expect(namespaces['/support'].use).toHaveBeenCalled();
    expect(listen).toHaveBeenCalledWith(2568, expect.any(Function));

    const reader = { data: { identity: { role: 'player', exp: 4_000_000_000 } }, emit: vi.fn() };
    namespaces['/notifications'].sockets = new Map([['reader', reader]]);
    emitBroadcastToClients({
      broadcastId: 'broadcast-1',
      type: 'info',
      title: 'Titulo',
      body: 'Cuerpo',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(reader.emit).toHaveBeenCalledWith('notification', expect.objectContaining({ broadcastId: 'broadcast-1' }));
  });

  it('wires support and notification socket event handlers', async () => {
    vi.useFakeTimers({ now: 100_000 });
    const listen = vi.fn((_port: number | string, callback: () => void) => callback());
    vi.doMock('http', () => ({ createServer: vi.fn(() => ({ listen })) }));

    const namespaces: Record<string, any> = {};
    const socketServer = {
      of: vi.fn((name: string) => {
        const namespace = {
          name,
          emit: vi.fn(),
          to: vi.fn(() => ({ emit: vi.fn() })),
          use: vi.fn((middleware: (...args: any[]) => void) => {
            namespace.middlewares.push(middleware);
          }),
          on: vi.fn((event: string, handler: (...args: any[]) => void) => {
            namespace.handlers[event] = handler;
          }),
          handlers: {} as Record<string, (...args: any[]) => void>,
          middlewares: [] as Array<(...args: any[]) => void>,
        };
        namespaces[name] = namespace;
        return namespace;
      }),
    };
    vi.doMock('socket.io', () => ({
      Server: vi.fn(function Server() {
        return socketServer;
      }),
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { initializeSocketIOServer } = await import('../socket');
    initializeSocketIOServer();

    const identity = { userId: 'user-1', role: 'admin', aal: 'aal2', exp: 101 };
    getSocketIdentity.mockResolvedValue(identity);
    canAccessSupportTicket.mockResolvedValue(true);
    const ticketId = '11111111-1111-4111-8111-111111111111';
    const attendedTicketId = '22222222-2222-4222-8222-222222222222';
    const finalizedTicketId = '33333333-3333-4333-8333-333333333333';
    getSupportMessageEvent.mockResolvedValue({
      messageId: '44444444-4444-4444-8444-444444444444',
      ticketId,
      message: 'Hola',
      timestamp: 'now',
      from: 'admin',
      userId: 'user-1',
    });
    getSupportTicketEventState.mockImplementation(async (id: string) => id === attendedTicketId
      ? { status: 'attended', closedByRole: null, lastMessageFrom: 'admin' }
      : { status: 'finalized', closedByRole: 'admin', lastMessageFrom: 'admin' });

    const next = vi.fn();
    await namespaces['/support'].middlewares[0]({ handshake: { auth: { accessToken: 'token-1' } }, data: {} }, next);
    expect(next).toHaveBeenCalledWith();

    const supportHandlers: Record<string, (...args: any[]) => void> = {};
    const supportSocket = {
      id: 'socket-1',
      request: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
      data: { identity },
      connected: true,
      disconnect: vi.fn(),
      join: vi.fn(),
      leave: vi.fn(),
      on: vi.fn((event: string, handler: (...args: any[]) => void) => {
        supportHandlers[event] = handler;
      }),
      to: vi.fn(() => ({ emit: vi.fn() })),
      broadcast: { emit: vi.fn() },
    };
    const expiredReader = { data: { identity: { ...identity, exp: 100 } }, disconnect: vi.fn(), emit: vi.fn() };
    const player = { data: { identity: { role: 'player', exp: 101 } }, disconnect: vi.fn(), emit: vi.fn() };
    const admin = { data: { identity }, disconnect: vi.fn(), emit: vi.fn() };
    namespaces['/support'].sockets = new Map<string, unknown>([['expired', expiredReader], ['player', player], ['admin', admin]]);
    namespaces['/support'].adapter = { rooms: new Map([
      ['support:admins', new Set(['expired', 'admin'])],
      [`ticket:${ticketId}`, new Set(['player', 'admin'])],
    ]) };
    namespaces['/support'].handlers.connection(supportSocket);

    await supportHandlers['support:join'](ticketId);
    await supportHandlers['support:leave'](ticketId);
    // El jugador cambia de consulta mientras la anterior espera autorización.
    let authorize!: (allowed: boolean) => void;
    canAccessSupportTicket.mockReturnValueOnce(new Promise<boolean>(resolve => { authorize = resolve; }));
    const oldJoin = supportHandlers['support:join'](finalizedTicketId);
    supportHandlers['support:leave'](finalizedTicketId);
    await supportHandlers['support:join'](ticketId);
    authorize(true);
    await oldJoin;
    expect(supportSocket.join).not.toHaveBeenCalledWith(`ticket:${finalizedTicketId}`);
    expect(supportSocket.join).toHaveBeenLastCalledWith(`ticket:${ticketId}`);
    await supportHandlers['support:ticket-created']({ ticketId, userId: 'forged-user', username: 'Ana', preview: 'Hola' });
    await supportHandlers['support:message-created']({ ticketId, messageId: '44444444-4444-4444-8444-444444444444', message: 'forged', from: 'player', userId: 'forged-user', timestamp: 'now' });
    await supportHandlers['support:ticket-attended']({ ticketId: attendedTicketId, injected: 'privado' });
    await supportHandlers['support:ticket-finalized']({ ticketId: finalizedTicketId, closedByRole: 'player' });
    ownsSupportAttachment.mockResolvedValueOnce(true);
    await supportHandlers['support:attachment-added']({ ticketId, attachmentId: attendedTicketId, fileName: 'proof.png', mimeType: 'image/png' });
    expect(expiredReader.disconnect).toHaveBeenCalled();

    expect(supportSocket.join).toHaveBeenCalledWith(`ticket:${ticketId}`);
    expect(supportSocket.leave).toHaveBeenCalledWith(`ticket:${ticketId}`);
    expect(namespaces['/support'].emit).not.toHaveBeenCalledWith('support:ticket-created', expect.anything());
    expect(expiredReader.emit).not.toHaveBeenCalled();
    expect(admin.emit.mock.calls.filter(([event]) => event === 'support:message-created')).toHaveLength(1);
    expect(player.emit).toHaveBeenCalledWith('support:message-created', {
      ticketId, messageId: '44444444-4444-4444-8444-444444444444', from: 'admin', message: 'Hola', timestamp: 'now',
    });
    expect(admin.emit).toHaveBeenCalledWith('support:ticket-attended', { ticketId: attendedTicketId });
    expect(player.emit).toHaveBeenCalledWith('support:attachment-added', { ticketId });

    const notificationHandlers: Record<string, (...args: any[]) => void> = {};
    const notificationSocket = {
      id: 'socket-2',
      data: { identity },
      connected: true,
      disconnect: vi.fn(),
      join: vi.fn(),
      on: vi.fn((event: string, handler: (...args: any[]) => void) => {
        notificationHandlers[event] = handler;
      }),
    };
    namespaces['/notifications'].handlers.connection(notificationSocket);
    notificationHandlers.register('forged-user');
    expect(notificationSocket.join).toHaveBeenCalledWith('user-1');
    const joining = supportHandlers['support:join'](attendedTicketId);
    vi.advanceTimersByTime(999);
    expect(supportSocket.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await joining;
    expect(supportSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(notificationSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(supportSocket.join).not.toHaveBeenCalledWith(`ticket:${attendedTicketId}`);
    notificationHandlers.register();
    expect(notificationSocket.join).toHaveBeenCalledTimes(1);
    supportHandlers.disconnect();
    notificationHandlers.disconnect();
  });

  it('rechaza conexiones de support sin identidad Supabase valida', async () => {
    const listen = vi.fn();
    vi.doMock('http', () => ({ createServer: vi.fn(() => ({ listen })) }));

    const namespace = {
      use: vi.fn(),
      on: vi.fn(),
      emit: vi.fn(),
    };
    vi.doMock('socket.io', () => ({
      Server: vi.fn(function Server() {
        return { of: vi.fn(() => namespace) };
      }),
    }));
    getSocketIdentity.mockResolvedValue(null);

    const { initializeSocketIOServer } = await import('../socket');
    initializeSocketIOServer();

    const next = vi.fn();
    await namespace.use.mock.calls[0][0]({ handshake: { auth: {} }, data: {} }, next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'unauthorized' }));
  });

  it('rechaza conexiones admin de support sin MFA (AAL2) y acepta jugadores AAL1', async () => {
    const listen = vi.fn();
    vi.doMock('http', () => ({ createServer: vi.fn(() => ({ listen })) }));

    const namespaces: Record<string, any> = {};
    vi.doMock('socket.io', () => ({
      Server: vi.fn(function Server() {
        return {
          of: vi.fn((name: string) => {
            const ns = { use: vi.fn(), on: vi.fn(), emit: vi.fn() };
            namespaces[name] = ns;
            return ns;
          }),
        };
      }),
    }));

    const { initializeSocketIOServer } = await import('../socket');
    initializeSocketIOServer();

    const supportAuth = namespaces['/support'].use.mock.calls[0][0];
    const notifAuth = namespaces['/notifications'].use.mock.calls[0][0];

    for (const authMiddleware of [supportAuth, notifAuth]) {
      for (const identity of [
        { userId: 'admin-1', role: 'admin', aal: 'aal1', exp: 4_000_000_000 },
        { userId: 'admin-1', role: 'admin', aal: 'aal2', exp: 1 },
        { userId: 'player-1', role: 'player', aal: 'aal1' },
        { userId: 'admin-1', role: 'admin', aal: null, exp: 4_000_000_000 },
        { userId: 'admin-1', role: 'admin', exp: 4_000_000_000 },
      ]) {
        getSocketIdentity.mockResolvedValueOnce(identity);
        const next = vi.fn();
        await authMiddleware({ handshake: { auth: { accessToken: 'tok' } }, data: {} }, next);
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'unauthorized' }));
      }

      getSocketIdentity.mockResolvedValueOnce({ userId: 'player-1', role: 'player', aal: 'aal1', exp: 4_000_000_000 });
      const playerNext = vi.fn();
      await authMiddleware({ handshake: { auth: { accessToken: 'tok-p' } }, data: {} }, playerNext);
      expect(playerNext).toHaveBeenCalledWith();
    }
  });
});

describe('cuota de señales de soporte en Beta 1', () => {
  const ticketId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const messageId = 'bbbbbbbb-1111-4111-8111-111111111111';
  const emit = vi.fn();
  type Handler = (input: unknown) => Promise<void>;
  let connect: (id: string) => Record<string, Handler>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers({ now: 100_000 });
    canAccessSupportTicket.mockResolvedValue(true);
    getSupportTicketEventState.mockResolvedValue({ status: 'pending', lastMessageFrom: 'player' });
    getSupportMessageEvent.mockResolvedValue({ ticketId, messageId, from: 'player', message: 'Texto real', timestamp: 'now' });
    const receiver = { data: { identity: { role: 'admin', aal: 'aal2', exp: 900 } }, emit };
    const on = vi.fn();
    const support = {
      use: vi.fn(), on,
      sockets: new Map([['destino', receiver]]),
      adapter: { rooms: new Map([['support:admins', new Set(['destino'])], ['ticket:' + ticketId, new Set(['destino'])]]) },
    };
    vi.doMock('http', () => ({ createServer: () => ({ listen: vi.fn() }) }));
    vi.doMock('socket.io', () => ({
      Server: class {
        of(name: string) { return name === '/support' ? support : { use: vi.fn(), on: vi.fn() }; }
      },
    }));
    const { initializeSocketIOServer } = await import('../socket');
    initializeSocketIOServer();
    connect = (userId: string) => {
      const handlers: Record<string, Handler> = {};
      on.mock.calls[0][1]({
        id: 'emisor', connected: true, join: vi.fn(), leave: vi.fn(),
        request: { headers: {}, socket: { remoteAddress: '192.0.2.7' } },
        data: { identity: { userId, role: 'player', exp: 900 } },
        on: (name: string, handler: Handler) => { handlers[name] = handler; },
      });
      return handlers;
    };
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('deduplica antes de ir a la base, incluso entre sockets y con UUID en mayúsculas', async () => {
    const send = connect('a')['support:message-created'];
    const other = connect('a')['support:message-created'];
    await Promise.all(Array.from({ length: 50 }, () => send({ ticketId, messageId })));
    await other({ ticketId, messageId: messageId.toUpperCase() });
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(1);
    expect(getSupportMessageEvent).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('permite reintentar un aviso sin confirmar y descarta ids inválidos', async () => {
    const send = connect('a')['support:message-created'];
    await send({ ticketId, messageId: 'inválido' });
    expect(canAccessSupportTicket).not.toHaveBeenCalled();
    getSupportMessageEvent.mockRejectedValueOnce(new Error('error privado')).mockResolvedValueOnce(null);
    await send({ ticketId, messageId });
    await send({ ticketId, messageId });
    expect(emit).not.toHaveBeenCalled();
    await connect('a')['support:message-created']({ ticketId, messageId });
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('limita las consultas por actor y operación durante un minuto sin bloquear la salida', async () => {
    for (let n = 0; n < 40; n++) {
      const h = connect('a');
      await h['support:join'](ticketId);
      await h['support:leave'](ticketId);
    }
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(30);
    await connect('b')['support:join'](ticketId);
    await connect('a')['support:ticket-created']({ ticketId, username: 'inventado', preview: 'privado' });
    expect(emit).toHaveBeenCalledWith('support:ticket-created', { ticketId });
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(32);
    vi.advanceTimersByTime(60_000);
    await connect('a')['support:join'](ticketId);
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(33);
  });

  it('comparte el límite por IP entre varias cuentas y lo renueva al cambiar de minuto', async () => {
    for (let i = 0; i < 11; i++) {
      const join = connect('usuario-' + i)['support:join'];
      for (let n = 0; n < 30; n++) await join(ticketId);
    }
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(300);
    vi.advanceTimersByTime(60_000);
    await connect('usuario-1')['support:join'](ticketId);
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(301);
  });

  it('confirma el adjunto y su autor y evita duplicar la descarga al reintentar', async () => {
    ownsSupportAttachment.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const send = connect('a')['support:attachment-added'];
    const event = { ticketId, attachmentId: messageId, storagePath: 'privada' };
    await send(event);
    expect(emit).not.toHaveBeenCalled();
    await send(event);
    await send(event);
    expect(ownsSupportAttachment).toHaveBeenCalledWith(messageId, ticketId, 'a');
    expect(emit).toHaveBeenCalledExactlyOnceWith('support:attachment-added', { ticketId });
  });
});
