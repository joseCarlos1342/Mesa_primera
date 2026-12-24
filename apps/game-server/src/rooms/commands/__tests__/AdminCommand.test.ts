import { retireVoiceSeat } from '../../../services/voice-removals';
import { rememberDepartedVoice, resolveVoiceAuthorization } from '../../voice-authorization';
import { LiveKitModerationService } from '../../../services/LiveKitModerationService';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { handleDeleteRoom, handleAdminBan, handleAdminKick, handleAdminMute, handleAdminUnmute, handleAdminResolvePlayer, handleSanctionKick } from '../AdminCommand';
import { redis } from '../../../services/redis';

vi.mock('../../../services/redis', () => ({
  redis: { zadd: vi.fn().mockResolvedValue(1), setex: vi.fn().mockResolvedValue('OK'), del: vi.fn().mockResolvedValue(1), call: vi.fn() },
}));

type AdminRoom = Parameters<typeof handleAdminKick>[0];
type AdminPayload = Parameters<typeof handleAdminKick>[2];

interface TestClient {
  sessionId: string;
  leave: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
}

interface TestRoom {
  admin: TestClient;
  spectators: Map<string,TestClient>;
  spectatorAdminIds: Map<string, string>;
  roomId: string;
  state: {
    players: Map<string, ReturnType<typeof player>>;
    lastAction: string;
    phase: string;
  };
  clients: TestClient[];
  clientMap: Map<string, TestClient>;
  mutedPlayerIds: Set<string>;
  removePlayer: ReturnType<typeof vi.fn>;
  cancelActiveHand: ReturnType<typeof vi.fn>;
  targetClient: TestClient;
}

function player(id: string, nickname: string) {
  return { id, nickname, supabaseUserId: `user-${id}` };
}

function client(sessionId: string, overrides: Partial<TestClient> = {}): TestClient {
  return {
    sessionId,
    leave: vi.fn(),
    send: vi.fn(),
    ...overrides,
  };
}

function room(overrides: Partial<TestRoom> = {}): TestRoom {
  const target = player('p1', 'Player 1');
  const players = new Map<string, ReturnType<typeof player>>([['p1', target]]);
  const targetClient = client('p1');

  const admin = client('admin-session');
  return {
    admin,
    spectators: new Map([[admin.sessionId,admin]]),
    spectatorAdminIds: new Map([['admin-session', 'admin-1']]),
    roomId: 'room-1',
    state: {
      players,
      lastAction: '',
      phase: 'LOBBY',
    },
    clients: [targetClient],
    clientMap: new Map<string, ReturnType<typeof client>>([['p1', targetClient]]),
    mutedPlayerIds: new Set<string>(),
    removePlayer: vi.fn(),
    // Por defecto la cancelación no se confirma (fail-closed).
    cancelActiveHand: vi.fn().mockResolvedValue(false),
    targetClient,
    ...overrides,
  };
}

async function kick(r: TestRoom, c: TestClient, message: AdminPayload) {
  await handleAdminKick(r as unknown as AdminRoom, c as unknown as Client, message);
}

async function mute(r: TestRoom, c: TestClient, message: AdminPayload) {
  await handleAdminMute(r as unknown as AdminRoom, c as unknown as Client, message);
}

async function ban(r: TestRoom, c: TestClient, message: AdminPayload) {
  await handleAdminBan(r as unknown as AdminRoom, c as unknown as Client, message);
}

