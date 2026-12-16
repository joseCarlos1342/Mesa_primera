import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFrom, mockRpc } = vi.hoisted(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.SUPABASE_URL = 'http://localhost:54321';
  return { mockFrom: vi.fn(), mockRpc: vi.fn() };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({ from: mockFrom, rpc: mockRpc })),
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

  it('lee solo recargas y ajustes posteriores al cursor y descarta filas malformadas', async () => {
    const rows = [
      { sequence: 5, type: 'deposit', direction: 'credit', amount_cents: 100 },
      { sequence: 6, type: 'adjustment', direction: 'sideways', amount_cents: 100 },
      { sequence: '7', type: 'deposit', direction: 'credit', amount_cents: 100 },
    ];
    const ledger = builder({ data: rows, error: null });
    mockFrom.mockReturnValueOnce(ledger.proxy);

    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toEqual([rows[0]]);
    expect(ledger.calls).toContainEqual(['gt', ['sequence', 4]]);
    expect(ledger.calls).toContainEqual(['in', ['type', ['deposit', 'adjustment', 'transfer', 'demo_transfer']]]);
    expect(ledger.calls).toContainEqual(['eq', ['status', 'completed']]);

    mockFrom.mockReturnValueOnce(builder({ data: null, error: { message: 'x' } }).proxy);
    await expect(SupabaseService.getExternalWalletMovements('u1', 4)).resolves.toBeNull();
  });

  const receipt = { room_id: 'sala', user_id: 'u1', lease_id: 'lease', balance_cents: 3_200_000_000, cursor: 2 };

  it('reserva saldo y cursor en una sola RPC sin truncar la recarga', async () => {
    vi.stubEnv('MESA_BETA_TARGET', 'local');
    try {
      const abortSignal = vi.fn().mockResolvedValue({ data: receipt, error: null });
      mockRpc.mockReturnValueOnce({ abortSignal });
      await expect(SupabaseService.reserveBetaSeat('u1', 'sala', 5_000_000, 'lease'))
        .resolves.toEqual({ balanceCents: 3_200_000_000, cursor: 2 });
      expect(mockRpc).toHaveBeenCalledWith('reserve_beta_seat', {
        p_user_id: 'u1', p_room_id: 'sala', p_target: 'local', p_min_entry: 5_000_000, p_lease_id: 'lease',
      });
      expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
      expect(mockFrom).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([null, { ...receipt, user_id: 'other' }, { ...receipt, room_id: 'another' },
    { ...receipt, lease_id: 'stale' }, { ...receipt, cursor: 0 }, { ...receipt, balance_cents: 100 },
    { ...receipt, balance_cents: '3200000000' }])('rechaza la reserva incoherente %j', async data => {
    mockRpc.mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ data, error: null }) });
    await expect(SupabaseService.reserveBetaSeat('u1', 'sala', 5_000_000, 'lease')).resolves.toBeNull();
  });

  it('rechaza la reserva sin confirmación, aunque haya datos parciales', async () => {
    mockRpc.mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ data: receipt, error: {} }) })
      .mockImplementationOnce(() => { throw new Error('timeout'); });
    for (let i = 0; i < 2; i++) {
      await expect(SupabaseService.reserveBetaSeat('u1', 'sala', 5_000_000, 'lease')).resolves.toBeNull();
    }
  });

  it('distingue la reserva recuperada, la sustituida y la caída del servicio', async () => {
    for (const data of [true, false, null]) {
      mockRpc.mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ data, error: null }) });
      await expect(SupabaseService.recoverBetaSeat('u1', 'sala', 'lease', 'actual')).resolves.toBe(data);
      expect(mockRpc).toHaveBeenLastCalledWith('recover_beta_seat', {
        p_user_id: 'u1', p_room_id: 'sala', p_lease_id: 'lease', p_device: 'actual',
      });
    }
    mockRpc.mockImplementationOnce(() => { throw new Error('timeout'); });
    await expect(SupabaseService.recoverBetaSeat('u1', 'sala', 'lease', 'actual')).resolves.toBeNull();
  });

  it('renueva una reserva sin crearla y limita la baja a la reserva vigente', async () => {
    await expect(SupabaseService.renewTableSeats('sala-1', [])).resolves.toBe(false);
    mockRpc.mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ data: true, error: null }) });
    await expect(SupabaseService.renewTableSeats('sala-1', ['u1'])).resolves.toBe(true);
    expect(mockRpc).toHaveBeenLastCalledWith('renew_beta_seats', { p_room_id: 'sala-1', p_user_ids: ['u1'] });

    await expect(SupabaseService.releaseTableSeats('sala-1', [])).resolves.toBe(true);

    const releaseOne = builder({ error: null });
    mockFrom.mockReturnValueOnce(releaseOne.proxy);
    await expect(SupabaseService.releaseTableSeats('sala-1', ['u1'], 'lease')).resolves.toBe(true);
    expect(releaseOne.calls).toEqual([['delete', []], ['eq', ['room_id', 'sala-1']], ['in', ['user_id', ['u1']]], ['eq', ['beta_lease_id', 'lease']]]);

    const releaseAll = builder({ error: { message: 'x' } });
    mockFrom.mockReturnValueOnce(releaseAll.proxy);
    await expect(SupabaseService.releaseTableSeats('sala-1')).resolves.toBe(false);
    expect(releaseAll.calls).toEqual([['delete', []], ['eq', ['room_id', 'sala-1']]]);
  });
});

