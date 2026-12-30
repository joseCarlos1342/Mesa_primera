import { Client as GameClient } from '@colyseus/sdk';
import { EventEmitter, once } from 'node:events';
import { request } from 'node:http';
import { redis } from '../services/redis';
import { initializeSocketIOServer } from '../services/socket';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchMaker, type Client } from 'colyseus';
import app from '../app.config';
import { hasBetaSeat, trackBetaSeat } from '../rooms/core/TableSeats';
import { cancelPendingPlayerReconnection } from '../rooms/core/ConnectionManager';
import { BetaMesaRoom } from '../rooms/BetaMesaRoom';
import type { MesaRoom } from '../rooms/MesaRoom';
import { recoveryPermit } from '../services/RecoveryPolicy';
import { SupabaseService } from '../services/SupabaseService';
import { setDraining, setEngineReady } from '../runtime-state';
import { markRecoveryDegraded, resetRecoveryHealth } from '../services/RecoveryObservability';

vi.mock('../services/SupabaseService', () => ({
  SupabaseService: {
    validateSupervisionToken: vi.fn(async () => ({valid:true,adminId:'admin'})),
    validateRecoveryIdentity: vi.fn(async () => true),
    getVerifiedPlayerDevice: vi.fn(async () => 'actual'),
    getPlayerDevices: vi.fn(async () => new Map([['jugador', 'actual']])),
    checkTableAccess: vi.fn(async () => ({ blocked: false })),
    canJoinBeta: vi.fn(async () => true),
    trackingRoom: vi.fn(async () => ({ table: 'M-1', room: 'SAL-1' })),
    getBetaTable: vi.fn(async (name: string) => catalogRow(name)),
    getRecoveryTable: vi.fn(async () => catalogRow('Mesa 1')),
    getWalletSnapshot: vi.fn(async () => ({ balanceCents: 1000, cursor: 1 })),
    recoverBetaSeat: vi.fn(async () => true),
    releaseTableSeats: vi.fn(async () => true),
  },
}));
vi.mock('../services/redis', () => ({
  redis: { get: vi.fn() },
  createRedisSubscriber: () => Object.assign(new EventEmitter(), {
    subscribe: vi.fn(async () => {}), unsubscribe: vi.fn(async () => {}), disconnect: vi.fn(),
  }),
}));
vi.mock('../services/ReplayFileService', () => ({
  ReplayFileService: { startCleanupJob: vi.fn(), list: vi.fn(() => []) },
}));

const version = 'af'.repeat(20);
const origin = 'https://primerariveradalos4ases.com';
const options = { tableName: 'Mesa 1', userId: 'jugador', accessToken: 'prueba' };
function catalogRow(name: string) {
  return {
    id: '00000000-0000-4000-8000-00000000000' + name.slice(-1),
    name, is_active: true, game_type: 'primera_28', table_category: 'custom',
    max_players: 4, min_entry_cents: 6_000_000, min_pique_cents: 1_000_000, disabled_chips: [200_000],
  };
}
let base: string;
beforeAll(async () => {
  await app.listen(0, '127.0.0.1');
  base = 'http://127.0.0.1:' + (app.transport.server!.address() as AddressInfo).port;
});
beforeEach(() => {
  setEngineReady(true);
  vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo');
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('MESA_BETA_WEB_ORIGIN', origin);
  vi.stubEnv('MESA_ENGINE_VERSION', version);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'actual']]));
  vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValue('actual');
  vi.unstubAllEnvs();
  resetRecoveryHealth();
  setDraining(false);
  for (const room of await matchMaker.query({ name: 'mesa' })) await matchMaker.getLocalRoomById(room.roomId)?.disconnect();
});
afterAll(() => app.gracefullyShutdown(false));

