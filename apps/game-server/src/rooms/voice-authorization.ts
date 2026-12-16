import { randomUUID } from 'node:crypto';

// La reconexión conserva la identidad solo mientras no haya empezado su retirada.
const seats = new WeakMap<VoiceAuthorizationPlayer, string>();
// Solo la sanción puede consultar la identidad ya separada de este jugador.
// No se transfiere al reconectar ni se vuelve a entregar al navegador.
const detached = new WeakMap<VoiceAuthorizationPlayer, string>();

export function sanctionVoiceIdentity(player: VoiceAuthorizationPlayer): string {
  return seats.get(player) ?? detached.get(player) ?? '';
}

// Un mandato de sanción puede llegar después de la salida del asiento.
// Su comprobante dura 30 s. La identidad anterior nunca se entrega al navegador.
const departed = new WeakMap<object, Map<string, { identity: string; expiresAt: number }>>();

export function rememberDepartedVoice(room: object, player: VoiceAuthorizationPlayer) {
  if (!player.supabaseUserId) return;
  const identity = seats.get(player);
  const recent = departed.get(room) ?? new Map<string, { identity: string; expiresAt: number }>();
  const now = Date.now();
  for (const [id, entry] of recent) if (entry.expiresAt <= now) recent.delete(id);
  // Salir de un asiento sin voz no invalida la revocación del anterior ni renueva su plazo.
  if (identity) recent.set(player.supabaseUserId, { identity, expiresAt: now + 60_000 });
  departed.set(room, recent);
}

export function departedVoice(room: object, userId: string): string | undefined {
  const entry = departed.get(room)?.get(userId);
  return entry && entry.expiresAt > Date.now() ? entry.identity : undefined;
}

export function voiceIdentity(player: VoiceAuthorizationPlayer): string {
  return seats.get(player) ?? player.supabaseUserId ?? '';
}

// La recuperación puede conservar al jugador aunque la voz ya esté saliendo.
// Desvincular antes de esperar a LiveKit impide transferir una baja en curso.
export function detachVoiceSeat(room: object, player: VoiceAuthorizationPlayer): string {
  const identity = voiceIdentity(player);
  if (seats.has(player)) {
    rememberDepartedVoice(room, player);
    detached.set(player, identity);
    seats.delete(player);
  }
  return identity;
}

export function transferVoiceSeat(previous: VoiceAuthorizationPlayer, next: VoiceAuthorizationPlayer) {
  const identity = seats.get(previous);
  if (identity && previous.supabaseUserId === next.supabaseUserId) {
    seats.delete(previous);
    seats.set(next, identity);
  }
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
