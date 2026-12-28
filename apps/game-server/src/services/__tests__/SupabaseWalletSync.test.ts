import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom } = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.SUPABASE_URL = 'http://localhost:54321';
  return { mockFrom: vi.fn() };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({ from: mockFrom, rpc: vi.fn() })),
}));
vi.mock('../ReplayFileService', () => ({ ReplayFileService: {} }));
vi.mock('../redis', () => ({ redis: {} }));

import { SupabaseService } from '../SupabaseService';
import type { MesaRoom } from '../../rooms/MesaRoom';
import { checkPendingRecharges, createWaitingRoomState } from '../../rooms/core/WaitingRoom';
import { setWalletCursor, syncPlayerWalletChecked } from '../../rooms/core/WalletSync';

type Result = { data?: unknown; error?: unknown; count?: number };

/** Query builder encadenable: registra llamadas y resuelve con `result`. */
function builder(result: Result) {
  const calls: Array<[string, unknown[]]> = [];
  const proxy: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gt', 'in', 'order', 'limit', 'upsert', 'delete']) {
    proxy[method] = (...args: unknown[]) => { calls.push([method, args]); return proxy; };
  }
  proxy.maybeSingle = () => { calls.push(['maybeSingle', []]); return Promise.resolve(result); };
  proxy.single = () => { calls.push(['single', []]); return Promise.resolve(result); };
  proxy.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return { proxy, calls };
}