describe('admisión por la sala registrada en el motor', () => {
  it('impone el dispositivo autenticado al entrar y no admite una sesión sustituida', async () => {
    const created = await matchMaker.createRoom('mesa', options);
    const room = matchMaker.getLocalRoomById(created.roomId) as MesaRoom;
    const client = { sessionId: 's' } as Client;
    const input = { ...options, deviceId: 'inventado' };
    await room.onAuth(client, input);
    expect(input.deviceId).toBe('actual');
    vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValueOnce(null);
    await expect(room.onAuth(client, input)).rejects.toThrow();
    expect(await room.onAuth(client, { spectator: true })).toBe(true);
  });

  it('toma la capacidad y los montos exclusivamente del catálogo activo', async () => {
    const created = await matchMaker.createRoom('mesa', {
      ...options, maxPlayers: 7, minEntry: 1, minPique: 1, disabledChips: [], isCustom: false,
    });
    const room = matchMaker.getLocalRoomById(created.roomId) as MesaRoom;
    expect(room.references).toMatchObject({ table: 'M-1', room: 'SAL-1' });
    expect(room.maxClients).toBe(5); // Cuatro plazas y un transporte para reingresar.
    expect(room.state.maxPlayers).toBe(4);
    expect(room.state.minPique).toBe(1_000_000);
    expect(room.metadata).toMatchObject({
      tableName: 'Mesa 1', maxPlayers: 4, minEntry: 6_000_000, minPique: 1_000_000, disabledChips: [200_000], isCustom: true,
    });
  });

  it('rechaza espectadores, suplantación, campaña inactiva y recuperación recibida por la red', async () => {
    for (const patch of [{ spectator: true }, { userId: '' }, { tableName: '  ' }, { recoveryContext: {} }, { recovery: {} }]) {
      await expect(matchMaker.createRoom('mesa', { ...options, ...patch })).rejects.toThrow();
    }
    vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValueOnce(null);
    await expect(matchMaker.createRoom('mesa', options)).rejects.toThrow();
    vi.mocked(SupabaseService.canJoinBeta).mockResolvedValueOnce(false);
    await expect(matchMaker.createRoom('mesa', options)).rejects.toThrow();
    expect(SupabaseService.getBetaTable).not.toHaveBeenCalled();
  });

  it.each([
    null, { is_active: false }, { name: 'Mesa 3' }, { game_type: 'otro' }, { table_category: 'otra' },
    { max_players: 2 }, { max_players: 8 }, { max_players: 3.5 }, { min_entry_cents: '2000000' },
    { min_pique_cents: 0 }, { min_entry_cents: 500_000 }, { min_entry_cents: 6_000_001 },
    { min_pique_cents: 10_100_000, min_entry_cents: 11_000_000 }, { disabled_chips: [0] },
    { disabled_chips: [100_000, 100_000] }, { disabled_chips: [100_000, 200_000, 500_000, 1e6, 2e6, 5e6] },
    { table_category: 'common' },
    { table_category: 'common', min_entry_cents:5_000_000 },
    { table_category: 'common', min_entry_cents:5_000_000, min_pique_cents:500_000 },
  ])('rechaza configuración ausente o inválida %#', async patch => {
    vi.mocked(SupabaseService.getBetaTable).mockResolvedValueOnce(patch && { ...catalogRow('Mesa 1'), ...patch });
    await expect(matchMaker.createRoom('mesa', options)).rejects.toThrow(/mesa/i);
    expect(await matchMaker.query({ name: 'mesa' })).toHaveLength(0);
  });

  it.each(['catálogo', 'referencias'])('el parche anterior al alta espera la consulta de %s', async stage => {
    expect.assertions(5);
    const create = vi.spyOn(BetaMesaRoom.prototype, 'onCreate');
    const patchDuringLookup = () => {
      const opening = create.mock.contexts[0] as BetaMesaRoom;
      expect(opening.broadcastPatch()).toBe(false);
      expect(opening.state).toBeUndefined();
    };
    if (stage === 'catálogo') {
      vi.mocked(SupabaseService.getBetaTable).mockImplementationOnce(async name => {
        patchDuringLookup();
        return catalogRow(name);
      });
    } else {
      vi.mocked(SupabaseService.trackingRoom).mockImplementationOnce(async () => {
        patchDuringLookup();
        return { table: 'M-1', room: 'SAL-1', game: undefined };
      });
    }
    try {
      const created = await matchMaker.createRoom('mesa', options);
      const room = matchMaker.getLocalRoomById(created.roomId) as BetaMesaRoom;
      expect(room).toBe(create.mock.contexts[0]);
      expect(room.state.phase).toBe('LOBBY');
      expect(room.state.maxPlayers).toBe(4);
    } finally {
      create.mockRestore();
    }
  });

  it('una mesa común admite la entrada, el pique y las fichas del catálogo', async () => {
    vi.mocked(SupabaseService.getBetaTable).mockResolvedValueOnce({
      ...catalogRow('Mesa 1'), table_category:'common',min_entry_cents:5_000_000,min_pique_cents:500_000,disabled_chips:[],
    });
    const created = await matchMaker.createRoom('mesa',options);
    const room = matchMaker.getLocalRoomById(created.roomId) as BetaMesaRoom;
    expect(room.state.minPique).toBe(500_000);
    expect(room.metadata).toMatchObject({minEntry:5_000_000,isCustom:false,disabledChips:[]});
    expect(hasBetaSeat(room,options.userId)).toBe(false);
    trackBetaSeat(room, options.userId,'reserva');
    expect(hasBetaSeat(room,options.userId)).toBe(true);
    expect(hasBetaSeat(room,'otro')).toBe(false);
  });

  it.each(['catálogo','referencias'])('no reabre una sala que se descartó mientras esperaba %s',async stage => {
    const room = new BetaMesaRoom();
    room.roomId = 'pendiente';
    if (stage === 'catálogo') {
      vi.mocked(SupabaseService.getBetaTable).mockImplementationOnce(async name => {
        await room.onDispose();
        return catalogRow(name);
      });
    } else {
      vi.mocked(SupabaseService.trackingRoom).mockImplementationOnce(async () => {
        await room.onDispose();
        return {table:'t',room:'r',game:undefined};
      });
    }
    await expect(room.onCreate(options)).rejects.toThrow('Mesa no disponible');
    const created = await matchMaker.createRoom('mesa',options);
    expect(matchMaker.getLocalRoomById(created.roomId)).toBeDefined();
  });

  it('reserva la admisión simultánea por identidad y mantiene al supervisor sin asiento', async () => {
    const created = await matchMaker.createRoom('mesa',options);
    const room = matchMaker.getLocalRoomById(created.roomId) as BetaMesaRoom;
    const player = { sessionId:'p1',send:vi.fn(),leave:vi.fn() } as unknown as Client;
    const admin = { sessionId:'admin',send:vi.fn() } as unknown as Client;
    await expect(room.onAuth(player,{})).rejects.toThrow('Identidad');
    room.recoveryLocked = true;
    room.recoveryRosterUserIds = ['original'];
    await expect(room.onAuth(player,options)).rejects.toThrow('Identidad');
    room.recoveryLocked = false;
    await expect(room.onJoin(player,{userId:''})).rejects.toThrow('Ingreso');
    const gate = Promise.withResolvers<boolean>();
    vi.mocked(SupabaseService.canJoinBeta).mockReturnValueOnce(gate.promise);
    const pending = room.onJoin(player,{...options,deviceId:'actual',chips:8_000_000});
    await expect(room.onJoin(admin,options)).rejects.toThrow('Ingreso');
    gate.resolve(true);
    await pending;
    await room.onJoin(admin,{spectator:true,supervisionToken:'test'});
    expect(room.state.players.size).toBe(1);
    expect(room.spectators.has('admin')).toBe(true);
    expect(admin.send).toHaveBeenCalledWith('spectator:joined',{roomId:room.roomId});
    expect(admin.send).not.toHaveBeenCalledWith('private-cards',expect.anything());
  });

  it('da prioridad a recuperaciones internas durante el arranque y libera el cupo de las fallidas', async () => {
    setEngineReady(false);
    await expect(matchMaker.createRoom('mesa', options)).rejects.toThrow(/mesa/i);
    const recovery = { currentGameId: 'partida' };
    await expect(matchMaker.createRoom('mesa', { ...options, recovery, recoveryPermit: 'falso' })).rejects.toThrow();
    expect(SupabaseService.getRecoveryTable).not.toHaveBeenCalled();
    await expect(matchMaker.createRoom('mesa', { recovery, recoveryPermit })).rejects.toThrow(/snapshot/i);
    expect(SupabaseService.getRecoveryTable).toHaveBeenCalledWith('partida');
    setEngineReady(true);
    await expect(matchMaker.createRoom('mesa', options)).resolves.toMatchObject({ name: 'mesa' });
  });

  it('reserva cinco plazas concurrentes, evita duplicados y libera al cerrar', async () => {
    const create = (n: number) => matchMaker.createRoom('mesa', { ...options, tableName: 'Mesa ' + n });
    const [first, duplicate] = await Promise.allSettled([create(1), create(1)]);
    expect(first.status).toBe('fulfilled');
    expect(duplicate.status).toBe('rejected');
    const results = await Promise.allSettled([2, 3, 4, 5, 6].map(create));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(4);
    await expect(create(7)).rejects.toThrow(/capacidad completa/i);
    if (first.status === 'fulfilled') await matchMaker.getLocalRoomById(first.value.roomId)?.disconnect();
    await expect(create(7)).resolves.toMatchObject({ name: 'mesa' });
  });
});

