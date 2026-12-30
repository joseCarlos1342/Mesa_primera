import { Client } from "colyseus";
import type { MesaRoom } from "../MesaRoom";
import { SupabaseService } from "../../services/SupabaseService";

interface LookupPayload {
  phone?: unknown;
  requestId?: unknown;
}

export async function handleLookupPlayer(
  room: MesaRoom,
  client: Client,
  message: LookupPayload,
): Promise<void> {
  const active = () => !room.spectators.has(client.sessionId) && room.clientMap.get(client.sessionId) === client;
  if (!active()) return;

  const { phone, requestId } = message || {};
  // Los clientes anteriores no envían referencia. Conservar su formato de respuesta.
  const reference = typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(requestId)
    ? { requestId }
    : {};
  if (!phone || typeof phone !== 'string') {
    client.send('lookup-result', { ...reference, success: false, error: 'Número inválido' });
    return;
  }

  // Solo el asiento autenticado identifica al emisor, también al cambiar de transporte.
  const senderId = room.state.players.get(client.sessionId)?.supabaseUserId;
  if (!senderId) {
    client.send('lookup-result', { ...reference, success: false, error: 'Jugador no válido' });
    return;
  }
  let result: Awaited<ReturnType<typeof SupabaseService.lookupUserByPhone>>;
  try {
    result = await SupabaseService.lookupUserByPhone(phone, senderId);
  } catch {
    result = { success: false, error: 'Error al buscar usuario' };
  }
  if (active() && room.state.players.get(client.sessionId)?.supabaseUserId === senderId) {
    client.send('lookup-result', { ...result, ...reference });
  }
}
