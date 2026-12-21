import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Namespace, Socket } from 'socket.io';
import type { MesaRoom } from '../../rooms/MesaRoom';
import { installCommunity } from '../community';
import { updateCommunityTable } from '../community-tables';
import { enterVoice, leaveVoice } from '../community-voice';
import { SupabaseService } from '../SupabaseService';

const { multi, db } = vi.hoisted(() => {
  const multi = {
    incr: vi.fn().mockReturnThis(), expire: vi.fn().mockReturnThis(),
    zadd: vi.fn().mockReturnThis(), zremrangebyscore: vi.fn().mockReturnThis(),
    zremrangebyrank: vi.fn().mockReturnThis(), pexpire: vi.fn().mockReturnThis(),
    exec: vi.fn(),
  };
  return { multi, db: { multi: () => multi, set: vi.fn(), del: vi.fn(), eval: vi.fn(), zrangebyscore: vi.fn() } };
});
vi.mock('../redis', () => ({ redis: db }));
vi.mock('../SupabaseService', () => ({ SupabaseService: { communityProfile: vi.fn(), getWalletBalance: vi.fn(), directoryPlayers: vi.fn() } }));
vi.mock('../community-voice', () => ({ enterVoice: vi.fn(), leaveVoice: vi.fn() }));

const tableFixture = {
  roomId: 'azul', metadata: { tableName: 'Azul', minEntry: 500_000 },
  state: { phase: 'LOBBY', countdown: -1, maxPlayers: 3, minPique: 100_000,
    players: new Map([['seat', { connected: true, supabaseUserId: 'ana' }]]) },
};
const table = tableFixture as unknown as MesaRoom;
const auth = vi.fn();
const events = vi.fn();
const access = vi.mocked(SupabaseService.communityProfile);
const within = [[null, 1], [null, 1], [null, 1], [null, 1]];

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  access.mockImplementation(async name => ({ name, avatar: null }));
  multi.exec.mockResolvedValue(within);
  db.set.mockResolvedValue('OK');
  db.del.mockResolvedValue(1);
  db.zrangebyscore.mockResolvedValue([]);
  vi.mocked(leaveVoice).mockResolvedValue(undefined);
  installCommunity({ use: auth, on: events } as unknown as Namespace, () => true);
});
afterEach(() => {
  updateCommunityTable(table, true);
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function connect(userId: string, waiting = false, role = 'player') {
  type Handler = (payload?: unknown, callback?: (result: unknown) => void) => Promise<void>;
  const handlers = new Map<string, Handler>();
  const socket = {
    data: { identity: { userId, role, exp: Date.now() / 1000 + 600 } },
    handshake: { auth: { waiting }, address: 'local' },
    connected: true,
    emit: vi.fn(),
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    disconnect() { socket.connected = false; return handlers.get('disconnect')?.(); },
  };
  const next = vi.fn();
  await auth.mock.calls[0][0](socket as unknown as Socket, next);
  if (next.mock.calls[0][0]) throw next.mock.calls[0][0];
  events.mock.calls[0][1](socket);
  return {
    socket,
    send: (event: string, value?: unknown) => handlers.get(event)!(value),
    directory: async (value: unknown) => {
      const reply = vi.fn();
      await handlers.get('directory')!(value, reply);
      return reply.mock.calls[0][0];
    },
    read: (event: string) => socket.emit.mock.calls.filter(call => call[0] === event).at(-1)?.[1],
  };
}

it('revalida al lector pasivo y retira la búsqueda de la última pestaña', async () => {
  await expect(connect('admin', false, 'admin')).rejects.toThrow('unauthorized');
  access.mockResolvedValueOnce(null);
  await expect(connect('suspendido')).rejects.toThrow('unauthorized');
  const first = await connect('ana');
  const tab = await connect('ana');
  const observer = await connect('bob');
  await first.send('search', true);
  await first.socket.disconnect();
  expect(observer.read('presence')).toMatchObject({ online: 2, available: [{ name: 'ana' }] });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(db.set).toHaveBeenCalledTimes(2);
  access.mockResolvedValueOnce(null);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(tab.socket.connected).toBe(false);
  expect(db.del).toHaveBeenCalledOnce();
  expect(observer.read('presence')).toMatchObject({ online: 1, available: [] });
});

it('filtra el chat en las otras pestañas al sentarse y recupera el historial al salir', async () => {
  const ana = await connect('ana');
  const bob = await connect('bob');
  await bob.send('say', '  Hola   Ana ');
  const first = ana.read('message');
  expect(first).toMatchObject({ name: 'bob', text: 'Hola Ana' });
  expect(multi.zremrangebyrank).toHaveBeenCalledWith(expect.stringContaining('messages'), 0, -51);
  updateCommunityTable(table);
  await bob.send('say', 'Segundo');
  expect(ana.read('message')).toBe(first);
  await ana.send('say', 'No debe salir');
  expect(bob.read('message').text).toBe('Segundo');
  db.zrangebyscore.mockResolvedValueOnce([JSON.stringify(first)]);
  updateCommunityTable(table, true);
  await vi.advanceTimersByTimeAsync(1);
  expect(ana.read('history')).toEqual([first]);
  multi.exec.mockResolvedValueOnce([[null, 6], [null, 1], [null, 6]]);
  await ana.send('say', 'Repetido');
  expect(ana.read('notice')).toMatch(/Demasiados/);
  db.set.mockRejectedValueOnce(new Error('offline'));
  await ana.send('search', true);
  expect(ana.read('notice')).toMatch(/no está disponible/);
  expect(bob.read('presence').available).toEqual([]);
});

it('exige búsqueda, asiento, invitación vigente y saldo confirmado antes de entrar', async () => {
  const ana = await connect('ana', true);
  const bob = await connect('bob');
  await bob.send('search', true);
  const { key } = ana.read('presence').available[0];
  const target = { key, roomId: 'azul' };
  await ana.send('invite', target);
  expect(ana.read('notice')).toMatch(/puestos libres/);
  updateCommunityTable(table);
  db.eval.mockResolvedValueOnce(1);
  await ana.send('invite', target);
  const invite = bob.read('invitation');
  expect(invite).toMatchObject({ table: 'Azul', from: 'ana', expires: Date.now() + 60_000 });
  expect(invite).not.toHaveProperty('host');
  const answer = { id: invite.id, accept: true };
  const row = JSON.stringify({ ...invite, host: 'ana' });
  db.eval.mockResolvedValueOnce(row).mockResolvedValueOnce(row).mockResolvedValueOnce(null);
  vi.mocked(SupabaseService.getWalletBalance).mockResolvedValueOnce(null).mockResolvedValueOnce(500_000);
  await bob.send('answer', answer);
  expect(bob.read('notice')).toMatch(/saldo suficiente/);
  expect(bob.read('join')).toBeUndefined();
  await bob.send('answer', answer);
  expect(bob.read('join')).toEqual({ roomId: 'azul', entry: 500_000 });
  await bob.send('answer', answer);
  expect(bob.read('notice')).toMatch(/venció/);
  await bob.send('search', false);
  await ana.send('invite', target);
  expect(ana.read('notice')).toMatch(/ya no busca/);
});

it('descarta credenciales tardías, corta la voz al sentarse y bloquea reingresos', async () => {
  const ana = await connect('ana');
  const grant = { token: 'test', url: 'wss://voice.example.test', seat: 'old' };
  const late = Promise.withResolvers<typeof grant>();
  vi.mocked(enterVoice).mockReturnValueOnce(late.promise).mockResolvedValueOnce({ ...grant, seat: 'new' });
  const pending = ana.send('voice:join');
  await vi.advanceTimersByTimeAsync(1);
  await ana.send('voice:leave');
  late.resolve(grant);
  await pending;
  expect(ana.read('voice:ready')).toBeUndefined();
  expect(leaveVoice).toHaveBeenCalledWith('ana', 'old');
  await ana.send('voice:join');
  expect(ana.read('voice:ready')).toEqual({ token: grant.token, url: grant.url });
  updateCommunityTable(table);
  expect(leaveVoice).toHaveBeenCalledWith('ana', 'new');
  await ana.send('voice:join');
  expect(enterVoice).toHaveBeenCalledTimes(2);
  await ana.socket.disconnect();
  expect(leaveVoice).toHaveBeenCalledTimes(2);
});

it('el directorio incluye desconectados y solo resuelve asientos de la misma mesa', async () => {
  const bob = await connect('bob');
  const eva = await connect('eva');
  const ana = { id: 'ana', name: 'Ana', avatar: null };
  const list = vi.mocked(SupabaseService.directoryPlayers);
  list.mockResolvedValueOnce([ana, { id: 'luis', name: 'Luis', avatar: null }]);
  updateCommunityTable(table);
  expect(await bob.directory({ query: '', page: 0 })).toEqual({ more: false, players: [
    { ...ana, online: true }, { id: 'luis', name: 'Luis', avatar: null, online: false },
  ] });
  const request = { roomId: 'azul', seat: 'seat' };
  expect(await bob.directory(request)).toBeNull();
  expect(await bob.directory({ query: '%', page: 0 })).toBeNull();
  expect(await bob.directory({ query: '', page: -1 })).toBeNull();
  expect(list).toHaveBeenCalledOnce();
  tableFixture.state.players.set('guest', { supabaseUserId: 'bob', connected: true });
  try {
    updateCommunityTable(table);
    list.mockResolvedValueOnce([ana]);
    expect(await bob.directory(request)).toMatchObject({ players: [{ id: 'ana' }] });
    expect(list).toHaveBeenLastCalledWith('bob', { id: 'ana' });
    expect(await bob.directory({ roomId: 'azul', seat: 'guest' })).toBeNull();
    expect(await bob.directory({ query: '', page: 0 })).toBeNull();
    const gate = Promise.withResolvers<typeof ana[]>();
    list.mockReturnValueOnce(gate.promise);
    const late = bob.directory(request);
    await vi.advanceTimersByTimeAsync(1);
    table.state.players.delete('guest');
    updateCommunityTable(table);
    gate.resolve([ana]);
    expect(await late).toBeNull();
    expect(await eva.directory(request)).toBeNull();
  } finally { table.state.players.delete('guest'); }
});
