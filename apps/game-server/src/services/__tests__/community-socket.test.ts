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
  vi.mocked(enterVoice).mockReset();
  db.eval.mockReset();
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
    handlers,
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
it('deniega una verificación fallida y no instala manejadores después de vencer', async () => {
  access.mockRejectedValueOnce(new Error('sin perfil'));
  await expect(connect('ana')).rejects.toThrow('unauthorized');
  const installed = vi.fn();
  installCommunity({ use: vi.fn(), on: installed } as unknown as Namespace, () => false);
  const socket = { on: vi.fn(), emit: vi.fn() };
  installed.mock.calls[0][1](socket);
  expect(socket.on).not.toHaveBeenCalled();
  expect(socket.emit).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('no solapa la verificación periódica y desconecta si no puede confirmar el perfil', async () => {
  const ana = await connect('ana');
  const pending = Promise.withResolvers<null>();
  access.mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(access).toHaveBeenCalledTimes(2);
  pending.reject(new Error('base desconectada'));
  await vi.advanceTimersByTimeAsync(0);
  expect(ana.socket.connected).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['éxito tardío', 'error tardío', 'error visible'])('historial con %s tras reservar asiento', async mode => {
  const pending = Promise.withResolvers<string[]>();
  db.zrangebyscore.mockReturnValueOnce(pending.promise);
  const ana = await connect('ana');
  if (mode !== 'error visible') updateCommunityTable(table);
  if (mode === 'éxito tardío') pending.resolve(['{"text":"privado"}']);
  else pending.reject(new Error('sin historial'));
  await vi.advanceTimersByTimeAsync(0);
  expect(ana.read('history')).toBeUndefined();
  if (mode === 'error visible') expect(ana.read('notice')).toMatch(/no está disponible/);
  else expect(ana.read('notice')).toBeUndefined();
});

it('al expirar la identidad ignora presencia y acciones antes y después del límite de frecuencia', async () => {
  const ana = await connect('ana');
  const pending = Promise.withResolvers<typeof within>();
  multi.exec.mockReturnValueOnce(pending.promise);
  const sending = ana.send('say', 'tarde');
  ana.socket.data.identity.exp = Date.now()/1000;
  ana.socket.emit.mockClear();
  pending.resolve(within);
  await sending;
  await ana.send('say', 'expirado');
  const reply = vi.fn();
  await ana.handlers.get('directory')!({page:0,query:''}, reply);
  updateCommunityTable(table);
  expect(reply).not.toHaveBeenCalled();
  expect(ana.socket.emit).not.toHaveBeenCalled();
  expect(multi.exec).toHaveBeenCalledTimes(1);
  expect(multi.zadd).not.toHaveBeenCalled();
});

it('si el socket desaparece durante el límite no envía el aviso atrasado', async () => {
  const ana = await connect('ana');
  const pending = Promise.withResolvers<null>();
  multi.exec.mockReturnValueOnce(pending.promise);
  const sending = ana.send('say','no entregar');
  await ana.socket.disconnect();
  pending.resolve(null);
  await sending;
  expect(ana.read('notice')).toBeUndefined();
  expect(multi.zadd).not.toHaveBeenCalled();
});

it('salir de voz durante la comprobación previa no solicita un token y un rechazo permite otro intento', async () => {
  const ana = await connect('ana');
  const pending = Promise.withResolvers<typeof within>();
  multi.exec.mockReturnValueOnce(pending.promise);
  const joining = ana.send('voice:join');
  await ana.send('voice:leave');
  pending.resolve(within);
  await joining;
  expect(enterVoice).not.toHaveBeenCalled();
  const grant = { token: 'prueba', url: 'wss://local.invalid', seat: 'primero' };
  vi.mocked(enterVoice).mockResolvedValueOnce(null).mockResolvedValueOnce(grant);
  await ana.send('voice:join');
  expect(ana.read('notice')).toMatch(/Voz no disponible/);
  await ana.send('voice:join');
  expect(ana.read('voice:ready')).toEqual({token:grant.token,url:grant.url});
  vi.mocked(leaveVoice).mockRejectedValueOnce(new Error('sin servicio'));
  await ana.send('voice:leave');
  await ana.send('voice:leave');
  expect(leaveVoice).toHaveBeenCalledExactlyOnceWith('ana','primero');
});

it('descarta el permiso de voz tardío aunque falle al liberar su reserva', async () => {
  const ana = await connect('ana');
  const pending = Promise.withResolvers<{ token:string; url:string; seat:string }>();
  vi.mocked(enterVoice).mockReturnValueOnce(pending.promise);
  const joining = ana.send('voice:join');
  await vi.advanceTimersByTimeAsync(0);
  await ana.send('voice:leave');
  vi.mocked(leaveVoice).mockRejectedValueOnce(new Error('sin servicio'));
  pending.resolve({ token:'privado', url:'wss://local.invalid', seat:'antiguo' });
  await joining;
  expect(leaveVoice).toHaveBeenCalledExactlyOnceWith('ana','antiguo');
  expect(ana.read('voice:ready')).toBeUndefined();
});

it('rechaza el directorio inválido, saturado o con fallo de lectura sin filtrar cuentas', async () => {
  const ana = await connect('ana');
  const query = { query: '', page: 0 };
  await ana.send('directory', query);
  expect(await ana.directory(null)).toBeNull();
  multi.exec.mockResolvedValueOnce(null);
  expect(await ana.directory(query)).toBeNull();
  const list = vi.mocked(SupabaseService.directoryPlayers);
  expect(list).not.toHaveBeenCalled();
  list.mockRejectedValueOnce(new Error('sin conexión'));
  expect(await ana.directory(query)).toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
});

it('descarta la respuesta del directorio si se reserva una plaza durante la lectura', async () => {
  const ana = await connect('ana');
  const result = Promise.withResolvers<{id:string;name:string;avatar:null}[]>();
  vi.mocked(SupabaseService.directoryPlayers).mockReturnValueOnce(result.promise);
  const querying = ana.directory({query:'','page':0});
  await vi.advanceTimersByTimeAsync(0);
  updateCommunityTable(table);
  result.resolve([{id:'otra',name:'Otra',avatar:null}]);
  expect(await querying).toBeNull();
});

it('una consulta entre compañeros de mesa no responde al expirar la identidad', async () => {
  const bob = await connect('bob');
  tableFixture.state.players.set('guest', {supabaseUserId:'bob',connected:true});
  try {
    updateCommunityTable(table);
    const result = Promise.withResolvers<{id:string;name:string;avatar:null}[]>();
    vi.mocked(SupabaseService.directoryPlayers).mockReturnValueOnce(result.promise);
    const reply = vi.fn();
    const work = bob.handlers.get('directory')!({roomId:'azul',seat:'seat'},reply);
    await vi.advanceTimersByTimeAsync(0);
    bob.socket.data.identity.exp = Date.now()/1000;
    result.resolve([{id:'ana',name:'Ana',avatar:null}]);
    await work;
    expect(reply).not.toHaveBeenCalled();
  } finally { tableFixture.state.players.delete('guest'); }
});

it.each([true,false])('una publicación antigua no reactiva ni elimina una búsqueda nueva (éxito=%s)', async success => {
  const bob = await connect('bob');
  await bob.send('search', 'true');
  expect(db.set).not.toHaveBeenCalled();
  const first = Promise.withResolvers<string>();
  db.set.mockReturnValueOnce(first.promise);
  const work = bob.send('search',true);
  await vi.advanceTimersByTimeAsync(0);
  db.del.mockRejectedValueOnce(new Error('sin conexión'));
  await bob.send('search',false);
  await bob.send('search',true);
  const key = bob.read('presence').searchKey;
  await bob.send('search',true);
  if (success) first.resolve('OK');
  else first.reject(new Error('tarde'));
  await work;
  expect(bob.read('presence')).toMatchObject({searching:true,searchKey:key});
  expect(db.del).toHaveBeenCalledTimes(1);
  expect(db.set).toHaveBeenCalledTimes(2);
  expect(db.set.mock.calls[1][0]).toContain(key);
});
async function inviting() {
  const host = await connect('ana', true);
  const guest = await connect('bob');
  await guest.send('search', true);
  const target = { roomId:'azul', key:guest.read('presence').searchKey };
  updateCommunityTable(table);
  return { host, guest, target };
}

it('no reserva ni consume invitaciones con cargas incompletas', async () => {
  const { host,guest,target } = await inviting();
  for (const input of [null, 'azul', {}, { roomId:'azul' }, { ...target, key:42 }, { ...target, roomId:1 }]) {
    await host.send('invite',input);
  }
  for (const input of [null, false, {}, { id:'corto',accept:true }, { id:'x'.repeat(36),accept:'sí' }]) {
    await guest.send('answer',input);
  }
  expect(db.eval).not.toHaveBeenCalled();
  expect(guest.read('invitation')).toBeUndefined();
  expect(SupabaseService.getWalletBalance).not.toHaveBeenCalled();
});

it('una oferta ya reservada o una búsqueda retirada durante la escritura no entrega una invitación', async () => {
  const { host,guest,target } = await inviting();
  db.eval.mockResolvedValueOnce(0);
  await host.send('invite',target);
  expect(host.read('notice')).toMatch(/ya tiene una invitación/);
  const pending = Promise.withResolvers<number>();
  db.eval.mockReturnValueOnce(pending.promise);
  const invitingNow = host.send('invite',target);
  await vi.advanceTimersByTimeAsync(0);
  await guest.send('search',false);
  pending.resolve(1);
  await invitingNow;
  expect(host.read('notice')).toMatch(/venció/);
  expect(guest.read('invitation')).toBeUndefined();
});

it('rechazar una invitación solo avisa a las pestañas activas y no consulta el saldo', async () => {
  const { host,guest,target } = await inviting();
  const waiting = await connect('bob',true);
  const expired = await connect('bob');
  expired.socket.data.identity.exp = Date.now()/1000;
  db.eval.mockResolvedValueOnce(1);
  await host.send('invite',target);
  const invitation = guest.read('invitation');
  expect(waiting.read('invitation')).toBeUndefined();
  expect(expired.read('invitation')).toBeUndefined();
  db.eval.mockResolvedValueOnce(JSON.stringify({...invitation,host:'ana'}));
  await guest.send('answer',{id:invitation.id,accept:false});
  expect(guest.read('answered')).toBe(invitation.id);
  expect(expired.read('answered')).toBeUndefined();
  expect(waiting.read('answered')).toBeUndefined();
  expect(SupabaseService.getWalletBalance).not.toHaveBeenCalled();
  expect(guest.read('join')).toBeUndefined();
});

it.each(['pique','entrada','vencimiento','perfil','reserva'])('no entra si cambia %s antes de verificar el saldo', async mode => {
  const { host,guest,target } = await inviting();
  db.eval.mockResolvedValueOnce(1);
  await host.send('invite',target);
  const invitation = guest.read('invitation');
  const pending = Promise.withResolvers<number>();
  db.eval.mockResolvedValueOnce(JSON.stringify({...invitation,host:'ana'}));
  vi.mocked(SupabaseService.getWalletBalance).mockReturnValueOnce(pending.promise);
  if (mode === 'perfil') access.mockResolvedValueOnce(null);
  const answering = guest.send('answer',{id:invitation.id,accept:true});
  await vi.advanceTimersByTimeAsync(0);
  try {
    if (mode === 'pique') tableFixture.state.minPique++;
    if (mode === 'entrada') tableFixture.metadata.minEntry++;
    if (mode === 'vencimiento') vi.setSystemTime(invitation.expires);
    if (mode === 'reserva') tableFixture.state.countdown = 1;
    pending.resolve(800_000);
    await answering;
    expect(guest.read('notice')).toMatch(/venció/);
    expect(guest.read('join')).toBeUndefined();
  } finally {
    tableFixture.state.minPique = 100_000;
    tableFixture.metadata.minEntry = 500_000;
    tableFixture.state.countdown = -1;
  }
});

it('no entrega condiciones obsoletas cuando cambia la entrada mientras se registra la oferta', async () => {
  const { host,guest,target } = await inviting();
  const pending = Promise.withResolvers<number>();
  db.eval.mockReturnValueOnce(pending.promise);
  const work = host.send('invite',target);
  await vi.advanceTimersByTimeAsync(0);
  try {
    tableFixture.metadata.minEntry++;
    pending.resolve(1);
    await work;
    expect(guest.read('invitation')).toBeUndefined();
    expect(host.read('notice')).toMatch(/venció/);
    const [, , , invitationKey, raw] = db.eval.mock.calls[0];
    const previous = JSON.parse(raw);
    expect(db.eval).toHaveBeenNthCalledWith(2,expect.any(String),1,invitationKey,previous.id);
    db.eval.mockResolvedValueOnce(1);
    await host.send('invite',target);
    expect(guest.read('invitation')).toMatchObject({entry:500_001});
    expect(guest.read('invitation').id).not.toBe(previous.id);
  } finally { tableFixture.metadata.minEntry = 500_000; }
});

it('si cambia la búsqueda durante una respuesta no notifica ni revisa el saldo de la nueva', async () => {
  const { host,guest,target } = await inviting();
  db.eval.mockResolvedValueOnce(1);
  await host.send('invite',target);
  const invitation = guest.read('invitation');
  const pending = Promise.withResolvers<string>();
  db.eval.mockReturnValueOnce(pending.promise);
  const answering = guest.send('answer',{id:invitation.id,accept:true});
  await vi.advanceTimersByTimeAsync(0);
  await guest.send('search',false);
  await guest.send('search',true);
  pending.resolve(JSON.stringify({...invitation,host:'ana'}));
  await answering;
  expect(guest.read('answered')).toBeUndefined();
  expect(guest.read('join')).toBeUndefined();
  expect(SupabaseService.getWalletBalance).not.toHaveBeenCalled();
});

it('si falla la escritura de chat informa al emisor sin difundir el texto', async () => {
  const ana = await connect('ana');
  const bob = await connect('bob');
  multi.exec.mockResolvedValueOnce(within).mockResolvedValueOnce([[new Error('almacenamiento'),null]]);
  await ana.send('say','no persistido');
  expect(ana.read('notice')).toMatch(/no está disponible/);
  expect(ana.read('message')).toBeUndefined();
  expect(bob.read('message')).toBeUndefined();
});
