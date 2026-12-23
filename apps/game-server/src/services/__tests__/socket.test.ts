import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  getSocketIdentity,
  canAccessSupportTicket,
  getSupportMessageEvent,
  getSupportTicketEventState,
} = vi.hoisted(() => ({
  getSocketIdentity: vi.fn(),
  canAccessSupportTicket: vi.fn(),
  getSupportMessageEvent: vi.fn(),
  getSupportTicketEventState: vi.fn(),
}));

vi.mock('../SupabaseService', () => ({
  SupabaseService: {
    getSocketIdentity,
    canAccessSupportTicket,
    getSupportMessageEvent,
    getSupportTicketEventState,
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
    const { emitBroadcastToClients } = await import('../socket.js');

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

    const { initializeSocketIOServer, emitBroadcastToClients } = await import('../socket.js');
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
    const { initializeSocketIOServer } = await import('../socket.js');
    initializeSocketIOServer();

    const identity = { userId: 'user-1', role: 'admin', aal: 'aal2', exp: 101 };
    getSocketIdentity.mockResolvedValue(identity);
    canAccessSupportTicket.mockResolvedValue(true);
    const ticketId = '11111111-1111-4111-8111-111111111111';
    const attendedTicketId = '22222222-2222-4222-8222-222222222222';
    const finalizedTicketId = '33333333-3333-4333-8333-333333333333';
    getSupportMessageEvent.mockResolvedValue({
      messageId: 'm1',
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
    await supportHandlers['support:message-created']({ ticketId, messageId: 'm1', message: 'forged', from: 'player', userId: 'forged-user', timestamp: 'now' });
    await supportHandlers['support:ticket-attended']({ ticketId: attendedTicketId });
    await supportHandlers['support:ticket-finalized']({ ticketId: finalizedTicketId, closedByRole: 'player' });
    await supportHandlers['support:attachment-added']({ ticketId, fileName: 'proof.png', mimeType: 'image/png' });
    expect(expiredReader.disconnect).toHaveBeenCalled();

    expect(supportSocket.join).toHaveBeenCalledWith(`ticket:${ticketId}`);
    expect(supportSocket.leave).toHaveBeenCalledWith(`ticket:${ticketId}`);
    expect(namespaces['/support'].emit).not.toHaveBeenCalledWith('support:ticket-created', expect.anything());
    expect(expiredReader.emit).not.toHaveBeenCalled();
    expect(admin.emit.mock.calls.filter(([event]) => event === 'support:message-created')).toHaveLength(1);
    expect(player.emit).toHaveBeenCalledWith('support:message-created', expect.objectContaining({ message: 'Hola' }));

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

    const { initializeSocketIOServer } = await import('../socket.js');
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

    const { initializeSocketIOServer } = await import('../socket.js');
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
describe('Permisos y entrega privada de soporte', () => {
  const ticketId = '11111111-1111-4111-8111-111111111111';
  const messageId = '22222222-2222-4222-8222-222222222222';
  const payload = { ticketId, messageId, attachmentId:messageId };
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: 100_000 });
    vi.clearAllMocks();
    canAccessSupportTicket.mockResolvedValue(true);
    getSupportTicketEventState.mockResolvedValue(null);
    getSupportMessageEvent.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.doUnmock('http');
    vi.doUnmock('socket.io');
  });

  async function server() {
    function channel() {
      return {
        use: vi.fn(), on: vi.fn(), sockets: new Map<string,unknown>(),
        adapter: { rooms:new Map<string,Set<string>>() },
      };
    }
    const support = channel();
    const notifications = channel();
    const api = { of: (name:string) => name==='/support' ? support : name==='/notifications' ? notifications : channel() };
    const setup = vi.fn();
    vi.doMock('http', () => ({createServer: () => ({ listen:vi.fn() })}));
    vi.doMock('socket.io', () => ({ Server:function Server(_http:unknown,options:unknown) { setup(options); return api; } }));
    const { initializeSocketIOServer } = await import('../socket.js');
    initializeSocketIOServer();
    function connect(role = 'player', exp = 110, namespace = support) {
      const handlers = new Map<string,(data?:unknown) => Promise<void>>();
      const client = {
        data:{identity:{userId:'cuenta',role,aal:'aal2',exp}}, connected:true,id:'origen',
        request:{headers:{},socket:{remoteAddress:'127.0.0.1'}},
        on:(name:string,handler:(data?:unknown)=>Promise<void>)=>handlers.set(name,handler),
        join:vi.fn(),leave:vi.fn(),emit:vi.fn(),disconnect:vi.fn(),
      };
      namespace.on.mock.calls.find(([name])=>name==='connection')![1](client);
      const send = (name:string, body?:unknown) => handlers.get('support:'+name)!(body);
      return {client,handlers,send};
    }
    const reader = { data:{identity:{role:'admin',aal:'aal2',exp:110}},emit:vi.fn() };
    support.sockets.set('lector',reader);
    support.adapter.rooms.set('support:admins', new Set(['inexistente','lector']));
    support.adapter.rooms.set('ticket:'+ticketId,new Set(['lector','origen']));
    return {connect,reader,support,notifications,options:setup.mock.calls[0][0]};
  }

  it('un fallo de identidad bloquea la conexión y la caducidad impide registrar nuevos handlers',async()=>{
    const {support,notifications,connect,options} = await server();
    const origin = vi.fn();
    options.cors.origin(undefined,origin);
    expect(origin).toHaveBeenCalledExactlyOnceWith(null,true);
    const next=vi.fn();
    getSocketIdentity.mockRejectedValueOnce(new Error('sin conexión'));
    const socket={handshake:{auth:{}},data:{}};
    await support.use.mock.calls[0][0](socket,next);
    expect(next).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message:'unauthorized'}));
    expect(socket.data).toEqual({});
    for(const channel of [support, notifications]){
      const {client,handlers}=connect('player',100,channel);
      expect(client.disconnect).toHaveBeenCalledTimes(1);
      expect([...handlers.keys()]).toEqual(['disconnect']);
      expect(client.join).not.toHaveBeenCalled();
    }
  });

  it('descarta eventos sin estructura, consultas inválidas y la atención iniciada por el jugador',async()=>{
    const {connect, reader} = await server();
    const {send,client}=connect();
    for(const name of ['ticket-created','message-created','ticket-attended','ticket-finalized','attachment-added']){
      await send(name,null);
      await send(name,{ticketId:'no es un identificador'});
    }
    await send('join','inexistente');
    await send('leave','inexistente');
    await send('ticket-attended',payload);
    await send('message-created',{ticketId,messageId:42});
    expect(client.join).not.toHaveBeenCalled();
    expect(client.leave).not.toHaveBeenCalled();
    expect(canAccessSupportTicket).not.toHaveBeenCalled();
    expect(reader.emit).not.toHaveBeenCalled();
  });

  it('una denegación evita cargar detalles privados y emitir señales de soporte',async()=>{
    const {connect,reader}=await server();
    const player=connect();
    const admin=connect('admin');
    canAccessSupportTicket.mockResolvedValue(false);
    for(const name of ['ticket-created','message-created','ticket-finalized','attachment-added']) await player.send(name,payload);
    await admin.send('ticket-attended',payload);
    expect(canAccessSupportTicket).toHaveBeenCalledTimes(5);
    expect(getSupportMessageEvent).not.toHaveBeenCalled();
    expect(getSupportTicketEventState).not.toHaveBeenCalled();
    expect(reader.emit).not.toHaveBeenCalled();
  });

  it('verifica el estado persistido y la identidad del actor antes de notificar cambios',async()=>{
    const {connect,reader}=await server();
    const player=connect();
    const admin=connect('admin');
    await player.send('message-created',payload);
    await player.send('ticket-finalized',payload);
    getSupportTicketEventState.mockResolvedValueOnce({status:'finalized',closedByRole:'admin'});
    await player.send('ticket-finalized',payload);
    getSupportTicketEventState.mockResolvedValueOnce({status:'attended',lastMessageFrom:'player'});
    await admin.send('ticket-attended',payload);
    expect(reader.emit).not.toHaveBeenCalled();
    getSupportTicketEventState.mockResolvedValueOnce({status:'attended',lastMessageFrom:'admin'});
    await admin.send('ticket-attended',{ticketId});
    expect(reader.emit).toHaveBeenCalledExactlyOnceWith('support:ticket-attended',{ticketId});
  });

  it('no difunde un mensaje si la sesión vence durante la consulta',async()=>{
    const {connect,reader}=await server();
    const {send}=connect();
    getSupportMessageEvent.mockImplementationOnce(async()=>{
      vi.setSystemTime(110_000);
      return {messageId,ticketId,from:'player',message:'reservado'};
    });
    await send('message-created',payload);
    expect(getSupportMessageEvent).toHaveBeenCalledTimes(1);
    expect(reader.emit).not.toHaveBeenCalled();
  });

  it.each([true,false])('la creación identifica al titular y acota los datos de vista previa (texto=%s)',async text=>{
    const {connect,reader}=await server();
    const {send}=connect();
    await send('ticket-created',{ticketId,userId:'otra',username:text?'a'.repeat(121):null,preview:text?'b'.repeat(201):5});
    expect(reader.emit).toHaveBeenCalledExactlyOnceWith('support:ticket-created',{
      ticketId,userId:'cuenta',username:text?'a'.repeat(120):'',preview:text?'b'.repeat(200):'',
    });
  });
});
