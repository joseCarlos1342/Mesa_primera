/**
 * @jest-environment node
 */
import { processTransaction, getPendingDeposits } from '@/app/actions/admin-wallet';
import { redis } from '@/utils/redis';
import { createClient } from '@/utils/supabase/server';

jest.mock('@/utils/redis', () => ({ redis: { publish: jest.fn() } }));

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/app/actions/admin-audit', () => ({
  logAdminAction: jest.fn().mockResolvedValue(undefined),
}));

import { revalidatePath } from 'next/cache';
import { logAdminAction } from '@/app/actions/admin-audit';

describe('Admin Wallet Server Actions', () => {
  let mockSupabase: any;

  function createQueryBuilder(overrides: Record<string, any> = {}) {
    const builder: any = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      insert: jest.fn().mockResolvedValue({ error: null }),
      ...overrides,
    };
    return builder;
  }

  beforeEach(() => {
    jest.resetAllMocks();

    mockSupabase = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-1' } } }),
        mfa: {
          getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({
            data: { currentLevel: 'aal2', nextLevel: 'aal2' },
            error: null,
          }),
        },
      },
      from: jest.fn().mockImplementation(() => createQueryBuilder({ single: jest.fn().mockResolvedValue({ data: { role: 'admin' } }) })),
      rpc: jest.fn().mockResolvedValue({ data: { success: true }, error: null }),
    };

    (createClient as jest.Mock).mockResolvedValue(mockSupabase);
  });

  // ── processTransaction ───────────────────────────────────

  describe('processTransaction', () => {
    const deposit = {
      success: true, type: 'deposit', user_id: '56e3f6ff-6bfb-47ff-9df1-f74e024335f5',
      ledger_id: '96ef404e-0cde-4ae4-aea4-b4cb6d9178ce',
    }

    it('al aprobar una recarga avisa a la mesa solo con el titular confirmado por la base', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: deposit, error: null })
      await expect(processTransaction('solicitud', 'completed')).resolves.toEqual({ success: true })
      expect(redis.publish).toHaveBeenCalledTimes(1)
      expect(redis.publish).toHaveBeenCalledWith('wallet_credit', JSON.stringify({ userId: deposit.user_id }))
    })

    it.each([
      ['failed', deposit],
      ['completed', { ...deposit, type: 'withdrawal' }],
      ['completed', { ...deposit, success: false }],
      ['completed', { ...deposit, user_id: 'inválido' }],
      ['completed', { ...deposit, error: 'Ya procesada' }],
    ] as const)('omite el aviso si no hay un depósito aprobado válido (%s, %j)', async (status, data) => {
      mockSupabase.rpc.mockResolvedValueOnce({ data, error: null })
      await processTransaction('solicitud', status)
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it('confirma la aprobación en tres segundos si Redis queda conectado sin responder', async () => {
      jest.useFakeTimers()
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      const publication = Promise.withResolvers<number>()
      try {
        mockSupabase.rpc.mockResolvedValueOnce({ data: deposit, error: null })
        jest.mocked(redis.publish).mockReturnValueOnce(publication.promise)
        const confirmed = jest.fn()
        const result = processTransaction('solicitud', 'completed').then(confirmed)
        await jest.advanceTimersByTimeAsync(3000)
        expect(confirmed).toHaveBeenCalledWith({ success: true })
        expect(revalidatePath).toHaveBeenCalledWith('/wallet')
        publication.reject(new Error('Fallo tardío de Redis'))
        await result
        expect(mockSupabase.rpc).toHaveBeenCalledTimes(1)
        expect(redis.publish).toHaveBeenCalledTimes(1)
        expect(warn).toHaveBeenCalledTimes(1)
      } finally {
        publication.resolve(0)
        warn.mockRestore()
        jest.useRealTimers()
      }
    })

    it('mantiene la aprobación sin repetirla aunque falle el aviso a la mesa', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: deposit, error: null })
      jest.mocked(redis.publish).mockRejectedValueOnce(new Error('Redis sin conexión'))
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await expect(processTransaction('solicitud', 'completed')).resolves.toEqual({ success: true })
        expect(mockSupabase.rpc).toHaveBeenCalledTimes(1)
        expect(redis.publish).toHaveBeenCalledTimes(1)
        expect(revalidatePath).toHaveBeenCalledWith('/wallet')
      } finally {
        warn.mockRestore()
      }
    })

    it('returns error when user is not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });
      const result = await processTransaction('req-1', 'completed');
      expect(result).toEqual({ error: 'No autenticado' });
    });

    it('rejects AAL1 admin sessions before processing a transaction', async () => {
      mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: 'aal1', nextLevel: 'aal2' },
        error: null,
      });

      const result = await processTransaction('req-1', 'completed');

      expect(result).toEqual({ error: 'Se requiere autenticación multifactor' });
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('returns error when RPC fails with supabase error', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: { message: 'RPC timeout' } });
      const result = await processTransaction('req-1', 'completed');
      expect(result).toEqual({ error: 'RPC timeout' });
    });

    it('returns error when RPC returns data.error', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { error: 'Request already processed' }, error: null });
      const result = await processTransaction('req-1', 'completed');
      expect(result).toEqual({ error: 'Request already processed' });
    });

    it('calls RPC with correct parameters', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
      await processTransaction('req-1', 'completed');
      expect(mockSupabase.rpc).toHaveBeenCalledWith('process_admin_transaction', {
        p_request_id: 'req-1',
        p_status: 'completed',
      });
    });

    it.each(['completed', 'failed'] as const)('deja la auditoría en la transacción de la base (%s)', async status => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null })
      await expect(processTransaction('req-1', status)).resolves.toEqual({ success: true })
      expect(logAdminAction).not.toHaveBeenCalled()
    })

    it('revalidates admin and wallet paths on success', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
      await processTransaction('req-1', 'completed');

      expect(revalidatePath).toHaveBeenCalledWith('/admin/deposits');
      expect(revalidatePath).toHaveBeenCalledWith('/admin/withdrawals');
      expect(revalidatePath).toHaveBeenCalledWith('/wallet');
    });

    it('no confirma una respuesta vacía ni registra la aprobación', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: null })
      await expect(processTransaction('req-1', 'completed')).resolves.toEqual({ error: 'La base no confirmó la operación' })
      expect(logAdminAction).not.toHaveBeenCalled()
    })

    it('returns success on valid transaction', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true }, error: null });
      const result = await processTransaction('req-1', 'completed');
      expect(result).toEqual({ success: true });
    });
  });

  // ── getPendingDeposits ────────────────────────────────────

  it('busca la solicitud indicada por ID sin listar otras solicitudes', async () => {
    const eq = jest.fn().mockImplementationOnce(function (this: unknown) { return this }).mockResolvedValue({ data: [], error: null })
    const client = {
      auth: {
        getUser: async () => ({ data: { user: { id: 'admin' } } }),
        mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2' } }) },
      },
      from: jest.fn().mockReturnValueOnce(createQueryBuilder({ single: async () => ({ data: { role: 'admin' } }) }))
        .mockReturnValueOnce(createQueryBuilder({ eq })),
    }
    ;(createClient as jest.Mock).mockResolvedValueOnce(client)
    await expect(getPendingDeposits('solicitud')).resolves.toEqual({ deposits: [] })
    expect(client.from).toHaveBeenLastCalledWith('deposit_requests')
    expect(eq).toHaveBeenCalledWith('id', 'solicitud')
    expect(eq).toHaveBeenCalledWith('status', 'pending')
  })

  it('deniega el acceso si Auth falla sin una excepción tipada', async () => {
    mockSupabase.auth.getUser.mockRejectedValue('sin confirmar')
    await expect(getPendingDeposits()).resolves.toEqual({ error: 'Acceso denegado' })
    await expect(processTransaction('solicitud', 'completed')).resolves.toEqual({ error: 'Acceso denegado' })
    expect(mockSupabase.rpc).not.toHaveBeenCalled()
    expect(mockSupabase.from).not.toHaveBeenCalled()
  })

  describe('getPendingDeposits', () => {
    beforeEach(() => {
      mockSupabase.from.mockReturnValueOnce(createQueryBuilder({
        single: jest.fn().mockResolvedValue({ data: { role: 'admin' } }),
      }))
    })

    it('rechaza el listado sin MFA antes de consultar solicitudes', async () => {
      mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: { currentLevel: 'aal1' } })
      await expect(getPendingDeposits()).resolves.toEqual({ error: 'Se requiere autenticación multifactor' })
      expect(mockSupabase.from).toHaveBeenCalledTimes(1)
    })

    it('returns error when query fails', async () => {
      const builder = createQueryBuilder({
        order: jest.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
      });
      mockSupabase.from.mockReturnValue(builder);

      const result = await getPendingDeposits();
      expect(result).toEqual({ error: 'DB error' });
    });

    it('returns empty array when no pending deposits', async () => {
      const builder = createQueryBuilder({
        order: jest.fn().mockResolvedValue({ data: [], error: null }),
      });
      mockSupabase.from.mockReturnValue(builder);

      const result = await getPendingDeposits();
      expect(result).toEqual({ deposits: [] });
    });

    it('returns adapted deposit data with profile and balance lookups', async () => {
      const fromCalls: Record<string, any> = {
        deposit_requests: createQueryBuilder({
          order: jest.fn().mockResolvedValue({
            data: [
              { id: 'dr-1', user_id: 'user-1', amount_cents: 200000, status: 'pending', created_at: '2026-04-13T00:00:00Z' },
            ],
            error: null,
          }),
        }),
        profiles: createQueryBuilder({
          in: jest.fn().mockResolvedValue({
            data: [{ id: 'user-1', username: '@DepositUser' }],
          }),
        }),
        wallets: createQueryBuilder({
          in: jest.fn().mockResolvedValue({
            data: [{ user_id: 'user-1', balance_cents: 300000 }],
          }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getPendingDeposits();
      expect(result.deposits).toHaveLength(1);
      expect(result.deposits![0].userName).toBe('DepositUser'); // @ stripped
      expect(result.deposits![0].amount).toBe(200000);
      expect(result.deposits![0].userBalance).toBe(300000);
    });

    it('defaults userName to "Jugador" when profile is missing', async () => {
      const fromCalls: Record<string, any> = {
        deposit_requests: createQueryBuilder({
          order: jest.fn().mockResolvedValue({
            data: [{ id: 'dr-1', user_id: 'orphan-user', amount_cents: 100000, status: 'pending', created_at: '2026-04-13T00:00:00Z' }],
            error: null,
          }),
        }),
        profiles: createQueryBuilder({
          in: jest.fn().mockResolvedValue({ data: [] }),
        }),
        wallets: createQueryBuilder({
          in: jest.fn().mockResolvedValue({ data: [] }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getPendingDeposits();
      expect(result.deposits![0].userName).toBe('Jugador');
      expect(result.deposits![0].userBalance).toBe(0);
    });

    it('does not strip @ from usernames that do not start with @', async () => {
      const fromCalls: Record<string, any> = {
        deposit_requests: createQueryBuilder({
          order: jest.fn().mockResolvedValue({
            data: [{ id: 'dr-1', user_id: 'user-1', amount_cents: 100000, status: 'pending', created_at: '2026-04-13T00:00:00Z' }],
            error: null,
          }),
        }),
        profiles: createQueryBuilder({
          in: jest.fn().mockResolvedValue({ data: [{ id: 'user-1', username: 'NoAtUser' }] }),
        }),
        wallets: createQueryBuilder({
          in: jest.fn().mockResolvedValue({ data: [{ user_id: 'user-1', balance_cents: 0 }] }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getPendingDeposits();
      expect(result.deposits![0].userName).toBe('NoAtUser');
    });
  });
});