describe('AdminCommand moderation guards', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.REDIS_URL = 'redis://test';
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it.each([kick, ban])('retira la voz creada al reconectar durante la cancelación', async (moderate) => {
    const r = room();
    const admin = r.admin;
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
    r.state.phase = 'PIQUE';
    const pending = Promise.withResolvers<boolean>();
    r.cancelActiveHand.mockReturnValueOnce(pending.promise);
    const removal = moderate(r, admin, { playerId: 'p1' });
    const next = { ...r.state.players.get('p1')!, id: 'new', connected: true };
    r.state.players.delete('p1');
    r.state.players.set('new', next);
    const voice = resolveVoiceAuthorization([next], [], next.supabaseUserId);
    pending.resolve(true);
    await removal;
    expect(r.removePlayer).toHaveBeenCalledWith('new');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(voice).toMatchObject({ identity: remove.mock.calls[0][1] });
  });

  it.each([true, false])('avisa si falla retirar la voz anterior al expulsar desde Mesas, con voz actual %s', async withVoice => {
    const r = room();
    const admin = r.admin;
    const current = Object.assign(r.state.players.get('p1')!, { connected: true });
    const previous = resolveVoiceAuthorization([{ ...current }], [], current.supabaseUserId);
    if (!previous.authorized || previous.role !== 'player') throw new Error('Sin voz anterior');
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant')
      .mockImplementation(async (_, id) => id !== previous.identity);
    await retireVoiceSeat(r, current.supabaseUserId, previous.identity);
    remove.mockClear();
    if (withVoice) resolveVoiceAuthorization([current], [], current.supabaseUserId);
    await kick(r, admin, { playerId: current.id });
    expect(r.removePlayer).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(r.roomId, previous.identity);
    expect(remove).toHaveBeenCalledTimes(withVoice ? 2 : 1);
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', { reason: 'voice_not_confirmed' });
  });

  it('la retirada tardía de voz solo afecta al asiento expulsado y se avisa del fallo', async () => {
    const r = room();
    const admin = r.admin;
    const reply = Promise.withResolvers<boolean>();
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockReturnValueOnce(reply.promise).mockResolvedValueOnce(false);
    const first = Object.assign(r.state.players.get('p1')!, { connected: true });
    const voice = resolveVoiceAuthorization([first], [], first.supabaseUserId);
    const removal = kick(r, admin, { playerId: 'p1' });
    const next = { ...first, id: 'new' };
    r.state.players.set('new', next);
    const admitted = resolveVoiceAuthorization([next], [], next.supabaseUserId);
    reply.resolve(false);
    await removal;
    expect(voice).not.toEqual(admitted);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
    expect(voice).toMatchObject({ identity: remove.mock.calls[0][1] });
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', { reason: 'voice_not_confirmed' });
    expect(redis.zadd).toHaveBeenCalledWith(expect.stringContaining('voice-removals'), 'NX', expect.any(Number),
      JSON.stringify(['room-1', remove.mock.calls[0][1]]));
  });

  it('el mensaje heredado de cierre no puede autorizar devoluciones', async () => {
    const r = room();
    const admin = r.admin;
    const adminControl = vi.fn().mockResolvedValue(true);
    const target = { ...r, adminHandId: 'g1', adminControl } as unknown as AdminRoom;
    await handleDeleteRoom(target, admin as unknown as Client, {});
    expect(adminControl).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', { reason: 'close_not_confirmed' });
  });

  it.each(['kick', 'ban', 'sanción'])('rechaza %s durante una mano si la cancelación no se confirma', async (kind) => {
    const r = room();
    r.state.phase = 'APUESTA_4_CARTAS';
    const admin = r.admin;
    if (kind === 'kick') await kick(r, admin, { playerId: 'p1' });
    else if (kind === 'ban') await ban(r, admin, { playerId: 'p1' });
    else {
      vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }) as never);
      await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
      expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', expect.objectContaining({ requestId: 'req', kicked: false }));
    }
    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.cancelActiveHand).toHaveBeenCalledWith('p1', expect.any(String));
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', expect.objectContaining({ reason: 'active_hand_requires_manual_review' }));
  });

  it.each(['kick', 'ban', 'sanción'])('%s en mano activa cancela la mano y después retira al jugador', async (kind) => {
    const r = room();
    r.state.phase = 'APUESTA_4_CARTAS';
    vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
    const order: string[] = [];
    r.cancelActiveHand.mockImplementation(async () => { order.push('cancel'); return true; });
    r.removePlayer.mockImplementation(() => { order.push('remove'); });
    const admin = r.admin;
    if (kind === 'kick') await kick(r, admin, { playerId: 'p1' });
    else if (kind === 'ban') await ban(r, admin, { playerId: 'p1' });
    else {
      vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }) as never);
      await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
      expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', expect.objectContaining({ requestId: 'req', kicked: true }));
    }
    expect(order).toEqual(['cancel', 'remove']);
    expect(r.targetClient.leave).toHaveBeenCalledWith(kind === 'ban' ? 4002 : 4403, expect.any(String));
    expect(admin.send).not.toHaveBeenCalledWith('admin:moderation-blocked', expect.anything());
  });

  it('no retira si el jugador ya no está tras cancelar la mano', async () => {
    const r = room();
    r.state.phase = 'PIQUE';
    r.cancelActiveHand.mockImplementation(async () => { r.state.players.delete('p1'); return true; });
    await kick(r, r.admin, { playerId: 'p1' });
    expect(r.removePlayer).not.toHaveBeenCalled();
  });

  it('si el infractor se reconecta durante la cancelación, retira la sesión nueva', async () => {
    const r = room();
    r.state.phase = 'PIQUE';
    const fresh = client('p1-new');
    r.cancelActiveHand.mockImplementation(async () => {
      const old = r.state.players.get('p1')!;
      r.state.players.delete('p1');
      r.state.players.set('p1-new', { ...old, id: 'p1-new' });
      r.clients = [fresh];
      return true;
    });
    await kick(r, r.admin, { playerId: 'p1' });
    expect(r.removePlayer).toHaveBeenCalledWith('p1-new');
    expect(fresh.leave).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it('en LOBBY no cancela ninguna mano', async () => {
    const r = room();
    await kick(r, r.admin, { playerId: 'p1' });
    expect(r.cancelActiveHand).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
  });

  it('emite comprobante opaco solo para espectador autorizado', async () => {
    const r = room();
    const admin = r.admin;
    const outsider = client('player-session');
    Object.assign(r.state.players.get('p1')!, { cards: 'carta-secreta', deviceId: 'dispositivo-privado' });
    await handleAdminResolvePlayer(r as unknown as AdminRoom, outsider as unknown as Client, { playerId: 'p1', requestId: 'req-1' });
    expect(outsider.send).not.toHaveBeenCalled();
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: 'req-1' });
    expect(admin.send).toHaveBeenCalledWith('admin:player-identity', { playerId: 'p1', requestId: 'req-1', receipt: expect.any(String) });
    expect(redis.setex).toHaveBeenCalledWith(expect.stringMatching(/^sanction-receipt:/), 30, JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }));
    expect(r.targetClient.send).not.toHaveBeenCalled();
    r.state.players.delete('p1');
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: 'req-2' });
    expect(admin.send).toHaveBeenLastCalledWith('admin:player-identity', { playerId: 'p1', requestId: 'req-2', receipt: '' });
  });

  it('expulsa la sesión nueva de la identidad sancionada y confirma', async () => {
    const r = room();
    const admin = r.admin;
    r.state.players.delete('p1');
    r.state.players.set('p2', { ...player('p2', 'Player 1'), supabaseUserId: 'user-p1' });
    const newClient = client('p2');
    r.clients = [newClient];
    vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }) as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
    expect(newClient.leave).toHaveBeenCalledWith(4403, 'Kicked by admin');
    expect(r.removePlayer).toHaveBeenCalledWith('p2');
    expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: true, voiceRemoved: false });
  });

  it('no expulsa con comprobante de otra sala, ausente, ni con cliente no autorizado', async () => {
    const r = room();
    const admin = r.admin;
    const outsider = client('player-session');
    const payload = { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' };
    vi.mocked(redis.call).mockReset();
    await handleSanctionKick(r as unknown as AdminRoom, outsider as unknown as Client, payload);
    expect(redis.call).not.toHaveBeenCalled();
    vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'otra', userId: 'user-p1' }) as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: false });
    vi.mocked(redis.call).mockResolvedValueOnce(null as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
  });

  it('no confirma expulsión si el jugador ya salió o Redis falla', async () => {
    const r = room();
    const admin = r.admin;
    const payload = { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' };
    r.state.players.clear();
    vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }) as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: false });
    vi.mocked(redis.call).mockRejectedValueOnce(new Error('Redis unavailable'));
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    expect(admin.send).toHaveBeenCalledTimes(2);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: false });
    expect(r.removePlayer).not.toHaveBeenCalled();
  });

  it.each([false, true])('revoca la voz usando la identidad verificada tras otra salida sin voz (%s)', async (rejoined) => {
    const r = room();
    const admin = r.admin;
    const previous = { ...r.state.players.get('p1')!, connected: true };
    const voice = resolveVoiceAuthorization([previous], [], previous.supabaseUserId);
    rememberDepartedVoice(r, previous);
    if (rejoined) rememberDepartedVoice(r, { ...previous });
    r.state.players.clear();
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
    vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' }) as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(voice).toMatchObject({ identity: remove.mock.calls[0][1] });
    expect(remove.mock.calls[0][1]).not.toBe(previous.supabaseUserId);
    expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: true });
  });

  it('una sanción tardía exige retirar las dos conexiones de voz anteriores', async () => {
    const r = room();
    const admin = r.admin;
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant');
    const first = { ...r.state.players.get('p1')!, connected: true };
    const next = { ...first };
    const a = resolveVoiceAuthorization([first], [], first.supabaseUserId);
    const b = resolveVoiceAuthorization([next], [], next.supabaseUserId);
    if (!a.authorized || a.role !== 'player' || !b.authorized || b.role !== 'player') throw new Error('Sin asiento');
    rememberDepartedVoice(r, first);
    remove.mockImplementation(async (_, identity) => identity === b.identity);
    await retireVoiceSeat(r, first.supabaseUserId, a.identity);
    rememberDepartedVoice(r, next);
    r.state.players.clear();
    const proof = JSON.stringify({ adminId: 'admin-1', roomId: r.roomId, userId: first.supabaseUserId });
    const payload = { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' };
    for (const confirmed of [false, true]) {
      remove.mockClear();
      if (confirmed) remove.mockResolvedValue(true);
      vi.mocked(redis.call).mockResolvedValueOnce(proof as never);
      await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
      expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', {
        requestId: 'req', kicked: false, voiceRemoved: confirmed,
      });
      expect(remove).toHaveBeenCalledWith(r.roomId, a.identity);
      expect(remove).toHaveBeenCalledWith(r.roomId, b.identity);
    }
    expect(r.removePlayer).not.toHaveBeenCalled();
  });

  it('no consume el mandato mientras la sala está en recuperación', async () => {
    const r = room();
    Object.assign(r, { recoveryLocked: true });
    const admin = r.admin;
    vi.mocked(redis.call).mockClear();
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
    expect(redis.call).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: false });
  });

  it('no emite comprobante de sanción si la sala está en recuperación', async () => {
    const r = room();
    Object.assign(r, { recoveryLocked: true });
    const admin = r.admin;
    vi.mocked(redis.setex).mockClear();
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: 'req' });
    expect(redis.setex).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:player-identity', { playerId: 'p1', requestId: 'req', receipt: '' });
  });

  it('permite reintentar el mandato sin retirar dos veces al jugador', async () => {
    const r = room();
    const admin = r.admin;
    r.removePlayer.mockImplementation((id: string) => r.state.players.delete(id));
    const proof = JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' });
    vi.mocked(redis.call).mockResolvedValueOnce(proof as never).mockResolvedValueOnce(proof as never);
    const payload = { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' };
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, payload);
    expect(redis.call).toHaveBeenCalledWith('GET', `sanction-kick:admin-1:${payload.token}`);
    expect(r.removePlayer).toHaveBeenCalledTimes(1);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: true, voiceRemoved: false });
  });

  it('no confirma una retirada anterior para un mandato diferente', async () => {
    const r = room();
    const admin = r.admin;
    r.removePlayer.mockImplementation((id: string) => r.state.players.delete(id));
    const proof = JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' });
    vi.mocked(redis.call).mockResolvedValueOnce(proof as never).mockResolvedValueOnce(proof as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: '1' });
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159742', requestId: '2' });
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', { requestId: '2', kicked: false, voiceRemoved: false });
  });

  it('no entrega un comprobante si el espectador se desconecta antes de terminar Redis', async () => {
    const r = room();
    const admin = r.admin;
    let release!: () => void;
    vi.mocked(redis.setex).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve('OK'); }) as never);
    const pending = handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: 'req' });
    r.spectators.delete('admin-session');
    release();
    await pending;
    expect(admin.send).not.toHaveBeenCalled();
  });

  it('consulta el roster actual tras reconexión e ignora entradas malformadas', async () => {
    const r = room();
    const admin = r.admin;
    r.state.players.delete('p1');
    r.state.players.set('p2', player('p2', 'Player 1'));
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: '1' });
    expect(admin.send).toHaveBeenLastCalledWith('admin:player-identity', { playerId: 'p1', requestId: '1', receipt: '' });
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p2', requestId: '2' });
    expect(admin.send).toHaveBeenLastCalledWith('admin:player-identity', { playerId: 'p2', requestId: '2', receipt: expect.any(String) });
    admin.send.mockClear();
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: {}, requestId: '2' });
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p2', requestId: 'x'.repeat(129) });
    expect(admin.send).not.toHaveBeenCalled();
  });

  it('ignora kick si el cliente no es admin', async () => {
    const r = room();

    await kick(r, client('player-session'), { playerId: 'p1' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.state.lastAction).toBe('');
  });

  it('kick cierra con el código privado 4403 y elimina al jugador', async () => {
    const r = room();

    await kick(r, r.admin, { playerId: 'p1' });

    expect(r.targetClient.leave).toHaveBeenCalledWith(4403, 'Kicked by admin');
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
  });

  it('ignora kick si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = r.admin;

    await kick(r, admin, {});
    await kick(r, admin, { playerId: 'missing-player' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.state.lastAction).toBe('');
  });

  it('kick elimina al jugador aunque no exista cliente conectado', async () => {
    const r = room({ clients: [] });

    await kick(r, r.admin, { playerId: 'p1' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
    expect(r.state.lastAction).toBe('Player 1 fue retirado por el admin');
  });

  it('mute usa la razón por defecto cuando el admin no envía una', async () => {
    const r = room();

    await mute(r, r.admin, { playerId: 'p1' });

    expect(r.targetClient.send).toHaveBeenCalledWith('admin:muted', {
      reason: 'Silenciado por admin',
      muted: true,
    });
    expect(r.mutedPlayerIds).toEqual(new Set(['user-p1']));
  });

  it('ignora mute si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = r.admin;

    await mute(r, admin, {});
    await mute(r, admin, { playerId: 'missing-player', reason: 'spam' });

    expect(r.targetClient.send).not.toHaveBeenCalled();
  });

  it('mute no falla si el jugador no tiene cliente conectado', async () => {
    const r = room({ clientMap: new Map() });

    await mute(r, r.admin, { playerId: 'p1', reason: 'spam' });

    expect(r.targetClient.send).not.toHaveBeenCalled();
  });

  it('ignora ban si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = r.admin;

    await ban(r, admin, {});
    await ban(r, admin, { playerId: 'missing-player' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.state.lastAction).toBe('');
  });

  it('avisa si falla la retirada por cuenta al banear y no encola esa identidad', async () => {
    const r = room();
    const admin = r.admin;
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(false);
    vi.mocked(redis.zadd).mockClear();
    await ban(r, admin, { playerId: 'p1' });
    expect(remove).toHaveBeenCalledExactlyOnceWith(r.roomId, 'user-p1');
    expect(redis.zadd).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', { reason: 'voice_not_confirmed' });
    expect(r.removePlayer).toHaveBeenCalledTimes(1);
  });

  it('ban elimina al jugador aunque no exista cliente conectado', async () => {
    const r = room({ clients: [] });
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);

    await ban(r, r.admin, { playerId: 'p1' });

    expect(remove).toHaveBeenCalledExactlyOnceWith(r.roomId, 'user-p1');

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
    expect(r.state.lastAction).toBe('Player 1 fue baneado de la mesa');
  });
});

