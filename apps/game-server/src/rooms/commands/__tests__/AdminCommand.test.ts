import { rememberDepartedVoice, resolveVoiceAuthorization } from '../../voice-authorization';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { handleDeleteRoom, handleAdminBan, handleAdminKick, handleAdminMute, handleAdminResolvePlayer, handleSanctionKick } from '../AdminCommand';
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
  spectators: Set<string>;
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

  return {
    spectators: new Set<string>(['admin-session']),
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
    const admin = client('admin-session');
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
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
    const admin = client('admin-session');
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
    const { retireVoiceSeat } = await import('../../../services/voice-removals');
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
    const admin = client('admin-session');
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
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
    const admin = client('admin-session');
    const adminControl = vi.fn().mockResolvedValue(true);
    const target = { ...room(), adminHandId: 'g1', adminControl } as unknown as AdminRoom;
    await handleDeleteRoom(target, admin as unknown as Client, {});
    expect(adminControl).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:moderation-blocked', { reason: 'close_not_confirmed' });
  });

  it.each(['kick', 'ban', 'sanción'])('rechaza %s durante una mano si la cancelación no se confirma', async (kind) => {
    const r = room();
    r.state.phase = 'APUESTA_4_CARTAS';
    const admin = client('admin-session');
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
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
    vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);
    const order: string[] = [];
    r.cancelActiveHand.mockImplementation(async () => { order.push('cancel'); return true; });
    r.removePlayer.mockImplementation(() => { order.push('remove'); });
    const admin = client('admin-session');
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
    await kick(r, client('admin-session'), { playerId: 'p1' });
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
    await kick(r, client('admin-session'), { playerId: 'p1' });
    expect(r.removePlayer).toHaveBeenCalledWith('p1-new');
    expect(fresh.leave).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it('en LOBBY no cancela ninguna mano', async () => {
    const r = room();
    await kick(r, client('admin-session'), { playerId: 'p1' });
    expect(r.cancelActiveHand).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
  });

  it('emite comprobante opaco solo para espectador autorizado', async () => {
    const r = room();
    const admin = client('admin-session');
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
    const admin = client('admin-session');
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
    const admin = client('admin-session');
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
    const admin = client('admin-session');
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
    const admin = client('admin-session');
    const previous = { ...r.state.players.get('p1')!, connected: true };
    const voice = resolveVoiceAuthorization([previous], [], previous.supabaseUserId);
    rememberDepartedVoice(r, previous);
    if (rejoined) rememberDepartedVoice(r, { ...previous });
    r.state.players.clear();
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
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
    const admin = client('admin-session');
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
    const { retireVoiceSeat } = await import('../../../services/voice-removals');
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
    const admin = client('admin-session');
    vi.mocked(redis.call).mockClear();
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: 'req' });
    expect(redis.call).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:sanction-kick-result', { requestId: 'req', kicked: false, voiceRemoved: false });
  });

  it('no emite comprobante de sanción si la sala está en recuperación', async () => {
    const r = room();
    Object.assign(r, { recoveryLocked: true });
    const admin = client('admin-session');
    vi.mocked(redis.setex).mockClear();
    await handleAdminResolvePlayer(r as unknown as AdminRoom, admin as unknown as Client, { playerId: 'p1', requestId: 'req' });
    expect(redis.setex).not.toHaveBeenCalled();
    expect(admin.send).toHaveBeenCalledWith('admin:player-identity', { playerId: 'p1', requestId: 'req', receipt: '' });
  });

  it('permite reintentar el mandato sin retirar dos veces al jugador', async () => {
    const r = room();
    const admin = client('admin-session');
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
    const admin = client('admin-session');
    r.removePlayer.mockImplementation((id: string) => r.state.players.delete(id));
    const proof = JSON.stringify({ adminId: 'admin-1', roomId: 'room-1', userId: 'user-p1' });
    vi.mocked(redis.call).mockResolvedValueOnce(proof as never).mockResolvedValueOnce(proof as never);
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159741', requestId: '1' });
    await handleSanctionKick(r as unknown as AdminRoom, admin as unknown as Client, { token: 'a3f9b171-0b89-4ee0-9c99-a1cbd6159742', requestId: '2' });
    expect(admin.send).toHaveBeenLastCalledWith('admin:sanction-kick-result', { requestId: '2', kicked: false, voiceRemoved: false });
  });

  it('no entrega un comprobante si el espectador se desconecta antes de terminar Redis', async () => {
    const r = room();
    const admin = client('admin-session');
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
    const admin = client('admin-session');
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

    await kick(r, client('admin-session'), { playerId: 'p1' });

    expect(r.targetClient.leave).toHaveBeenCalledWith(4403, 'Kicked by admin');
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
  });

  it('ignora kick si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = client('admin-session');

    await kick(r, admin, {});
    await kick(r, admin, { playerId: 'missing-player' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.state.lastAction).toBe('');
  });

  it('kick elimina al jugador aunque no exista cliente conectado', async () => {
    const r = room({ clients: [] });

    await kick(r, client('admin-session'), { playerId: 'p1' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
    expect(r.state.lastAction).toBe('Player 1 fue retirado por el admin');
  });

  it('mute usa la razón por defecto cuando el admin no envía una', async () => {
    const r = room();

    await mute(r, client('admin-session'), { playerId: 'p1' });

    expect(r.targetClient.send).toHaveBeenCalledWith('admin:muted', {
      reason: 'Silenciado por admin',
      muted: true,
    });
    expect(r.mutedPlayerIds).toEqual(new Set(['user-p1']));
  });

  it('ignora mute si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = client('admin-session');

    await mute(r, admin, {});
    await mute(r, admin, { playerId: 'missing-player', reason: 'spam' });

    expect(r.targetClient.send).not.toHaveBeenCalled();
  });

  it('mute no falla si el jugador no tiene cliente conectado', async () => {
    const r = room({ clientMap: new Map() });

    await mute(r, client('admin-session'), { playerId: 'p1', reason: 'spam' });

    expect(r.targetClient.send).not.toHaveBeenCalled();
  });

  it('ignora ban si falta playerId o el jugador objetivo no existe', async () => {
    const r = room();
    const admin = client('admin-session');

    await ban(r, admin, {});
    await ban(r, admin, { playerId: 'missing-player' });

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).not.toHaveBeenCalled();
    expect(r.state.lastAction).toBe('');
  });

  it('avisa si falla la retirada por cuenta al banear y no encola esa identidad', async () => {
    const r = room();
    const admin = client('admin-session');
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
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
    const { LiveKitModerationService } = await import('../../../services/LiveKitModerationService');
    const remove = vi.spyOn(LiveKitModerationService, 'removeParticipant').mockResolvedValue(true);

    await ban(r, client('admin-session'), { playerId: 'p1' });

    expect(remove).toHaveBeenCalledExactlyOnceWith(r.roomId, 'user-p1');

    expect(r.targetClient.leave).not.toHaveBeenCalled();
    expect(r.removePlayer).toHaveBeenCalledWith('p1');
    expect(r.state.lastAction).toBe('Player 1 fue baneado de la mesa');
  });
});