describe('frontera HTTP y Colyseus', () => {
  it.each(['/health', '/matchmake/create/mesa', '/api/replays'])('rechaza origen ajeno antes de procesar %s', async path => {
    for (const method of ['OPTIONS', path.startsWith('/matchmake') ? 'POST' : 'GET']) {
      const response = await fetch(base + path, { method, headers: { origin: origin + '.externo.test' } });
      expect(response.status).toBe(403);
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
    }
  });
  it('autoriza exclusivamente el origen confirmado y permite llamadas internas autenticadas sin Origin', async () => {
    const preflight = await fetch(base + '/matchmake/create/mesa', { method: 'OPTIONS', headers: { origin } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    vi.stubEnv('APP_URL', 'https://otro.example.org');
    expect((await fetch(base + '/health', { headers: { origin } })).status).toBe(403);
    vi.stubEnv('INTERNAL_API_SECRET', 'prueba-local');
    expect((await fetch(base + '/api/replays')).status).toBe(403);
    const internal = await fetch(base + '/api/replays', { headers: { 'x-internal-secret': 'prueba-local' } });
    expect(internal.status).toBe(200);
    expect(internal.headers.has('access-control-allow-origin')).toBe(false);
  });
  it('publica la versión del despliegue y distingue proceso vivo de preparación para tráfico', async () => {
    for (const path of ['/health', '/ready']) {
      const response = await fetch(base + path);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: 'ok', version: version, roomCountersReliable: true });
    }
    setEngineReady(false);
    expect((await fetch(base + '/ready')).status).toBe(503);
    setEngineReady(true);
    setDraining(true);
    expect((await fetch(base + '/live')).status).toBe(200);
    expect((await fetch(base + '/ready')).status).toBe(503);
    setDraining(false);
    markRecoveryDegraded('checkpoint_load_failed');
    expect((await fetch(base + '/health')).status).toBe(503);
    resetRecoveryHealth();
    vi.stubEnv('MESA_ENGINE_VERSION', undefined);
    expect((await fetch(base + '/ready')).status).toBe(503);
  });
  it('mantiene una sala con asientos en gracia en el bloqueo de despliegue', async () => {
    vi.spyOn(matchMaker.driver, 'query').mockResolvedValueOnce([{
      clients: 0, metadata: { activePlayers: 0, totalReservedSeats: 2 },
    }] as never);
    const response = await fetch(base + '/health');
    expect(await response.json()).toMatchObject({ activeGames: 1, activePlayers: 0, roomCountersReliable: true });
  });
  it.each([undefined, {activePlayers:-1,totalReservedSeats:1}, {activePlayers:2,totalReservedSeats:1},
    {activePlayers:1,totalReservedSeats:8}, {activePlayers:1,totalReservedSeats:1.5}])(
    'no acepta contadores inválidos %#', async metadata => {
      vi.spyOn(matchMaker.driver,'query').mockResolvedValueOnce([{metadata}] as never);
      const response=await fetch(base+'/ready');
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({roomCountersReliable:false});
    },
  );
  it('una sala sin plazas reservadas no bloquea el despliegue',async () => {
    vi.spyOn(matchMaker.driver,'query').mockResolvedValueOnce([{metadata:{activePlayers:0,totalReservedSeats:0}}] as never);
    const response=await fetch(base+'/ready');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({activeRooms:1,activeGames:0,roomCountersReliable:true});
  });
  it('no da luz verde si los contadores no son fiables', async () => {
    vi.spyOn(matchMaker.driver, 'query').mockRejectedValueOnce(new Error('desconectado'));
    const response = await fetch(base + '/health');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ roomCountersReliable: false });
  });
});