describe('Identidad al confirmar la moderación', () => {
  const payload = {token:'1343c387-dc30-4617-a4ca-b66eba26676f',requestId:'orden'};
  const proof = JSON.stringify({adminId:'admin-1',roomId:'room-1',userId:'user-p1'});
  let r: TestRoom;
  let admin: TestClient;
  let mesa: AdminRoom;
  let sender: Client;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('REDIS_URL','redis://test');
    r = room();
    admin = r.admin;
    mesa = r as unknown as AdminRoom;
    sender = admin as unknown as Client;
    vi.mocked(redis.call).mockReset().mockResolvedValue(proof as never);
    vi.spyOn(LiveKitModerationService,'removeParticipant').mockResolvedValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.mocked(redis.call).mockReset();
  });

  it('un espectador sin identidad administrativa no recibe el comprobante', async () => {
    r.spectatorAdminIds.clear();
    await handleAdminResolvePlayer(mesa,sender,{playerId:'p1',requestId:'orden'});
    expect(redis.setex).not.toHaveBeenCalled();
    expect(admin.send).not.toHaveBeenCalled();
  });

  it.each([{}, {requestId:''}, {requestId:'x'.repeat(129)}, {token:1}, {token:'caducado'}])(
    'descarta mandatos incompletos sin consultar Redis (%j)', async fields => {
      const input = Object.keys(fields).length ? {...payload,...fields} : {};
      await handleSanctionKick(mesa,sender,input);
      expect(redis.call).not.toHaveBeenCalled();
      expect(r.removePlayer).not.toHaveBeenCalled();
      expect(admin.send).not.toHaveBeenCalled();
    },
  );

  it.each(['desconexión','otro administrador','recuperación','sin asiento'])(
    'completa el mandato sin enviar acuses a otra sesión tras cancelar (%s)', async change => {
      r.state.phase = 'PIQUE';
      r.cancelActiveHand.mockImplementationOnce(async () => {
        if (change === 'desconexión') r.spectators.clear();
        if (change === 'otro administrador') r.spectatorAdminIds.set(admin.sessionId, 'otro');
        if (change === 'recuperación') mesa.recoveryLocked = true;
        if (change === 'sin asiento') r.state.players.clear();
        return true;
      });
      await handleSanctionKick(mesa,sender,payload);
      expect(r.cancelActiveHand).toHaveBeenCalledOnce();
      if (change === 'desconexión' || change === 'otro administrador') {
        expect(r.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
        expect(admin.send).not.toHaveBeenCalled();
        return;
      }
      expect(r.removePlayer).not.toHaveBeenCalled();
      expect(r.targetClient.leave).not.toHaveBeenCalled();
      expect(LiveKitModerationService.removeParticipant).not.toHaveBeenCalled();
      expect(admin.send).toHaveBeenCalledExactlyOnceWith('admin:sanction-kick-result',
        {requestId:'orden',kicked:false,voiceRemoved:false});
    },
  );

  it.each([false,true])('dos confirmaciones simultáneas retiran un solo asiento (voz %s)', async withVoice => {
    r.state.phase = 'PIQUE';
    const target = Object.assign(r.state.players.get('p1')!, {connected:true});
    if (withVoice) resolveVoiceAuthorization([target], [], target.supabaseUserId);
    const entered = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<boolean>();
    r.cancelActiveHand.mockImplementationOnce(() => {
      entered.resolve();
      return delayed.promise;
    }).mockResolvedValueOnce(true);
    const first = handleSanctionKick(mesa,sender,payload);
    await entered.promise;
    await handleSanctionKick(mesa,sender,{...payload,requestId:'segunda'});
    delayed.resolve(true);
    await first;
    expect(r.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
    expect(r.targetClient.leave).toHaveBeenCalledExactlyOnceWith(4403,'Kicked by admin');
    expect(LiveKitModerationService.removeParticipant).toHaveBeenCalledTimes(withVoice ? 1 : 0);
    for (const requestId of ['orden','segunda']) {
      expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result',{requestId,kicked:true,voiceRemoved:withVoice});
    }
  });

  it('un comprobante local expira a los treinta segundos sin duplicar la expulsión', async () => {
    vi.useFakeTimers();
    await handleSanctionKick(mesa,sender,payload);
    r.state.players.clear();
    vi.advanceTimersByTime(29_999);
    await handleSanctionKick(mesa,sender,payload);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',expect.objectContaining({kicked:true}));
    vi.advanceTimersByTime(1);
    await handleSanctionKick(mesa,sender,payload);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',expect.objectContaining({kicked:false}));
    expect(r.removePlayer).toHaveBeenCalledOnce();
  });

  it.each([kick,ban])('sin identidad estable no retira al sustituto del mismo asiento (%s)', async moderate => {
    r.state.phase = 'PIQUE';
    r.state.players.get('p1')!.supabaseUserId = '';
    r.cancelActiveHand.mockImplementationOnce(async () => {
      r.state.players.set('p1',player('p1','Otra persona'));
      return true;
    });
    await moderate(r,admin,{playerId:'p1'});
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.targetClient.leave).not.toHaveBeenCalled();
  });

  it.each([true,false])('si el objetivo ya salió no aplica un baneo a otro usuario (identidad %s)', async identified => {
    r.state.phase = 'PIQUE';
    if (!identified) r.state.players.get('p1')!.supabaseUserId = '';
    r.cancelActiveHand.mockImplementationOnce(async () => {r.state.players.clear();return true;});
    await ban(r, admin, {playerId:'p1'});
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.targetClient.leave).not.toHaveBeenCalled();
  });

  it.each(['sin Redis','sin cuenta'])('no silencia sin poder asociar el registro (%s)', async mode => {
    if (mode === 'sin cuenta') r.state.players.get('p1')!.supabaseUserId = '';
    else vi.stubEnv('REDIS_URL',undefined);
    await handleAdminMute(mesa,sender,{playerId:'p1'});
    expect(redis.setex).not.toHaveBeenCalled();
    expect(r.mutedPlayerIds.size).toBe(0);
    expect(r.targetClient.send).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledExactlyOnceWith('admin:mute-failed',{playerId:'p1'});
  });

  it('un observador que perdió el transporte no interrumpe la notificación del silencio', async () => {
    const disconnected = client('cerrado');
    Reflect.deleteProperty(disconnected, 'send');
    r.spectators = new Map([[disconnected.sessionId, disconnected], [admin.sessionId, admin]]);
    vi.spyOn(LiveKitModerationService,'muteParticipant').mockResolvedValue(true);
    await handleAdminMute(mesa,sender,{playerId:'p1'});
    expect(admin.send).toHaveBeenCalledExactlyOnceWith('admin:moderation-state',{mutedPlayerIds:['p1']});
    expect(r.targetClient.send).toHaveBeenCalledWith('admin:muted', expect.objectContaining({ muted: true }));
  });

  it.each(['intruso','sin objetivo','ausente','sin Redis','sin cuenta'])('reactivación inválida (%s)', async mode => {
    if (mode === 'intruso') r.spectators.clear();
    if (mode === 'ausente') r.state.players.clear();
    if (mode === 'sin cuenta') r.state.players.get('p1')!.supabaseUserId = '';
    if (mode === 'sin Redis') vi.stubEnv('REDIS_URL',undefined);
    r.mutedPlayerIds.add('user-p1');
    await handleAdminUnmute(mesa,sender,mode === 'sin objetivo' ? {} : {playerId:'p1'});
    expect(redis.del).not.toHaveBeenCalled();
    expect(r.mutedPlayerIds.has('user-p1')).toBe(true);
    expect(r.targetClient.send).not.toHaveBeenCalled();
    if (mode === 'sin cuenta' || mode === 'sin Redis') {
      expect(admin.send).toHaveBeenCalledWith('admin:unmute-failed',{playerId:'p1'});
    } else expect(admin.send).not.toHaveBeenCalled();
  });

  it.each(['mute','unmute'])('si se pierde al titular en Redis no toca la voz del sustituto (%s)', async mode => {
    const replace = () => {r.state.players.set('p1',player('nueva','Otro'));};
    const silence = vi.spyOn(LiveKitModerationService, 'muteParticipant');
    const unmute = vi.spyOn(LiveKitModerationService, 'unmuteParticipant');
    if (mode === 'mute') {
      vi.mocked(redis.setex).mockImplementationOnce(async () => {replace();return 'OK' as const;});
      await handleAdminMute(mesa,sender,{playerId:'p1'});
    } else {
      vi.mocked(redis.del).mockImplementationOnce(async () => {replace();return 1;});
      await handleAdminUnmute(mesa,sender,{playerId:'p1'});
    }
    expect(silence).not.toHaveBeenCalled();
    expect(unmute).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:'+mode+'-failed',{playerId:'p1'});
    expect(r.targetClient.send).not.toHaveBeenCalled();
  });

  it.each(['Redis','LiveKit'])('el fallo de %s impide confirmar el silencio', async service => {
    const silence = vi.spyOn(LiveKitModerationService, 'muteParticipant').mockRejectedValue(Error('fallo'));
    if (service === 'Redis') vi.mocked(redis.setex).mockRejectedValueOnce(Error('fallo'));
    await handleAdminMute(mesa,sender,{playerId:'p1'});
    expect(silence).toHaveBeenCalledTimes(service === 'Redis'?0:1);
    expect(admin.send).toHaveBeenCalledWith('admin:mute-failed',{playerId:'p1'});
    expect(r.mutedPlayerIds.has('user-p1')).toBe(service === 'LiveKit');
  });

  it('no da por reactivado el audio sin confirmación de LiveKit', async () => {
    vi.spyOn(LiveKitModerationService, 'unmuteParticipant').mockRejectedValue(Error('fallo'));
    await handleAdminUnmute(mesa,sender,{playerId:'p1'});
    expect(admin.send).toHaveBeenCalledWith('admin:unmute-failed',{playerId:'p1'});
    expect(r.targetClient.send).toHaveBeenCalledExactlyOnceWith('admin:unmuted',{playerId:'p1'});
  });

  it.each([kick,ban])('solo retira el asiento anónimo original (%s)', async moderate => {
    r.state.players.get('p1')!.supabaseUserId = '';
    await moderate(r,admin,{playerId:'p1'});
    expect(r.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
    expect(r.targetClient.leave).toHaveBeenCalledOnce();
  });

  it.each([kick,ban])('no ejecuta la baja si cambia la autoridad durante la cancelación (%s)', async moderate => {
    r.state.phase = 'GUERRA';
    r.cancelActiveHand.mockImplementationOnce(async () => {
      r.spectatorAdminIds.set(admin.sessionId,'otro');
      return true;
    });
    await moderate(r,admin,{playerId:'p1'});
    expect(r.cancelActiveHand).toHaveBeenCalledOnce();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(admin.send).not.toHaveBeenCalled();
  });

  it.each([handleAdminMute, handleAdminUnmute, handleAdminBan, handleAdminKick])(
    'descarta un mensaje vacío en %s', async moderate => {
      await moderate(mesa, sender, null as unknown as AdminPayload);
      expect(redis.setex).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
      expect(r.removePlayer).not.toHaveBeenCalled();
      expect(r.targetClient.send).not.toHaveBeenCalled();
    },
  );


  it.each(['sin administrador','transporte sustituido'])('no admite órdenes de un emisor inválido (%s)', async reason => {
    if (reason === 'sin administrador') r.spectatorAdminIds.clear();
    else r.spectators.set(admin.sessionId,client(admin.sessionId));
    for (const command of [handleAdminKick,handleAdminBan,handleAdminMute,handleAdminUnmute]) {
      await command(mesa,sender,{playerId:'p1'});
    }
    await handleAdminResolvePlayer(mesa,sender,{playerId:'p1',requestId:'orden'});
    await handleSanctionKick(mesa,sender,payload);
    expect(redis.call).not.toHaveBeenCalled();
    expect(redis.setex).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(admin.send).not.toHaveBeenCalled();
  });

  it.each([true,false])('repite solo una retirada de voz que quedó sin confirmar (acuse inicial %s)', async success => {
    const target = Object.assign(r.state.players.get('p1')!, {connected:true});
    resolveVoiceAuthorization([target], [], target.supabaseUserId);
    const remove = vi.mocked(LiveKitModerationService.removeParticipant).mockResolvedValueOnce(success);
    r.removePlayer.mockImplementation((id:string) => r.state.players.delete(id));
    await handleSanctionKick(mesa,sender,payload);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',
      {requestId:'orden',kicked:true,voiceRemoved:success});
    await handleSanctionKick(mesa,sender,payload);
    expect(r.removePlayer).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledTimes(success ? 1 : 2);
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',
      {requestId:'orden',kicked:true,voiceRemoved:true});
  });


  it('un mandato ya confirmado no se reutiliza con otra identidad', async () => {
    await handleSanctionKick(mesa,sender,payload);
    const second = player('p2','Otra');
    r.state.players.set('p2',second);
    vi.mocked(redis.call).mockResolvedValueOnce(JSON.stringify({
      adminId:'admin-1',roomId:'room-1',userId:second.supabaseUserId,
    }) as never);
    admin.send.mockClear();
    await handleSanctionKick(mesa,sender,payload);
    expect(r.removePlayer).toHaveBeenCalledExactlyOnceWith('p1');
    expect(admin.send).not.toHaveBeenCalled();
  });

  it('la sanción en recuperación no retira una voz de reemplazo', async () => {
    r.state.phase = 'GUERRA';
    const previous = Object.assign(player('old','Anterior'), {connected:true,supabaseUserId:'user-p1'});
    resolveVoiceAuthorization([previous], [], previous.supabaseUserId);
    rememberDepartedVoice(r, previous);
    r.cancelActiveHand.mockImplementationOnce(async () => {
      mesa.recoveryLocked = true;
      return true;
    });
    await handleSanctionKick(mesa,sender,payload);
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(LiveKitModerationService.removeParticipant).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result',
      {requestId:'orden',kicked:false,voiceRemoved:false});
  });

});
