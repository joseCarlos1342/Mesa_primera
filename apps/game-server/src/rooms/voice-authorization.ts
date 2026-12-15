import { randomUUID } from 'node:crypto';

// Una reconexión conserva el asiento. Una admisión posterior obtiene otra identidad,
// de modo que una retirada en tránsito nunca seleccione su conexión de voz.
const seats = new WeakMap<VoiceAuthorizationPlayer, string>();

export function voiceIdentity(player: VoiceAuthorizationPlayer): string {
  return seats.get(player) ?? player.supabaseUserId ?? '';
}

export function transferVoiceSeat(previous: VoiceAuthorizationPlayer, next: VoiceAuthorizationPlayer) {
  const identity = seats.get(previous);
  if (identity && previous.supabaseUserId === next.supabaseUserId) seats.set(next, identity);
}

export interface VoiceAuthorizationPlayer {
  connected: boolean;
  supabaseUserId?: string | null;
}

export type VoiceAuthorizationResult =
  | { authorized: true; role: 'player'; identity: string }
  | { authorized: true; role: 'admin_spectator' }
  | { authorized: false };

export function resolveVoiceAuthorization(
  players: Iterable<VoiceAuthorizationPlayer>,
  activeAdminIds: Iterable<string>,
  userId: string,
): VoiceAuthorizationResult {
  const connectedPlayer = Array.from(players).find(
    (player) => player.connected && player.supabaseUserId === userId,
  );
  if (connectedPlayer) {
    if (!seats.has(connectedPlayer)) seats.set(connectedPlayer, `seat-${randomUUID()}`);
    return { authorized: true, role: 'player', identity: voiceIdentity(connectedPlayer) };
  }

  if (Array.from(activeAdminIds).includes(userId)) {
    return { authorized: true, role: 'admin_spectator' };
  }

  return { authorized: false };
}