function upgrade(url: string, origin: string) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(url, { headers: {
      origin, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.alloc(16).toString('base64'),
    } });
    req.on('response', res => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}

describe('conexiones y límites', () => {
  it('deniega el upgrade de Colyseus con origen no autorizado', async () => {
    expect(await upgrade(base + '/prueba', 'null')).toBe(403);
  });

  it('valida el origen del sondeo y el WebSocket de Socket.IO', async () => {
    vi.stubEnv('SOCKET_PORT', '0');
    const { io, httpServer } = initializeSocketIOServer();
    try {
      if (!httpServer.listening) await once(httpServer, 'listening');
      const url = 'http://127.0.0.1:' + (httpServer.address() as AddressInfo).port + '/socket.io/?EIO=4&transport=';
      // Engine.IO devuelve 400 al rechazar el upgrade y 403 para polling.
      expect(await upgrade(url + 'websocket', 'https://externo.example.org')).toBe(400);
      expect(await upgrade(url + 'websocket', origin)).toBe(101);
      expect((await fetch(url + 'polling', { headers: { origin: 'null' } })).status).toBe(403);
      const allowed = await fetch(url + 'polling', { headers: { origin } });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('access-control-allow-origin')).toBe(origin);
    } finally {
      await io.close();
    }
  });

  it('limita solicitudes operativas por origen de red sin bloquear otras direcciones', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const get = (address: string) => fetch(base + '/health', { headers: { 'x-forwarded-for': address } });
    for (let i = 0; i < 60; i++) expect((await get('192.0.2.10')).status).toBe(200);
    expect((await get('192.0.2.99, 192.0.2.10')).status).toBe(429);
    expect((await get('192.0.2.11')).status).toBe(200);
  });
});

describe('privacidad de la partida', () => {
  it('mantiene la semilla en el servidor y no registra datos del jugador ni contenido recibido', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const created = await matchMaker.createRoom('mesa', options);
    const room = matchMaker.getLocalRoomById(created.roomId) as MesaRoom;
    await room.onJoin({ sessionId: 'sesion-privada', send: vi.fn() } as unknown as Client, {
      userId: 'id-privado', deviceId: 'equipo-privado', nickname: 'ApodoPrivado', chips: 8_000_000,
    });
    room.redisSub?.emit('message', 'session_kick', 'error-privado');
    vi.spyOn(room, 'startPhase1Sorteo').mockImplementation(() => {});
    room.startNewGame();
    expect(room.state.lastSeed).toHaveLength(32);
    expect(room.state.toJSON()).not.toHaveProperty('lastSeed');
    const lines = JSON.stringify([log.mock.calls, info.mock.calls, warn.mock.calls]);
    expect(lines).not.toMatch(/sesion-privada|id-privado|equipo-privado|ApodoPrivado|error-privado/);
    expect(lines).not.toContain(room.state.lastSeed);
    expect(lines).toContain('room_created');
  });
});