describe('SupabaseService — saldo en tiempo real y asientos', () => {
  beforeEach(() => mockFrom.mockReset());

  it('toma saldo y cursor de la misma fila del ledger', async () => {
    const ledger = builder({ data: { sequence: 42, balance_after_cents: 9_000 }, error: null });
    mockFrom.mockReturnValueOnce(ledger.proxy);

    await expect(SupabaseService.getWalletSnapshot('u1')).resolves.toEqual({ balanceCents: 9_000, cursor: 42 });
    expect(mockFrom).toHaveBeenCalledWith('ledger');
    expect(ledger.calls).toContainEqual(['order', ['sequence', { ascending: false }]]);
  });

  it('usa la wallet con cursor 0 si no hay ledger y falla cerrado ante errores', async () => {
    mockFrom
      .mockReturnValueOnce(builder({ data: null, error: null }).proxy)
      .mockReturnValueOnce(builder({ data: { balance_cents: 1_500 }, error: null }).proxy);
    await expect(SupabaseService.getWalletSnapshot('u1')).resolves.toEqual({ balanceCents: 1_500, cursor: 0 });

    mockFrom
      .mockReturnValueOnce(builder({ data: null, error: null }).proxy)
      .mockReturnValueOnce(builder({ data: null, error: { message: 'x' } }).proxy);
    await expect(SupabaseService.getWalletSnapshot('u1')).resolves.toBeNull();

    mockFrom.mockReturnValueOnce(builder({ data: null, error: { message: 'x' } }).proxy);
    await expect(SupabaseService.getWalletSnapshot('u1')).resolves.toBeNull();
  });

  it('lee los movimientos externos posteriores al cursor y descarta filas malformadas', async () => {
    const rows = [
      { sequence: 5, type: 'deposit', direction: 'credit', amount_cents: 100 },
      { sequence: 6, type: 'adjustment', direction: 'sideways', amount_cents: 100 },
      { sequence: '7', type: 'deposit', direction: 'credit', amount_cents: 100 },
    ];
    const ledger = builder({ data: rows, error: null });
    mockFrom.mockReturnValueOnce(ledger.proxy);

    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toEqual([rows[0]]);
    expect(ledger.calls).toContainEqual(['gt', ['sequence', 4]]);
    expect(ledger.calls).toContainEqual(['in', ['type', ['deposit', 'adjustment', 'transfer', 'bonus']]]);
    expect(ledger.calls).toContainEqual(['eq', ['status', 'completed']]);

    mockFrom.mockReturnValueOnce(builder({ data: null, error: { message: 'x' } }).proxy);
    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toBeNull();
  });

  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    sequence: 5 + index * 2, type: 'bonus', direction: 'credit', amount_cents: 100,
  }));
  const deposit = { sequence: 207, type: 'deposit', direction: 'credit', amount_cents: 500_000 };

  it('incluye una recarga aprobada después de una página completa de movimientos', async () => {
    const first = builder({ data: firstPage });
    const next = builder({ data: [deposit] });
    mockFrom.mockReturnValueOnce(first.proxy).mockReturnValueOnce(next.proxy);

    const rows = await SupabaseService.getExternalWalletMovements('u1', 4);
    expect(rows).toEqual([...firstPage, deposit]);
    expect(first.calls).toContainEqual(['limit', [100]]);
    expect(next.calls).toContainEqual(['gt', ['sequence', 203]]);
    expect(next.calls).toContainEqual(['eq', ['user_id', 'u1']]);
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it('si falla la segunda página, la mesa reintenta desde el cursor original y abona una sola vez', async () => {
    const player = { id: 's1', supabaseUserId: 'u1', chips: 100_000, lobbyStatus: '' };
    const send = vi.fn();
    const room = {
      state: { players: new Map([['s1', player]]), phase: 'PIQUE' },
      waitingRoom: createWaitingRoomState(), checkStartCountdown: vi.fn(),
      clientMap: new Map([['s1', { sessionId: 's1', send }]]), spectators: new Set(),
    } as unknown as MesaRoom;
    room.waitingRoom.rechargeChecks.set('s1', { resolved: false });
    setWalletCursor(room, 'u1', 4);
    const first = builder({ data: firstPage });
    const retry = builder({ data: firstPage });
    const done = builder({ data: [] });
    mockFrom
      .mockReturnValueOnce(builder({ count: 0 }).proxy)
      .mockReturnValueOnce(first.proxy)
      .mockReturnValueOnce(builder({ error: { message: 'sin conexión' } }).proxy)
      .mockReturnValueOnce(builder({ count: 0 }).proxy)
      .mockReturnValueOnce(retry.proxy)
      .mockReturnValueOnce(builder({ data: [deposit] }).proxy)
      .mockReturnValueOnce(done.proxy);

    await checkPendingRecharges(room);
    expect(room.waitingRoom.rechargeChecks.has('s1')).toBe(true);
    expect(player.chips).toBe(100_000);
    expect(send).not.toHaveBeenCalled();
    await checkPendingRecharges(room);
    expect(first.calls).toContainEqual(['gt', ['sequence', 4]]);
    expect(retry.calls).toContainEqual(['gt', ['sequence', 4]]);
    expect(room.waitingRoom.rechargeChecks.size).toBe(0);
    await expect(syncPlayerWalletChecked(room, 'u1')).resolves.toBe(0);
    expect(done.calls).toContainEqual(['gt', ['sequence', 207]]);
    expect(player.chips).toBe(610_000);
    expect(send).toHaveBeenCalledExactlyOnceWith('wallet-updated', { deltaCents: 510_000, chips: 610_000 });
  });

  it('comprueba que no queden movimientos si la última página tiene exactamente cien filas', async () => {
    const end = builder({ data: [] });
    mockFrom.mockReturnValueOnce(builder({ data: firstPage }).proxy).mockReturnValueOnce(end.proxy);
    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toEqual(firstPage);
    expect(end.calls).toContainEqual(['gt', ['sequence', 203]]);
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['falla la segunda página', { data: null, error: { message: 'sin conexión' } }],
    ['la consulta repite la última página', { data: firstPage }],
    ['el cursor no es seguro', { data: [...firstPage.slice(0, 99), { ...firstPage[99], sequence: 2 ** 53 }] }],
  ] as const)('no entrega movimientos parciales si %s', async (_, result) => {
    mockFrom.mockReturnValueOnce(builder({ data: firstPage }).proxy).mockReturnValueOnce(builder(result).proxy);
    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toBeNull();
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it('registra asientos con heartbeat y los libera solo de esta sala', async () => {
    await expect(SupabaseService.upsertTableSeats('sala-1', [])).resolves.toBe(false);

    const upsert = builder({ error: null });
    mockFrom.mockReturnValueOnce(upsert.proxy);
    await expect(SupabaseService.upsertTableSeats('sala-1', ['u1'])).resolves.toBe(true);
    const [, [rows, options]] = upsert.calls.find(([method]) => method === 'upsert')!;
    expect(rows).toEqual([{ user_id: 'u1', room_id: 'sala-1', last_seen_at: expect.any(String) }]);
    expect(options).toEqual({ onConflict: 'user_id' });

    await expect(SupabaseService.releaseTableSeats('sala-1', [])).resolves.toBe(true);

    const releaseOne = builder({ error: null });
    mockFrom.mockReturnValueOnce(releaseOne.proxy);
    await expect(SupabaseService.releaseTableSeats('sala-1', ['u1'])).resolves.toBe(true);
    expect(releaseOne.calls).toEqual([['delete', []], ['eq', ['room_id', 'sala-1']], ['in', ['user_id', ['u1']]]]);

    const releaseAll = builder({ error: { message: 'x' } });
    mockFrom.mockReturnValueOnce(releaseAll.proxy);
    await expect(SupabaseService.releaseTableSeats('sala-1')).resolves.toBe(false);
    expect(releaseAll.calls).toEqual([['delete', []], ['eq', ['room_id', 'sala-1']]]);
  });
});