describe('Transferencia demo confirmada en la mesa', () => {
  const request = {
    operationId: '11111111-1111-4111-8111-111111111111', roomId: 'sala',
    senderId: 'a', recipientId: 'b', recipientAlias: 'Beatriz', senderLease: 'reserva-a', recipientLease: 'reserva-b',
    amountCents: 5_000_000, minEntry: 6_000_000,
  };
  const receipt = {
    success: true, idempotent: false, operation_id: request.operationId, amount_cents: 5_000_000,
    sender_id: 'a', recipient_id: 'b', sender_balance_after: 6_000_000,
    recipient_balance_after: 3_205_000_000, sender_cursor: 40, recipient_cursor: 41,
  };
  beforeEach(() => {
    mockRpc.mockReset();
    vi.stubEnv('MESA_BETA_TARGET', 'local');
    return () => { vi.unstubAllEnvs(); };
  });

  it('recupera los dos saldos originales al repetir una operación ya registrada', async () => {
    mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: { ...receipt, idempotent: true } }) });
    await expect(SupabaseService.transferBetaTable(request)).resolves.toEqual({
      success: true, idempotent: true,
      sender: { balanceCents: 6_000_000, cursor: 40 },
      recipient: { balanceCents: 3_205_000_000, cursor: 41 },
    });
  });

  it('envía ambas reservas al contrato exclusivo para la demo y verifica las dos secuencias', async () => {
    const abortSignal = vi.fn().mockResolvedValue({ data: receipt, error: null });
    mockRpc.mockReturnValue({ abortSignal });
    await expect(SupabaseService.transferBetaTable(request)).resolves.toEqual({
      success: true, idempotent: false,
      sender: { balanceCents: 6_000_000, cursor: 40 },
      recipient: { balanceCents: 3_205_000_000, cursor: 41 },
    });
    expect(mockRpc).toHaveBeenCalledWith('transfer_beta_table', {
      p_operation_id: request.operationId, p_room_id: 'sala', p_target: 'local',
      p_sender_id: 'a', p_recipient_id: 'b', p_recipient_alias: 'Beatriz', p_sender_lease: 'reserva-a', p_recipient_lease: 'reserva-b',
      p_amount_cents: 5_000_000, p_min_entry: 6_000_000,
    });
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it.each([
    { sender_id: 'otro' }, { recipient_id: 'otro' }, { operation_id: 'otra' },
    { amount_cents: 100_000 }, { success: false }, { idempotent: null },
    { sender_balance_after: 5_999_999 }, { recipient_balance_after: 1 },
    { recipient_cursor: 40 }, { sender_cursor: 0 }, { recipient_cursor: -2 },
    { sender_balance_after: '6000000' }, { recipient_balance_after: Number.MAX_SAFE_INTEGER + 1 },
  ])('no usa un recibo incompleto o contradictorio %j', async invalid => {
    mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: { ...receipt, ...invalid } }) });
    await expect(SupabaseService.transferBetaTable(request)).resolves.toMatchObject({ success: false, retryable: true });
  });

  it('trata una excepción de transporte o respuesta desconocida como incierta y oculta detalles', async () => {
    mockRpc.mockImplementationOnce(() => { throw new Error('interno'); })
      .mockReturnValueOnce({ abortSignal: vi.fn().mockResolvedValue({ error: { message: 'interno' } }) });
    for (let i = 0; i < 2; i++) {
      const reply = await SupabaseService.transferBetaTable(request);
      expect(reply).toMatchObject({ success: false, retryable: true });
      expect(JSON.stringify(reply)).not.toContain('interno');
    }
  });

  it('propaga el rechazo de negocio sin reintentar', async () => {
    mockRpc.mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ error: { message: 'Envío ya utilizado' } }) });
    await expect(SupabaseService.transferBetaTable(request)).resolves.toMatchObject({
      success: false, retryable: false, error: expect.stringContaining('Envío ya utilizado'),
    });
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });
});
