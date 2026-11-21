import type { Client } from 'colyseus';
import { describe, expect, it, vi } from 'vitest';
import { GameState, Player } from '../../../schemas/GameState';
import { SupabaseService } from '../../../services/SupabaseService';
import { MesaRoom } from '../../MesaRoom';
import { handleAbandon } from '../../commands/RoomLifecycleCommand';
import { handleTransfer } from '../../commands/TransferCommand';
import { handleConnectionLeave } from '../../core/ConnectionManager';

vi.mock('../../../services/redis', () => ({ redis: {} }));
vi.mock('../../../services/SupabaseService', () => ({
  SupabaseService: {
    createGameSession: vi.fn().mockResolvedValue(true),
    releaseTableSeats: vi.fn().mockResolvedValue(undefined),
    transferBetweenPlayers: vi.fn(),
  },
}));

function startFirstGame() {
  vi.mocked(SupabaseService.createGameSession).mockClear();
  const room = new MesaRoom();
  room.setState(new GameState());
  Object.defineProperty(room, 'metadata', { value: { tableName: 'Sorteo' } });
  vi.spyOn(room, 'updateLobbyMetadata').mockImplementation(() => {});
  for (const id of ['a', 'b', 'c']) {
    const player = Object.assign(new Player(), { id, supabaseUserId: id, isReady: true, chips: 1_000_000 });
    room.state.players.set(id, player);
    room.seatOrder.push(id);
  }
  const client = { sessionId: 'a', send: vi.fn() } as unknown as Client;
  room.state.dealerId = client.sessionId;
  const intro = vi.spyOn(room.clock, 'setTimeout');
  room.startNewGame();
  expect(room.state.phase).toBe('STARTING');
  expect([room.state.pot, room.state.piquePot, room.state.currentMaxBet]).toEqual([0, 0, 0]);
  expect(room.piqueContributions.size).toBe(0);
  for (const p of room.state.players.values()) {
    expect([p.roundBet, p.totalMainBet, p.cardCount, p.cards, p.revealedCards]).toEqual([0, 0, 0, '', '']);
  }
  return { room, client, introCallback: intro.mock.calls[0][0] };
}

describe('Abandono durante la introducción del sorteo', () => {
  it('devuelve al lobby tras un arranque limpio sin RPC pendiente', async () => {
    const { room, client, introCallback } = startFirstGame();
    expect(SupabaseService.createGameSession).not.toHaveBeenCalled();
    handleAbandon(room, client);
    expect(room.financialReviewLocked).toBe(false);
    expect(room.state.players.has(client.sessionId)).toBe(false);
    expect(room.state.phase).toBe('LOBBY');
    expect(room.state.isFirstGame).toBe(true);
    introCallback();
    expect(SupabaseService.createGameSession).not.toHaveBeenCalled();
    expect(room.state.phase).toBe('LOBBY');
    expect(room.state.countdown).toBe(-1);
  });

  it('preserva el asiento si el alta durable aún no respondió al cierre consentido', async () => {
    let confirm!: (created: boolean) => void;
    vi.mocked(SupabaseService.createGameSession).mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
    const { room, client, introCallback } = startFirstGame();
    introCallback();
    expect(SupabaseService.createGameSession).toHaveBeenCalledTimes(1);
    await handleConnectionLeave(room, client, 4000);
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.has(client.sessionId)).toBe(true);
    confirm(true);
    await room.actionQueue;
    expect(room.financialReviewLocked).toBe(true);
  });

  it('preserva el aportante de una transferencia en vuelo aunque la cola de juego esté libre', async () => {
    const { room, client } = startFirstGame();
    const sender = room.state.players.get(client.sessionId)!;
    const recipient = room.state.players.get('b')!;
    let confirm!: (result: { success: true }) => void;
    vi.mocked(SupabaseService.transferBetweenPlayers).mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
    const transfer = handleTransfer(room, client, { recipientUserId: 'b', amountCents: 10_000 });
    await room.actionQueue;
    expect(SupabaseService.transferBetweenPlayers).toHaveBeenCalled();
    expect(sender.chips).toBe(1_000_000);
    handleAbandon(room, client);
    expect(room.financialReviewLocked).toBe(true);
    expect(room.state.players.get(client.sessionId)).toBe(sender);
    confirm({ success: true });
    await transfer;
    expect([sender.chips, recipient.chips]).toEqual([990_000, 1_010_000]);
  });
});
