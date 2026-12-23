import { describe, expect, it, vi } from 'vitest';
import { detachVoiceSeat, sanctionVoiceIdentity, transferVoiceSeat, voiceIdentity, rememberDepartedVoice, departedVoice, resolveVoiceAuthorization, type VoiceAuthorizationPlayer } from '../voice-authorization';

describe('resolveVoiceAuthorization', () => {
  const players: VoiceAuthorizationPlayer[] = [
    { connected: true, supabaseUserId: 'player-connected' },
    { connected: false, supabaseUserId: 'player-disconnected' },
  ];

  it('transfiere la voz solo al mismo usuario y nunca después de iniciar su retirada', () => {
    const room = {};
    const original = {connected:true, supabaseUserId:'u1'};
    const next = {...original};
    const other = {...original, supabaseUserId:'u2'};
    resolveVoiceAuthorization([original], [], 'u1');
    const seat = sanctionVoiceIdentity(original);
    expect(seat).toMatch(/^seat-/);
    transferVoiceSeat(original, other);
    expect(sanctionVoiceIdentity(other)).toBe('');
    transferVoiceSeat(original, next);
    expect(sanctionVoiceIdentity(original)).toBe('');
    expect(voiceIdentity(next)).toBe(seat);
    expect(detachVoiceSeat(room, next)).toBe(seat);
    expect(sanctionVoiceIdentity(next)).toBe(seat);
    transferVoiceSeat(next, original);
    expect(voiceIdentity(original)).toBe('u1');
    expect(detachVoiceSeat(room, original)).toBe('u1');
    rememberDepartedVoice(room, {connected:false});
    expect(departedVoice(room,'u1')).toBe(seat);
  });

  it('una nueva salida limpia las identidades vencidas sin renovar la sanción anterior', () => {
    vi.useFakeTimers();
    try {
      const room = {};
      const player = {connected:true, supabaseUserId:'u1'};
      const permit = resolveVoiceAuthorization([player], [], 'u1');
      expect(permit.authorized).toBe(true);
      const identity = voiceIdentity(player);
      expect(identity).toMatch(/^seat-/);
      rememberDepartedVoice(room, player);
      vi.advanceTimersByTime(59_999);
      rememberDepartedVoice(room, {...player});
      expect(departedVoice(room, 'u1')).toBe(identity);
      vi.advanceTimersByTime(1);
      rememberDepartedVoice(room, {...player, supabaseUserId:'u2'});
      expect(departedVoice(room, 'u1')).toBeUndefined();
      expect(voiceIdentity({connected:false, supabaseUserId:null})).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('autoriza a un jugador conectado por su identidad Supabase', () => {
    expect(resolveVoiceAuthorization(players, [], 'player-connected')).toEqual({
      authorized: true,
      role: 'player',
      identity: expect.stringMatching(/^seat-[a-f0-9-]{36}$/),
    });
  });

  it('separa el audio de dos admisiones consecutivas del mismo usuario', () => {
    const voice = (seat: VoiceAuthorizationPlayer) => resolveVoiceAuthorization([seat], [], 'player-connected');
    const first = voice(players[0]);
    expect(voice(players[0])).toEqual(first);
    expect(voice({ ...players[0] })).not.toEqual(first);
  });

  it('rechaza jugadores desconectados aunque conserven el asiento', () => {
    expect(resolveVoiceAuthorization(players, [], 'player-disconnected')).toEqual({
      authorized: false,
    });
  });

  it('rechaza cuando el session id coincide pero la identidad Supabase no', () => {
    expect(resolveVoiceAuthorization(
      [{ connected: true, supabaseUserId: 'real-user' }],
      [],
      'session-id',
    )).toEqual({ authorized: false });
  });

  it('autoriza a un administrador solo con supervisión activa en la room', () => {
    expect(resolveVoiceAuthorization(players, ['admin-active'], 'admin-active')).toEqual({
      authorized: true,
      role: 'admin_spectator',
    });
  });

  it('rechaza a un administrador que no tiene una sesión de supervisión activa', () => {
    expect(resolveVoiceAuthorization(players, [], 'admin-without-supervision')).toEqual({
      authorized: false,
    });
  });
});
