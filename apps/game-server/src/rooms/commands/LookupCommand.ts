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

  let result: Awaited<ReturnType<typeof SupabaseService.lookupUserByPhone>>;
  try {
    result = await SupabaseService.lookupUserByPhone(phone);
  } catch {
    result = { success: false, error: 'Error al buscar usuario' };
  }
  if (active()) client.send('lookup-result', { ...result, ...reference });
}
