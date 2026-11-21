import { describe, expect, it, vi } from 'vitest';
import type { Client } from 'colyseus';
import type { MesaRoom } from '../MesaRoom';
import { handleConnectionLeave } from '../core/ConnectionManager';

vi.mock('../core/WalletSync', () => ({ syncPlayerWallet: vi.fn() }));
vi.mock('../../services/redis', () => ({ redis: {} }));
vi.mock('../../services/SupabaseService', () => ({ SupabaseService: {} }));
vi.mock('../../services/LiveKitModerationService', () => ({ LiveKitModerationService: { removeParticipant: vi.fn() } }));

function setup() {
  let resolve!: (client: Client) => void;
  let reject!: (error: Error) => void;
  const pending = Object.assign(new Promise<Client>((res, rej) => { resolve = res; reject = rej; }), {
    reject: vi.fn(() => reject(new Error('cancelada'))),
  });
  const player = { id: 'p1', nickname: 'Ana', connected: true, cards: '1O,2O', supabaseUserId: 'user-1' };
  const other = { id: 'p2', connected: true };
  const oldClient = { sessionId: 'p1', send: vi.fn(), leave: vi.fn() } as unknown as Client;
  const newClient = { sessionId: 'p1', send: vi.fn(), leave: vi.fn() } as unknown as Client;
  const data = {
    roomId: 'room-1', spectators: new Map(), spectatorAdminIds: new Map(),
    state: { players: new Map([['p1', player], ['p2', other]]), phase: 'PIQUE', dealerId: 'p1', activeManoId: 'p1' },
    recoveryLocked: false, seatOrder: ['p1', 'p2'], clientMap: new Map(), metadata: {}, mutedPlayerIds: new Set(),
    updateLobbyMetadata: vi.fn(), checkStartCountdown: vi.fn(), resetRoomState: vi.fn(),
    clearTurnTimer: vi.fn(), startTurnTimer: vi.fn(),
    noteRecoveryRosterChange: vi.fn(), unlockRecoveryWhenRosterReturns: vi.fn(),
    transferMano: vi.fn(), removePlayer: vi.fn(), allowReconnection: vi.fn(() => pending),
  };
  return { data, room: data as unknown as MesaRoom, oldClient, newClient, player, resolve, reject, pending };
}

describe('ConnectionManager reconexión', () => {
  it('PIQUE conserva turno y reanuda timer tras reconexión nativa durante gracia', async () => {
    const { data, room, oldClient, newClient, resolve } = setup();
    Object.assign(data.state, { turnPlayerId: 'p1' });
    const clearTurnTimer = vi.fn(); const startTurnTimer = vi.fn();
    Object.assign(data, { clearTurnTimer, startTurnTimer });
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(clearTurnTimer).toHaveBeenCalled();
    expect(startTurnTimer).not.toHaveBeenCalled();
    resolve(newClient);
    await leaving;
    expect(startTurnTimer).toHaveBeenCalledOnce();
  });

  it('no restaura ni envía cartas si el jugador fue retirado durante la reserva', async () => {
    const { data, room, oldClient, newClient, player, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
    data.state.players.delete('p1');
    resolve(newClient);
    await leaving;

    expect(player.connected).toBe(false);
    expect(data.clientMap.has('p1')).toBe(false);
    expect(newClient.send).not.toHaveBeenCalled();
    expect(newClient.leave).toHaveBeenCalledWith(4403, expect.any(String));
  });

  it.each([1006, 4001])('preserva la gracia de 60s para desconexión %i', async (code) => {
    const { data, room, oldClient, newClient, player, resolve } = setup();
    const leaving = handleConnectionLeave(room, oldClient, code);
    expect(data.allowReconnection).toHaveBeenCalledWith(oldClient, 60);
    resolve(newClient);
    await leaving;

    expect(player.connected).toBe(true);
    expect(data.clientMap.get('p1')).toBe(newClient);
    expect(newClient.send).toHaveBeenCalledWith('private-cards', ['1O', '2O']);
    expect(oldClient.send).not.toHaveBeenCalled();
  });

  it('no transfiere la mano ni elimina otro jugador cuando expira una reserva reemplazada', async () => {
    const { data, room, oldClient, reject } = setup();
    const leaving = handleConnectionLeave(room, oldClient, 1006);
    data.state.players.delete('p1');
    reject(new Error('expirada'));
    await leaving;

    expect(data.transferMano).not.toHaveBeenCalled();
    expect(data.removePlayer).not.toHaveBeenCalled();
  });
});