describe('Beta 1: sesión única', () => {
  it('dos clientes WebSocket recuperan una sola plaza sin recibir el aviso Redis', async () => {
    const first = await new GameClient(base).create('mesa', { ...options, chips: 8_000_000 });
    first.reconnection.enabled = false;
    first.onMessage('*', () => {});
    const room = matchMaker.getLocalRoomById(first.roomId) as BetaMesaRoom;
    const displaced = vi.fn();
    first.onMessage('ForceLogout', displaced);
    const left = new Promise<number>(resolve => first.onLeave(code => resolve(code)));
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'nuevo']]));
    vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValue('nuevo');
    // Sin publicación ni llamada explícita al guardián: debe actuar el reloj de la sala.
    expect(await left).toBe(4001);
    expect(displaced).toHaveBeenCalledTimes(1);
    const next = await new GameClient(base).joinById(first.roomId, { ...options, chips: 8_000_000 });
    next.onMessage('*', () => {});
    try {
      expect(room.state.players.size).toBe(1);
      expect(room.state.players.get(next.sessionId)).toMatchObject({ deviceId: 'nuevo', chips: 8_000_000 });
      room.redisSub?.emit('message', 'session_kick', JSON.stringify({ userId: 'jugador', deviceId: 'actual' }));
      await room.sessions.reconcile();
      expect(room.state.players.get(next.sessionId)?.connected).toBe(true);
    } finally {
      await next.leave();
    }
  }, 20_000);

  it('un token corto desplazado no recupera la mesa ni consume la gracia del nuevo ingreso', async () => {
    const sdk = new GameClient(base);
    const first = await sdk.create('mesa', { ...options, chips: 8_000_000 });
    first.reconnection.enabled = false;
    first.onMessage('*', () => {});
    const room = matchMaker.getLocalRoomById(first.roomId) as BetaMesaRoom;
    const token = first.reconnectionToken;
    await first.leave(false);
    await vi.waitFor(() => expect(room.state.players.get(first.sessionId)?.connected).toBe(false));
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'nuevo']]));
    await expect(sdk.reconnect(token)).rejects.toThrow();
    expect(room.state.players.get(first.sessionId)?.connected).toBe(false);
    vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValue('nuevo');
    const next = await sdk.joinById(first.roomId, { ...options, chips: 8_000_000 });
    next.onMessage('*', () => {});
    expect(room.state.players.size).toBe(1);
    expect(room.state.players.get(next.sessionId)?.deviceId).toBe('nuevo');
    await next.leave();
  });

  async function seat() {
    const created = await matchMaker.createRoom('mesa', options);
    const room = matchMaker.getLocalRoomById(created.roomId) as BetaMesaRoom;
    const client = { sessionId: 's', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await room.onJoin(client, { ...options, deviceId: 'actual', chips: 8_000_000 });
    const player = room.state.players.get('s')!;
    return { room, client, player };
  }

  it('reconcilia tras un aviso perdido y conserva la plaza y las fichas', async () => {
    const { room, client, player } = await seat();
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValueOnce(new Map([['jugador', 'nuevo']]));
    await room.sessions.reconcile();
    expect(client.send).toHaveBeenCalledWith('ForceLogout', expect.any(Object));
    expect(client.leave).toHaveBeenCalledWith(4001, expect.any(String));
    expect(room.state.players.get('s')).toBe(player);
    expect(player.chips).toBe(8_000_000);
  });

  it('rechaza un retorno si la sesión cambia mientras se confirma la plaza', async () => {
    const { room, player } = await seat();
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValueOnce(new Map([['jugador', 'nuevo']]));
    const next = { sessionId: 'cambio', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await expect(room.onJoin(next, { ...options, deviceId: 'actual', chips: 8_000_000 })).rejects.toThrow();
    expect(room.state.players.get('s')).toBe(player);
    expect(next.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
  });

  it('expulsa también durante la pausa administrativa si se pierde el aviso', async () => {
    const { room, client } = await seat();
    const gameplay = vi.fn();
    room.clock.setTimeout(gameplay, 1_000);
    room.state.phase = 'DESCARTE';
    room.state.adminPaused = true;
    room.onBeforePatch();
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValueOnce(new Map([['jugador', 'nuevo']]));
    for (const timer of [...room.clock.delayed]) if (!timer.paused) timer.tick(10_001);
    await Promise.resolve();
    expect(gameplay).not.toHaveBeenCalled();
    expect(room.state.adminPaused).toBe(true);
    expect(client.send).toHaveBeenCalledWith('ForceLogout', expect.any(Object));
    expect(client.leave).toHaveBeenCalledWith(4001, expect.any(String));
  });

  it('un aviso tardío no expulsa al dispositivo vigente', async () => {
    const { room, client } = await seat();
    room.redisSub?.emit('message', 'session_kick', JSON.stringify({ userId: 'jugador', deviceId: 'anterior' }));
    await room.sessions.reconcile();
    expect(SupabaseService.getPlayerDevices).toHaveBeenCalledWith(['jugador']);
    expect(client.send).not.toHaveBeenCalledWith('ForceLogout', expect.anything());
    expect(client.leave).not.toHaveBeenCalled();
  });

  it('una lectura en vuelo no se solapa ni expulsa otro transporte', async () => {
    const { room, client } = await seat();
    const pending = Promise.withResolvers<Map<string, string>>();
    vi.mocked(SupabaseService.getPlayerDevices).mockReturnValueOnce(pending.promise);
    const first = room.sessions.reconcile();
    const second = room.sessions.reconcile();
    expect(SupabaseService.getPlayerDevices).toHaveBeenCalledTimes(1);
    const next = { sessionId: 's', ref: { readyState: WebSocket.OPEN }, send: vi.fn(), leave: vi.fn() } as unknown as Client;
    room.clientMap.set('s', next);
    pending.resolve(new Map());
    await Promise.all([first, second]);
    expect(client.leave).not.toHaveBeenCalled();
    expect(next.leave).not.toHaveBeenCalled();
  });

  it('sin confirmación interrumpe el transporte sin atribuir otro inicio de sesión', async () => {
    const { room, client } = await seat();
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValueOnce(null);
    await room.sessions.reconcile();
    expect(client.send).not.toHaveBeenCalledWith('ForceLogout', expect.anything());
    expect(client.leave).toHaveBeenCalledWith(1013, expect.any(String));
  });

  it('una solicitud de recuperación sin reserva nunca se convierte en ingreso nuevo', async () => {
    const { room } = await seat();
    const other = { sessionId: 'otro', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    await expect(room.onJoin(other, { ...options, userId: 'otro', returnOnly: true, deviceId: 'actual', chips: 8_000_000 }))
      .rejects.toThrow('reserva');
    expect(room.state.players.size).toBe(1);
  });

  it('recupera con joinById la plaza en gracia de una mesa llena sin admitir un quinto jugador', async () => {
    const sdk = new GameClient(base);
    const input = { ...options, chips: 8_000_000 };
    const first = await sdk.create('mesa', input);
    first.reconnection.enabled = false;
    first.onMessage('*', () => {});
    const room = matchMaker.getLocalRoomById(first.roomId) as BetaMesaRoom;
    const clients = [];
    try {
      for (const userId of ['p2', 'p3', 'p4']) {
        const joined = await sdk.joinById(first.roomId, { ...input, userId });
        joined.onMessage('*', () => {});
        clients.push(joined);
      }
      expect(room.state.players.size).toBe(4);
      await first.leave(false);
      await vi.waitFor(() => expect(room.state.players.get(first.sessionId)?.connected).toBe(false));
      await expect(sdk.joinById(first.roomId, { ...input, userId: 'p5' })).rejects.toThrow();
      vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'nuevo']]));
      vi.mocked(SupabaseService.getVerifiedPlayerDevice).mockResolvedValue('nuevo');
      const next = await sdk.joinById(first.roomId, { ...input, returnOnly: true });
      next.onMessage('*', () => {});
      clients.push(next);
      expect(room.state.players.size).toBe(4);
      expect(room.state.players.has(first.sessionId)).toBe(false);
      expect(room.state.players.get(next.sessionId)).toMatchObject({ deviceId: 'nuevo', chips: 8_000_000 });
    } finally {
      cancelPendingPlayerReconnection(room, first.sessionId);
      await Promise.all(clients.map(c => c.leave()));
    }
  });

  it('recupera dos plazas simultáneas por identidad sin dejar entrar a un quinto jugador', async () => {
    const sdk = new GameClient(base);
    const input = { ...options, chips: 8_000_000 };
    const ids = [options.userId, 'p2', 'p3', 'p4'];
    const devices = new Map(ids.map(id => [id, 'actual']));
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(devices);
    const first = await sdk.create('mesa', input);
    const room = matchMaker.getLocalRoomById(first.roomId) as BetaMesaRoom;
    const clients = [first];
    const connect = async (userId: string, returnOnly: boolean) => {
      const next = await sdk.joinById(first.roomId, { ...input, userId, returnOnly });
      next.reconnection.enabled = false;
      next.onMessage('*', () => {});
      clients.push(next);
      return next;
    };
    const checked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<Map<string, string>>();
    try {
      first.reconnection.enabled = false;
      first.onMessage('*', () => {});
      for (const id of ids.slice(1)) await connect(id, false);
      const dropped = clients.splice(0, 2);
      await Promise.all(dropped.map(c => c.leave(false)));
      await vi.waitFor(() => {
        for (const c of dropped) expect(room.state.players.get(c.sessionId)?.connected).toBe(false);
      });
      await expect(connect('p5', false)).rejects.toThrow('Mesa completa');
      // Retener la primera verificación para que ambos transportes se solapen.
      vi.mocked(SupabaseService.getPlayerDevices).mockImplementationOnce(() => {
        checked.resolve();
        return resume.promise;
      });
      const returning = connect(ids[0], true);
      await checked.promise;
      const second = connect(ids[1], true).finally(() => resume.resolve(devices));
      const results = await Promise.allSettled([returning, second]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      expect(room.state.maxPlayers).toBe(4);
      expect(room.state.players.size).toBe(4);
      for (const c of dropped) expect(room.state.players.has(c.sessionId)).toBe(false);
      const players = Array.from(room.state.players.values());
      expect(players.map(p => p.supabaseUserId).sort()).toEqual(ids);
      expect(players.every(p => p.connected && p.chips === input.chips)).toBe(true);
      await vi.waitFor(() => expect(room.maxClients).toBe(5));
    } finally {
      resume.resolve(devices);
      await Promise.allSettled(clients.map(c => c.leave()));
    }
  });

  it('no cuenta dos veces al espectador mientras se confirma el último asiento', async () => {
    const { room } = await seat();
    const client = (sessionId: string) => ({ sessionId, send: vi.fn(), leave: vi.fn() }) as unknown as Client;
    const join = (userId: string) => room.onJoin(client(userId), { ...options, userId, deviceId: 'actual', chips: 8_000_000 });
    await join('p2');
    await join('p3');
    const admin = client('supervisor');
    let last!: Promise<void>;
    vi.mocked(admin.send).mockImplementation(name => {
      if (name === 'spectator:joined') last = join('p4');
    });
    await room.onJoin(admin, { spectator: true, supervisionToken: 'test' });
    await last;
    expect(room.state.players.size).toBe(4);
    expect(room.spectators.size).toBe(1);
    expect(admin.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
  });

  it('la supervisión no consume los transportes de reserva aunque se validen dos solicitudes a la vez', async () => {
    const { room } = await seat();
    const client = (sessionId: string) => ({ sessionId, send: vi.fn(), leave: vi.fn() }) as unknown as Client;
    for (const userId of ['p2', 'p3', 'p4']) {
      await room.onJoin(client(userId), { ...options, userId, deviceId: 'actual', chips: 8_000_000 });
    }
    const check = Promise.withResolvers<{ valid: boolean }>();
    vi.mocked(SupabaseService.validateSupervisionToken).mockReturnValueOnce(check.promise);
    const watch = (c: Client) => room.onJoin(c, { spectator: true, supervisionToken: 'test' });
    const first = watch(client('s1'));
    const spectator = client('s2');
    await expect(watch(spectator)).rejects.toThrow('Mesa completa');
    expect(spectator.send).not.toHaveBeenCalled();
    check.resolve({ valid: false });
    await expect(first).rejects.toThrow('Token de supervisión');
    await watch(spectator);
    await expect(watch(client('s3'))).rejects.toThrow('Mesa completa');
    expect(room.spectators.size).toBe(1);
    expect(room.state.players.size).toBe(4);
    expect(spectator.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
  });

  it('cuenta las plazas en gracia y las altas simultáneas antes de consultar la base', async () => {
    const { room, player } = await seat();
    player.connected = false;
    room.clientMap.delete('s');
    const join = (id: string, userId = id) => room.onJoin({
      sessionId: id, send: vi.fn(), leave: vi.fn(),
    } as unknown as Client, { ...options, userId, deviceId: 'actual', chips: 8_000_000 });
    await join('p2');
    await join('p3');
    const result = await Promise.allSettled([join('p4'), join('p5')]);
    expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    expect(room.state.players.size).toBe(room.state.maxPlayers);
    await expect(join('p6')).rejects.toThrow('completa');
    await join('vuelta', 'jugador');
    expect(room.state.players.has('s')).toBe(false);
    expect(room.state.players.get('vuelta')?.connected).toBe(true);
    expect(room.state.players.size).toBe(room.state.maxPlayers);
  });

  it('conserva la gracia si el transporte se cierra durante la consulta de sesión', async () => {
    const { room, client, player } = await seat();
    room.state.phase = 'DESCARTE';
    player.cards = '01-O,03-C';
    const pending = Promise.withResolvers<Map<string, string>>();
    vi.mocked(SupabaseService.getPlayerDevices).mockReturnValueOnce(pending.promise);
    const socket = { sessionId: 's', ref: { readyState: 1 }, send: vi.fn(), leave: vi.fn() };
    const next = socket as unknown as Client;
    vi.spyOn(room, 'allowReconnection').mockResolvedValue(next);
    const leaving = room.onLeave(client, 1006);
    const returning = room.onReconnect(next);
    socket.ref.readyState = WebSocket.CLOSED;
    pending.resolve(new Map([['jugador', 'actual']]));
    try {
      await expect(returning).rejects.toThrow();
      await room.onLeave(next, 1006);
      expect(room.clientMap.has('s')).toBe(false);
      expect(player.connected).toBe(false);
      expect(socket.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
      expect(cancelPendingPlayerReconnection(room, 's')).toBe(true);
    } finally {
      cancelPendingPlayerReconnection(room, 's');
      await leaving;
    }
  });

  it.each([true, false, null])('solo restituye al titular con reserva confirmada (%s)', async confirmed => {
    const { room, player } = await seat();
    player.connected = false;
    player.chips = 1000;
    room.clientMap.delete('s');
    trackBetaSeat(room, 'jugador', 'original');
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('NODE_ENV', 'development');
    vi.mocked(SupabaseService.recoverBetaSeat).mockResolvedValueOnce(confirmed);
    const next = { sessionId: 'vuelta', send: vi.fn(), leave: vi.fn() } as unknown as Client;
    const joining = room.onJoin(next, { ...options, deviceId: 'actual', returnOnly: true });
    if (confirmed) {
      await joining;
      expect(room.state.players.get('vuelta')).toMatchObject({ connected: true, chips: 1000 });
    } else {
      await expect(joining).rejects.toThrow(/reserva/);
      expect(room.state.players.get('s')).toBe(player);
      expect(next.send).not.toHaveBeenCalled();
    }
    expect(SupabaseService.recoverBetaSeat).toHaveBeenCalledExactlyOnceWith('jugador', room.roomId, 'original', 'actual');
  });

  it('la caída de Auth no liquida la plaza al expirar la espera nativa', async () => {
    const { room, client, player } = await seat();
    trackBetaSeat(room, 'jugador', 'original');
    const recover = vi.mocked(SupabaseService.recoverBetaSeat).mockResolvedValueOnce(null);
    const remove = vi.spyOn(room, 'removePlayer');
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(null);
    await room.sessions.reconcile();
    vi.spyOn(room, 'allowReconnection').mockRejectedValue(new Error('plazo agotado'));
    vi.useFakeTimers();
    const leaving = room.onLeave(client, 1013);
    try {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(remove).not.toHaveBeenCalled();
      expect(room.state.players.get('s')).toBe(player);
      expect(room.clientMap.has('s')).toBe(false);
      expect(recover).not.toHaveBeenCalled();
      vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'actual']]));
      await vi.advanceTimersByTimeAsync(11_000);
      expect(recover).toHaveBeenCalledTimes(2);
      expect(recover).toHaveBeenCalledWith('jugador', room.roomId, 'original', 'actual');
      expect(remove).not.toHaveBeenCalled();
      expect(player.connected).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      cancelPendingPlayerReconnection(room, 's');
      vi.useRealTimers();
      await leaving;
    }
  });

  it('cancela la espera de Auth si la sesión vigente recupera la plaza por identidad', async () => {
    const { room, client, player } = await seat();
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(null);
    await room.sessions.reconcile();
    vi.spyOn(room, 'allowReconnection').mockRejectedValue(new Error('plazo agotado'));
    vi.useFakeTimers();
    const leaving = room.onLeave(client, 1013);
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'nuevo']]));
      const next = { sessionId: 'nuevo', send: vi.fn(), leave: vi.fn() } as unknown as Client;
      await room.onJoin(next, { ...options, deviceId: 'nuevo', chips: 8_000_000 });
      await vi.advanceTimersByTimeAsync(66_000);
      expect(room.state.players.size).toBe(1);
      expect(room.state.players.get('nuevo')).toMatchObject({ connected: true, chips: player.chips });
      expect(room.clientMap.get('nuevo')).toBe(next);
    } finally {
      cancelPendingPlayerReconnection(room, 's');
      vi.useRealTimers();
      await leaving;
    }
  });

  it('vuelve a validar tras la moderación antes de entregar cartas en la reconexión', async () => {
    const { room, client, player } = await seat();
    room.state.phase = 'DESCARTE';
    player.cards = '01-O,03-C';
    room.mutedPlayerIds.add('jugador');
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:6380');
    vi.mocked(redis.get).mockImplementationOnce(async () => {
      vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValue(new Map([['jugador', 'nuevo']]));
      throw new Error('pausa de moderación');
    });
    const next = { sessionId: 's', ref: { readyState: WebSocket.OPEN }, send: vi.fn(), leave: vi.fn() } as unknown as Client;
    vi.spyOn(room, 'allowReconnection').mockResolvedValue(next);
    const leaving = room.onLeave(client, 1006);
    try {
      await expect(room.onReconnect(next)).rejects.toThrow();
      expect(redis.get).toHaveBeenCalled();
      expect(player.connected).toBe(false);
      expect(next.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
    } finally {
      cancelPendingPlayerReconnection(room, 's');
      await leaving;
    }
  });

  it('cancela la gracia pendiente al cerrar la sala durante una validación', async () => {
    const { room, client } = await seat();
    const pending = Promise.withResolvers<Map<string, string>>();
    vi.mocked(SupabaseService.getPlayerDevices).mockReturnValueOnce(pending.promise);
    const next = { sessionId: 's', ref: { readyState: WebSocket.OPEN }, send: vi.fn(), leave: vi.fn() } as unknown as Client;
    vi.spyOn(room, 'allowReconnection').mockResolvedValue(next);
    const leaving = room.onLeave(client, 1006);
    const returning = room.onReconnect(next);
    await room.onDispose();
    pending.resolve(new Map());
    await expect(returning).rejects.toThrow();
    expect(cancelPendingPlayerReconnection(room, 's')).toBe(false);
    await leaving;
  });

  it.each([true, false])('comprueba el retorno antes de enviar cartas, válido=%s', async valid => {
    const { room, client, player } = await seat();
    player.cards = '01-O,03-C';
    room.state.phase = 'DESCARTE';
    const next = { sessionId: 's', ref: { readyState: WebSocket.OPEN }, send: vi.fn(), leave: vi.fn() } as unknown as Client;
    const reconnect = vi.spyOn(room, 'allowReconnection').mockResolvedValue(next);
    vi.mocked(SupabaseService.getPlayerDevices).mockResolvedValueOnce(new Map([['jugador', valid ? 'actual' : 'nuevo']]));
    const leaving = room.onLeave(client, 1006);
    if (valid) await room.onReconnect(next);
    else await expect(room.onReconnect(next)).rejects.toThrow();
    expect(reconnect).toHaveBeenCalledWith(client, 60);
    if (!valid) {
      expect(next.send).not.toHaveBeenCalledWith('private-cards', expect.anything());
      expect(player.connected).toBe(false);
      room.state.players.delete('s');
      cancelPendingPlayerReconnection(room, 's');
    }
    await leaving;
    if (valid) expect(next.send).toHaveBeenCalledWith('private-cards', ['01-O', '03-C']);
    expect(SupabaseService.getPlayerDevices).toHaveBeenCalledTimes(1);
  });
});
