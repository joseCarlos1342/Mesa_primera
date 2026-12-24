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

type Result = { data?: unknown; error?: unknown };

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
