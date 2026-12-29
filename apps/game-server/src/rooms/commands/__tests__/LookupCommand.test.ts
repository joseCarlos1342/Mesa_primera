import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import { SupabaseService } from '../../../services/SupabaseService';
import { handleLookupPlayer } from '../LookupCommand';

vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    lookupUserByPhone: vi.fn(),
  },
}));

type LookupRoom = Parameters<typeof handleLookupPlayer>[0];
type LookupPayload = Parameters<typeof handleLookupPlayer>[2];

interface TestClient {
  sessionId: string;
  send: ReturnType<typeof vi.fn>;
}

function client(sessionId = 'player-session'): TestClient {
  return { sessionId, send: vi.fn() };
}

function room(spectatorIds: string[] = []) {
  const players = new Map([['player-session', { supabaseUserId: 'titular' }]]);
  return { state: { players }, spectators: new Set(spectatorIds), clientMap: new Map<string, TestClient>() };
}

async function lookup(r: ReturnType<typeof room>, c: TestClient, message: LookupPayload) {
  r.clientMap.set(c.sessionId, c);
  await handleLookupPlayer(r as unknown as LookupRoom, c as unknown as Client, message);
}

describe('LookupCommand branch behavior', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(SupabaseService.lookupUserByPhone).mockReset();
  });

  it('ignora búsquedas enviadas por spectators', async () => {
    const c = client('admin-session');

    await lookup(room(['admin-session']), c, { phone: '3001234567' });

    expect(SupabaseService.lookupUserByPhone).not.toHaveBeenCalled();
    expect(c.send).not.toHaveBeenCalled();
  });

  it('rechaza la consulta de una sesión sin asiento identificado', async () => {
    const c = client();
    const r = room();
    r.state.players.clear();
    await lookup(r, c, { phone: '3001234567', requestId: 'a' });
    expect(SupabaseService.lookupUserByPhone).not.toHaveBeenCalled();
    expect(c.send).toHaveBeenCalledWith('lookup-result', { requestId: 'a', success: false, error: 'Jugador no válido' });
  });

  it.each(['reemplazo', 'espectador', 'cambio de titular'])('descarta una consulta en curso tras %s del cliente', async cambio => {
    const c = client();
    const r = room();
    const pending = Promise.withResolvers<{ success: boolean; userId: string }>();
    vi.mocked(SupabaseService.lookupUserByPhone).mockReturnValueOnce(pending.promise);
    const task = lookup(r, c, { phone: '3001234567', requestId: 'consulta-1' });
    expect(SupabaseService.lookupUserByPhone).toHaveBeenCalledWith('3001234567', 'titular');
    if (cambio === 'reemplazo') r.clientMap.set(c.sessionId, client());
    else if (cambio === 'cambio de titular') r.state.players.set(c.sessionId, { supabaseUserId: 'otro' });
    else r.spectators.add(c.sessionId);
    pending.resolve({ success: true, userId: 'destino' });
    await task;
    expect(c.send).not.toHaveBeenCalled();
    expect(r.clientMap.get(c.sessionId)?.send).not.toHaveBeenCalled();
  });

  it.each([null, 3, 'x'.repeat(80)])('descarta el identificador inválido %j sin reflejarlo', async requestId => {
    const c = client();
    await lookup(room(), c, { requestId });
    expect(c.send).toHaveBeenCalledWith('lookup-result', { success: false, error: 'Número inválido' });
  });

  it('mantiene el contrato sin referencia para clientes anteriores', async () => {
    const c = client();
    vi.mocked(SupabaseService.lookupUserByPhone).mockResolvedValueOnce({ success: true, userId: 'destino' });
    await lookup(room(), c, { phone: '3001234567' });
    expect(c.send).toHaveBeenCalledWith('lookup-result', { success: true, userId: 'destino' });
  });

  it('no inicia una consulta de una conexión sustituida aunque conserve su sesión', async () => {
    const c = client();
    const r = room();
    r.clientMap.set(c.sessionId, client());
    await handleLookupPlayer(r as unknown as LookupRoom, c as unknown as Client, { phone: '3001234567' });
    expect(SupabaseService.lookupUserByPhone).not.toHaveBeenCalled();
    expect(c.send).not.toHaveBeenCalled();
  });

  it('rechaza mensaje ausente como número inválido', async () => {
    const c = client();

    await lookup(room(), c, undefined as unknown as LookupPayload);

    expect(SupabaseService.lookupUserByPhone).not.toHaveBeenCalled();
    expect(c.send).toHaveBeenCalledWith('lookup-result', {
      success: false,
      error: 'Número inválido',
    });
  });
});
