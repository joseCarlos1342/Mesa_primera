/**
 * @jest-environment node
 */
import { getWalletData, getWalletHistory, createDepositRequest } from '@/app/actions/wallet';
import { createClient } from '@/utils/supabase/server';

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/lib/validations', () => {
  return {
    __esModule: true,
    depositAmountSchema: {
      safeParse: (val: number) => {
        if (typeof val === 'number' && val >= 10000 && val <= 50000000 && val % 1000 === 0) {
          return { success: true, data: val };
        }
        return { success: false, error: { issues: [{ message: 'Monto inválido' }] } };
      },
    },
    observationsSchema: {
      safeParse: (val: string | undefined) => {
        if (val && val.length > 500) return { success: false };
        return { success: true, data: val?.trim() ?? '' };
      },
    },
  };
});

describe('Wallet Server Actions', () => {
  let mockSupabase: any;

  // Chainable query builder that tracks each `.from(table)` call
  function createQueryBuilder(overrides: Record<string, any> = {}) {
    const builder: any = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
      insert: jest.fn().mockReturnThis(),
      ...overrides,
    };
    return builder;
  }

  beforeEach(() => {
    jest.resetAllMocks();

    mockSupabase = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }),
      },
      from: jest.fn(),
    };

    (createClient as jest.Mock).mockResolvedValue(mockSupabase);
  });

  // ── getWalletData ─────────────────────────────────────────

  it('bloquea saldo, actividad y depósito si la sesión viene con error', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: 'yo' } }, error: new Error('sesión') })
    await expect(getWalletData()).resolves.toHaveProperty('error')
    await expect(getWalletHistory()).resolves.toHaveProperty('error')
    await expect(createDepositRequest(10000, 'user-1/prueba.jpg')).resolves.toHaveProperty('error')
    expect(mockSupabase.from).not.toHaveBeenCalled()
  })

  it('no registra un depósito si la consulta devuelve billetera y error', async () => {
    mockSupabase.from.mockReturnValueOnce(createQueryBuilder({
      single: async () => ({ data: { id: 'w' }, error: new Error('denegado') }),
    }))
    await expect(createDepositRequest(10000, 'user-1/prueba.jpg')).resolves.toHaveProperty('error')
    expect(mockSupabase.from).not.toHaveBeenCalledWith('deposit_requests')
  })

  it('distingue una billetera que no se pudo crear de una billetera sin movimientos', async () => {
    mockSupabase.from.mockReturnValue(createQueryBuilder({
      single: async () => ({ data: null, error: new Error('denegado') }),
    }))
    await expect(getWalletData()).resolves.toHaveProperty('error')
  })

  it.each(['ledger', 'deposit_requests', 'withdrawal_requests'])('no presenta un historial incompleto si falla %s', async broken => {
    mockSupabase.from.mockImplementation((table: string) => createQueryBuilder({
      maybeSingle: async () => ({ data: { id: 'w' } }),
      limit: async () => ({ data: [], error: table === broken ? new Error('denegado') : null }),
    }))
    await expect(getWalletHistory()).resolves.toHaveProperty('error')
    await expect(getWalletData()).resolves.toHaveProperty('error')
  })

  it('normaliza listas ausentes sin errores en el resumen y el historial', async () => {
    mockSupabase.from.mockReturnValue(createQueryBuilder({
      maybeSingle: async () => ({ data: { id: 'w' } }),
      limit: async () => ({ data: null, error: null }),
    }))
    await expect(getWalletHistory()).resolves.toEqual({ transactions: [] })
    await expect(getWalletData()).resolves.toMatchObject({ wallet: { id: 'w' }, transactions: [] })
  })

  describe('getWalletData', () => {
    it('returns error when user is not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });
      const result = await getWalletData();
      expect(result).toEqual({ error: 'No authenticated' });
    });

    it('returns error when wallet query fails', async () => {
      const builder = createQueryBuilder({
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: { message: 'DB down' } }),
      });
      mockSupabase.from.mockReturnValue(builder);

      const result = await getWalletData();
      expect(result).toEqual({ error: 'DB down' });
    });

    it('creates a new wallet when none exists', async () => {
      const walletBuilder = createQueryBuilder({
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
        single: jest.fn().mockResolvedValue({ data: { id: 'w-new', user_id: 'user-1', balance_cents: 0 }, error: null }),
      });
      mockSupabase.from.mockReturnValue(walletBuilder);

      const result = await getWalletData();
      expect(result.wallet).toBeDefined();
      expect(result.transactions).toEqual([]);
    });

    it('returns wallet with merged and sorted activity on success', async () => {
      const now = new Date();
      const older = new Date(now.getTime() - 60000);

      // We need to track which table is being queried
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 'w-1', user_id: 'user-1', balance_cents: 500000 },
            error: null,
          }),
        }),
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [{
              id: 'l-1', type: 'deposit', amount_cents: 100000, direction: 'credit',
              balance_after_cents: 500000, created_at: now.toISOString(), description: null,
            }],
            error: null,
          }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [{
              id: 'dr-1', status: 'pending', amount_cents: 50000,
              created_at: older.toISOString(), proof_url: 'user-1/proof.jpg', observations: null,
            }],
            error: null,
          }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [],
            error: null,
          }),
        }),
      };

      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletData();

      expect(result.wallet).toBeDefined();
      expect(result.wallet.balance_cents).toBe(500000);
      expect(result.transactions).toBeDefined();
      expect(result.transactions!.length).toBe(2);
      // Should be sorted newest first
      expect(result.transactions![0].id).toBe('l-1');
      expect(result.transactions![1].id).toBe('dr-1');
    });

    it('returns error when ledger query fails', async () => {
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 'w-1', user_id: 'user-1', balance_cents: 500000 },
            error: null,
          }),
        }),
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: null,
            error: { message: 'ledger timeout' },
          }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletData();
      expect(result).toEqual({ error: 'ledger timeout' });
    });

    it('filters out completed deposit/withdrawal requests from activity', async () => {
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 'w-1', user_id: 'user-1', balance_cents: 500000 },
            error: null,
          }),
        }),
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [
              { id: 'dr-completed', status: 'completed', amount_cents: 50000, created_at: new Date().toISOString() },
              { id: 'dr-approved', status: 'approved', amount_cents: 50000, created_at: new Date().toISOString() },
              { id: 'dr-pending', status: 'pending', amount_cents: 30000, created_at: new Date().toISOString() },
            ],
            error: null,
          }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletData();
      // Only the pending one should appear (completed are filtered out)
      expect(result.transactions!.length).toBe(1);
      expect(result.transactions![0].id).toBe('dr-pending');
    });

    it('includes pending withdrawal requests in vault activity', async () => {
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 'w-1', user_id: 'user-1', balance_cents: 500000 },
            error: null,
          }),
        }),
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [{
              id: 'wr-pending',
              status: 'pending',
              amount_cents: 80000,
              created_at: '2026-06-22T09:00:00.000Z',
              observations: 'Cuenta Nequi validada',
            }],
            error: null,
          }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletData();

      expect(result.transactions).toEqual([
        expect.objectContaining({
          id: 'wr-pending',
          type: 'withdrawal',
          status: 'pending',
          amount_cents: 80000,
          observations: 'Cuenta Nequi validada',
        }),
      ]);
    });
  });

  // ── getWalletHistory ──────────────────────────────────────

  describe('getWalletHistory', () => {
    it('returns error when user is not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });
      const result = await getWalletHistory();
      expect(result).toEqual({ error: 'No authenticated' });
    });

    it('returns merged transactions sorted by date', async () => {
      const fromCalls: Record<string, any> = {
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [{ id: 'l-1', type: 'deposit', amount_cents: 100000, direction: 'credit', balance_after_cents: 100000, created_at: '2026-04-13T10:00:00Z', description: null }],
            error: null,
          }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [{ id: 'dr-1', status: 'pending', amount_cents: 50000, created_at: '2026-04-13T11:00:00Z' }],
            error: null,
          }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletHistory();
      expect(result.transactions).toBeDefined();
      expect(result.transactions!.length).toBe(2);
      // Newest first
      expect(result.transactions![0].id).toBe('dr-1');
    });

    it('includes pending withdrawals and filters completed withdrawals from history', async () => {
      const fromCalls: Record<string, any> = {
        ledger: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        deposit_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({ data: [], error: null }),
        }),
        withdrawal_requests: createQueryBuilder({
          limit: jest.fn().mockResolvedValue({
            data: [
              { id: 'wr-completed', status: 'completed', amount_cents: 50000, created_at: '2026-06-22T08:00:00.000Z' },
              { id: 'wr-approved', status: 'approved', amount_cents: 50000, created_at: '2026-06-22T08:00:00.000Z' },
              { id: 'wr-rejected', status: 'rejected', amount_cents: 75000, created_at: '2026-06-22T10:00:00.000Z', observations: 'Cuenta inválida' },
            ],
            error: null,
          }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await getWalletHistory();

      expect(result.transactions).toEqual([
        expect.objectContaining({
          id: 'wr-rejected',
          type: 'withdrawal',
          status: 'rejected',
          observations: 'Cuenta inválida',
        }),
      ]);
    });
  });

  // ── createDepositRequest ──────────────────────────────────

  describe('createDepositRequest', () => {
    it('returns error when user is not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });
      const result = await createDepositRequest(10000, 'user-1/proof.jpg');
      expect(result).toEqual({ error: 'No authenticated' });
    });

    it('returns validation error for invalid amount', async () => {
      const result = await createDepositRequest(0, 'user-1/proof.jpg');
      expect(result.error).toBeDefined();
    });

    it.each([9999.99, 10000.01, 50000000.01])('no redondea %s para pasar los límites', async amount => {
      await expect(createDepositRequest(amount, 'user-1/proof.jpg')).resolves.toHaveProperty('error')
      expect(mockSupabase.from).not.toHaveBeenCalled()
    })

    it.each(['user-2/proof.jpg', 'user-1/../user-2/a.png', 'user-1/', 'user-1/..', 'user-1/%2e%2e%2fa.png', null])(
      'no acepta un comprobante fuera del directorio del emisor (%s)', async path => {
        await expect(createDepositRequest(10000, path as string)).resolves.toHaveProperty('error')
        expect(mockSupabase.from).not.toHaveBeenCalled()
      },
    )

    it('returns error when wallet is not found', async () => {
      const builder = createQueryBuilder({
        single: jest.fn().mockResolvedValue({ data: null, error: null }),
      });
      mockSupabase.from.mockReturnValue(builder);

      const result = await createDepositRequest(10000, 'user-1/proof.jpg');
      expect(result).toEqual({ error: 'Wallet not found' });
    });

    it('returns error when insert fails', async () => {
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          single: jest.fn().mockResolvedValue({ data: { id: 'w-1' }, error: null }),
        }),
        deposit_requests: createQueryBuilder({
          insert: jest.fn().mockResolvedValue({ error: { message: 'duplicate key' } }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await createDepositRequest(10000, 'user-1/proof.jpg');
      expect(result).toEqual({ error: 'duplicate key' });
    });

    it('returns success with proofUrl on valid deposit', async () => {
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          single: jest.fn().mockResolvedValue({ data: { id: 'w-1' }, error: null }),
        }),
        deposit_requests: createQueryBuilder({
          insert: jest.fn().mockResolvedValue({ error: null }),
        }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await createDepositRequest(10000, 'user-1/proof.jpg', 'Test observation');
      expect(result).toEqual({ success: true, proofUrl: 'user-1/proof.jpg' });
    });

    it('stores null observations when text validation fails', async () => {
      const insert = jest.fn().mockResolvedValue({ error: null });
      const fromCalls: Record<string, any> = {
        wallets: createQueryBuilder({
          single: jest.fn().mockResolvedValue({ data: { id: 'w-1' }, error: null }),
        }),
        deposit_requests: createQueryBuilder({ insert }),
      };
      mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

      const result = await createDepositRequest(10000, 'user-1/proof.jpg', 'x'.repeat(501));

      expect(result).toEqual({ success: true, proofUrl: 'user-1/proof.jpg' });
      expect(insert).toHaveBeenCalledWith(expect.objectContaining({ observations: null }));
    });
  });

  // ── Branch coverage: filter branches and validation fallback ──

  it('getWalletData filtra retiros completados de la actividad de boveda', async () => {
    const fromCalls: Record<string, any> = {
      wallets: createQueryBuilder({
        maybeSingle: jest.fn().mockResolvedValue({
          data: { id: 'w-1', user_id: 'user-1', balance_cents: 500000 },
          error: null,
        }),
      }),
      ledger: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      }),
      deposit_requests: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      }),
      withdrawal_requests: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({
          data: [
            { id: 'wr-completed', status: 'completed', amount_cents: 50000, created_at: '2026-06-22T08:00:00.000Z' },
            { id: 'wr-approved', status: 'approved', amount_cents: 50000, created_at: '2026-06-22T08:00:00.000Z' },
            { id: 'wr-pending', status: 'pending', amount_cents: 30000, created_at: '2026-06-22T10:00:00.000Z' },
          ],
          error: null,
        }),
      }),
    };
    mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

    const result = await getWalletData();

    // Solo el retiro pendiente debe aparecer (completed filtrado)
    expect(result.transactions!.length).toBe(1);
    expect(result.transactions![0].id).toBe('wr-pending');
    expect(result.transactions![0].type).toBe('withdrawal');
    expect(result.transactions![0].status).toBe('pending');
  });

  it('muestra una vez cada solicitud aprobada y conserva el código del asiento', async () => {
    const approved = { status: 'approved', created_at: '2026-06-22T08:00:00Z', amount_cents: 100000 }
    const rows = {
      ledger: [
        { ...approved, id: 'l-1', type: 'deposit', direction: 'credit' },
        { ...approved, id: 'l-2', type: 'withdrawal', direction: 'debit' },
      ],
      deposit_requests: [{ ...approved, id: 'dep' }],
      withdrawal_requests: [{ ...approved, id: 'ret' }, { ...approved, id: 'pending', status: 'pending' }],
    }
    mockSupabase.from.mockImplementation((table: keyof typeof rows) => createQueryBuilder({
      limit: jest.fn().mockResolvedValue({ data: rows[table] }),
    }))
    mockSupabase.rpc = jest.fn().mockResolvedValue({ data: {
      'l-1': 'DEP-1', 'l-2': 'RET-1', dep: 'DEP-1', ret: 'RET-1', pending: 'RET-2',
    } })
    const result = await getWalletHistory()
    expect(result.transactions?.map(row => row.display_reference)).toEqual(['DEP-1', 'RET-1', 'RET-2'])
  })

  it('getWalletHistory filtra depositos completados del historial', async () => {
    const fromCalls: Record<string, any> = {
      ledger: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      }),
      deposit_requests: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({
          data: [
            { id: 'dr-completed', status: 'completed', amount_cents: 50000, created_at: '2026-06-22T09:00:00.000Z' },
            { id: 'dr-approved', status: 'approved', amount_cents: 50000, created_at: '2026-06-22T09:00:00.000Z' },
            { id: 'dr-rejected', status: 'rejected', amount_cents: 75000, created_at: '2026-06-22T11:00:00.000Z' },
          ],
          error: null,
        }),
      }),
      withdrawal_requests: createQueryBuilder({
        limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      }),
    };
    mockSupabase.from.mockImplementation((table: string) => fromCalls[table] ?? createQueryBuilder());

    const result = await getWalletHistory();

    // Solo el deposito rechazado debe aparecer (completed filtrado)
    expect(result.transactions!.length).toBe(1);
    expect(result.transactions![0].id).toBe('dr-rejected');
    expect(result.transactions![0].type).toBe('deposit');
    expect(result.transactions![0].status).toBe('rejected');
  });

  it('createDepositRequest usa mensaje por defecto cuando la validacion no devuelve issues', async () => {
    // Sobrescribir el mock de validations para este test especifico
    const validations = jest.requireMock('@/lib/validations') as {
      depositAmountSchema: { safeParse: jest.Mock }
    }
    validations.depositAmountSchema.safeParse = jest.fn().mockReturnValue({
      success: false,
      error: {}, // sin issues
    })

    const result = await createDepositRequest(10000, 'user-1/proof.jpg')

    expect(result).toEqual({ error: 'Monto inválido' })
  });
});
