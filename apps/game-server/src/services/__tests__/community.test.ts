import { afterEach, expect, it, vi } from 'vitest';
import type { MesaRoom } from '../../rooms/MesaRoom';
import { communitySeats, invitationTable, updateCommunityTable } from '../community-tables';
import { chatText } from '../community-store';
import { enterVoice, leaveVoice } from '../community-voice';
import { clearPreviousVoices, retireVoiceSeat } from '../voice-removals';

vi.mock('../voice-removals', () => ({
  retireVoiceSeat: vi.fn(async () => true), clearPreviousVoices: vi.fn(async () => true),
}));

const player = { supabaseUserId: 'a', connected: true };
const room = {
  roomId: 'room', state: { players: new Map([['p1', player]]), phase: 'LOBBY', countdown: -1,
    maxPlayers: 3, minPique: 500_000 },
  metadata: { tableName: 'Club', minEntry: 5_000_000 },
};
function publish(disposed = false) { updateCommunityTable(room as unknown as MesaRoom, disposed); }
afterEach(() => {
  publish(true);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('una reserva desconectada bloquea el chat sin contar como conexión', () => {
  publish();
  expect(communitySeats().connected.size).toBe(1);
  player.connected = false;
  publish();
  expect(communitySeats()).toEqual({ connected: new Set(), reserved: new Set(['a']) });
  expect(invitationTable('room', 'a')).toBeNull();
  player.connected = true;
  room.state.players.set('p2', { ...player });
  expect(communitySeats().connected.size).toBe(1);
  room.state.players.delete('p2');
  publish(true);
  expect(communitySeats().reserved.size).toBe(0);
});

it('solo invita el anfitrión conectado con cupo y antes de la cuenta atrás', () => {
  publish();
  expect(invitationTable('room', 'b')).toBeNull();
  expect(invitationTable('room', 'a')).toEqual({ roomId: 'room', table: 'Club', entry: 5_000_000, pique: 500_000 });
  room.state.maxPlayers = 1;
  expect(invitationTable('room', 'a')).toBeNull();
  room.state.maxPlayers = 3;
  room.state.countdown = 1;
  expect(invitationTable('room', 'a')).toBeNull();
  room.state.countdown = -1;
  room.state.phase = 'PIQUE';
  expect(invitationTable('room', 'a')).toBeNull();
  room.state.phase = 'LOBBY';
});

it('valida texto plano, límites y caracteres de control', () => {
  for (const value of [null, {}, '   ', 'a'.repeat(301), 'a\0b', '\u202eph']) expect(chatText(value)).toBeNull();
  expect(chatText('  ¿Quién\n juega?  ')).toBe('¿Quién juega?');
  expect(chatText('🎴'.repeat(300))).toHaveLength(600);
});

function voiceConfig() {
  vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo');
  vi.stubEnv('MESA_BETA_LIVEKIT_URL', 'wss://voice.example.test');
  vi.stubEnv('LIVEKIT_URL', 'wss://voice.example.test');
  vi.stubEnv('LIVEKIT_API_KEY', 'local');
  vi.stubEnv('LIVEKIT_API_SECRET', 'test'.repeat(12));
  return { name: 'Ana', key: 'alias', avatar: null };
}

it('la voz solo permite micrófono y se revoca una sola vez por identidad', async () => {
  const profile = voiceConfig();
  vi.mocked(retireVoiceSeat).mockClear();
  const result = await enterVoice('a', profile, () => true);
  expect(result?.seat).toMatch(/^seat-/);
  const claims = JSON.parse(Buffer.from(result!.token.split('.')[1], 'base64url').toString());
  expect(claims.video).toMatchObject({ room: expect.stringMatching(/^community-/), canPublishData: false,
    canPublishSources: ['microphone'], canSubscribe: true });
  expect(claims.sub).toBe(result!.seat);
  expect(await enterVoice('a', profile, () => true)).toBeNull();
  await leaveVoice('a', result!.seat);
  await leaveVoice('a', result!.seat);
  expect(retireVoiceSeat).toHaveBeenCalledTimes(1);
});

it('ignora plazas sin identidad al contar los asientos de comunidad', () => {
  room.state.players.set('incompleto', {supabaseUserId:'',connected:true});
  try {
    publish();
    expect(communitySeats()).toEqual({connected:new Set(['a']),reserved:new Set(['a'])});
  } finally { room.state.players.delete('incompleto'); }
});

it.each(['limpieza','antes de emitir','después de emitir'])('libera la reserva de voz tras un fallo en %s', async mode => {
  const profile = voiceConfig();
  if (mode === 'limpieza') vi.mocked(clearPreviousVoices).mockResolvedValueOnce(false);
  const active = vi.fn(() => false);
  if (mode === 'después de emitir') active.mockReturnValueOnce(true);
  expect(await enterVoice('a', profile, active)).toBeNull();
  expect(active).toHaveBeenCalledTimes(mode === 'limpieza' ? 0 : mode === 'antes de emitir' ? 1 : 2);
  const next = await enterVoice('a', profile, () => true);
  expect(next?.seat).toMatch(/^seat-/);
  await leaveVoice('a', next!.seat);
});

it('una emisión cancelada no elimina la reserva que se concedió a otra pestaña', async () => {
  const profile = voiceConfig();
  const pending = Promise.withResolvers<boolean>();
  const clear = vi.mocked(clearPreviousVoices);
  clear.mockReturnValueOnce(pending.promise);
  const initial = enterVoice('a', profile, () => false);
  const seat = clear.mock.calls.at(-1)![2];
  await leaveVoice('a', seat);
  const next = await enterVoice('a',profile,()=>true);
  pending.resolve(true);
  await expect(initial).resolves.toBeNull();
  expect(next?.seat).not.toBe(seat);
  expect(await enterVoice('a',profile,()=>true)).toBeNull();
  await leaveVoice('a',next!.seat);
});
