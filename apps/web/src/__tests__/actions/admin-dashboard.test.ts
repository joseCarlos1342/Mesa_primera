/**
 * @jest-environment node
 */
import { getAdminDashboardStats } from '@/app/actions/admin-dashboard';
import { createClient } from '@/utils/supabase/server';

// Mocking Supabase server client
jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

const balanced = {
  accounts: 1301, checked: 1301, ledger_entries: 2200, checked_entries: 2200,
  invalid_accounts: 0, invalid_entries: 0, invalid_credits: 0, invalid_transfers: 0, invalid_games: 0,
  wallet_cents: 10000, ledger_cents: 10000, difference_cents: 0,
};

describe('Admin Dashboard Server Actions', () => {
  let mockSupabase: any;
  const originalFetch = global.fetch;

  afterAll(() => {
    global.fetch = originalFetch;
  });

  beforeEach(() => {
    jest.resetAllMocks();
    // Sin red en tests: el matchmaker se simula inaccesible salvo que el caso lo sobrescriba.
    global.fetch = jest.fn().mockRejectedValue(new Error('network disabled in tests'));

    mockSupabase = {
      auth: {
        mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' } }) },
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } } }),
      },
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
      count: jest.fn().mockResolvedValue({ count: 10, error: null }),
      neq: jest.fn().mockReturnThis(),
      gte: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      rpc: jest.fn(),
    };

    (createClient as jest.Mock).mockResolvedValue(mockSupabase);
  });

  it('should deny access if user is not admin', async () => {
    mockSupabase.single.mockResolvedValue({ data: { role: 'player' }, error: null });
    
    await expect(getAdminDashboardStats()).rejects.toThrow('NEXT_REDIRECT');
  });

  it('should deny access if user is not authenticated', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'Not logged in' } });
    
    await expect(getAdminDashboardStats()).rejects.toThrow('NEXT_REDIRECT');
  });

  it('exige AAL2 antes de solicitar el resumen de conciliación', async () => {
    mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1' } });
    await expect(getAdminDashboardStats()).rejects.toThrow('NEXT_REDIRECT');
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  it('concilia más de mil cuentas en una única lectura sin sumar páginas de las tablas', async () => {
    const client = setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data: balanced, error: null } } });
    const result = await getAdminDashboardStats();
    expect(result).toMatchObject({
      ledgerIntegrityStatus: 'OPERATIVO', totalLedgerBalance: 10000, totalUsersBalance: 10000, ledgerIntegrityDiff: 0,
      ledgerReview: { accounts: 1301, checked: 1301, ledger_entries: 2200, checked_entries: 2200 },
    });
    expect(client.rpc.mock.calls).toEqual([['get_active_users_count'], ['beta_reconcile_ledger']]);
    expect(client.from).not.toHaveBeenCalledWith('ledger');
    expect(client.from).not.toHaveBeenCalledWith('wallets');
  });

  it('acepta una base nueva solo con cobertura y totales vacíos confirmados', async () => {
    const empty = { ...balanced, accounts: 0, checked: 0, ledger_entries: 0, checked_entries: 0, wallet_cents: 0, ledger_cents: 0 };
    setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data: empty, error: null } } });
    expect(await getAdminDashboardStats()).toMatchObject({ ledgerIntegrityStatus: 'OPERATIVO', totalLedgerBalance: 0 });
  });

  it.each(['invalid_accounts', 'invalid_entries', 'invalid_credits', 'invalid_transfers', 'invalid_games'])(
    'una anomalía en %s es crítica aunque el neto global coincida', async key => {
      setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data: { ...balanced, [key]: 1 }, error: null } } });
      expect(await getAdminDashboardStats()).toMatchObject({
        ledgerIntegrityStatus: 'CRÍTICO', ledgerIntegrityDiff: 0, ledgerReview: { [key]: 1 },
      });
    }
  );

  it('detecta diferencias negativas del libro mayor frente a la billetera', async () => {
    const debit = { ...balanced, ledger_cents: 9000, difference_cents: -1000 };
    setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data: debit, error: null } } });
    expect(await getAdminDashboardStats()).toMatchObject({ ledgerIntegrityStatus: 'CRÍTICO', ledgerIntegrityDiff: -1000 });
  });

  it('should include fetchedAt ISO timestamp', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0 });

    const result = await getAdminDashboardStats();

    expect(result.fetchedAt).toBeDefined();
    expect(() => new Date(result.fetchedAt)).not.toThrow();
  });

  it('should include empty warnings array when all RPCs succeed', async () => {
    mockSupabase.rpc.mockImplementation((name: string) =>
      Promise.resolve({ data: name === 'beta_reconcile_ledger' ? balanced : 0, error: null }));
    // Mock fetch to avoid matchmake fallback warning
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });

    const result = await getAdminDashboardStats();

    expect(result.warnings).toEqual([]);
    expect(result.activeUsers).toBe(0);
  });

  it.each([
    { data: null, error: { code: 'PGRST202' } },
    { data: null, error: null },
    { data: [{ id: 'unexpected-row' }], error: null },
  ])('returns an unavailable count when the active users RPC returns %j', async (response) => {
    setupDashboardClient({ rpcResults: { get_active_users_count: response } });

    const result = await getAdminDashboardStats();

    expect(result.activeUsers).toBeNull();
  });

  it.each([
    null, [], {}, { ...balanced, invalid_games: undefined }, { ...balanced, active_game: 'oculto' },
    { ...balanced, accounts: -1 }, { ...balanced, invalid_entries: -1 }, { ...balanced, checked: 1302 },
    { ...balanced, invalid_accounts: 1302 }, { ...balanced, invalid_entries: 2201 }, { ...balanced, invalid_credits: 2201 },
    { ...balanced, checked_entries: 2201 }, { ...balanced, ledger_cents: '10000' },
    { ...balanced, accounts: 0, checked: 0 },
    { ...balanced, ledger_entries: 0, checked_entries: 0 },
    { ...balanced, wallet_cents: -1, ledger_cents: -1 },
    { ...balanced, checked: 1.5 }, { ...balanced, wallet_cents: Number.MAX_SAFE_INTEGER + 1 },
    { ...balanced, difference_cents: 1 }, { ...balanced, ledger_cents: 0 },
  ])('rechaza un resultado ausente, inesperado o incoherente (%#)', async data => {
    setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data, error: null } } });
    expect(await getAdminDashboardStats()).toMatchObject({
      ledgerIntegrityStatus: 'INCOMPLETO', ledgerReview: null,
      totalUsersBalance: null, totalLedgerBalance: null, ledgerIntegrityDiff: null,
    });
  });

  it.each([{ checked: 1300 }, { checked_entries: 2000 }])('muestra la cobertura parcial %j sin certificar saldos', async partial => {
    const data = { ...balanced, ...partial };
    setupDashboardClient({ rpcResults: { beta_reconcile_ledger: { data, error: null } } });
    const result = await getAdminDashboardStats();
    expect(result).toMatchObject({
      ledgerIntegrityStatus: 'INCOMPLETO', ledgerReview: partial,
      totalUsersBalance: null, totalLedgerBalance: null, ledgerIntegrityDiff: null,
    });
    expect(result.ledgerReview).not.toHaveProperty('wallet_cents');
    expect(result.warnings).toContainEqual(expect.stringMatching(/conciliación/i));
  });

  it('un fallo de red conserva el resto del panel y oculta el detalle del proveedor', async () => {
    mockSupabase.rpc.mockResolvedValueOnce({ data: 1 }).mockRejectedValueOnce(new Error('dato interno'));
    const result = await getAdminDashboardStats();
    expect(result).toMatchObject({ activeUsers: 1, ledgerIntegrityStatus: 'INCOMPLETO', ledgerReview: null });
    expect(JSON.stringify(result)).not.toContain('dato interno');
  });

  it('no consulta solicitudes de pago ni la bóveda de dinero real en Beta 1', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0, error: null });
    await getAdminDashboardStats();
    expect(mockSupabase.from).not.toHaveBeenCalledWith('deposit_requests');
    expect(mockSupabase.from).not.toHaveBeenCalledWith('withdrawal_requests');
    expect(mockSupabase.rpc).not.toHaveBeenCalledWith('get_vault_status');
    expect(mockSupabase.from).not.toHaveBeenCalledWith('ledger');
  });

  it('should add warning when matchmake fetch fails', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0, error: null });
    global.fetch = jest.fn().mockRejectedValue(new Error('fetch failed'));

    const result = await getAdminDashboardStats();

    expect(result.warnings).toContainEqual(expect.stringContaining('matchmake'));
  });

  function setupDashboardClient({
    rpcResults = {},
    tables = {},
    rooms = [],
  }: {
    rpcResults?: Record<string, { data: any; error?: any }>;
    tables?: Record<string, any>;
    rooms?: Array<{ clients: number }>;
  }) {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => rooms });

    const client = {
      auth: {
        mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' } }) },
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } }, error: null }),
      },
      rpc: jest.fn((name: string) => Promise.resolve(rpcResults[name] ?? { data: 0, error: null })),
      from: jest.fn((table: string) => {
        const filters: Array<{ method: string; field: string; value: any }> = [];
        let selectOptions: { head?: boolean; count?: string } | undefined;

        const resolve = () => {
          if (table === 'profiles') return { data: { role: 'admin' }, error: null };

          if (selectOptions?.head && selectOptions.count === 'exact') {
            const configuredCount = tables[`${table}:count`];
            return { count: configuredCount ?? 0, error: null };
          }

          if (table === 'user_devices') return { data: tables.deviceRows ?? [], error: null };

          return { data: tables[table] ?? [], error: null };
        };

        const builder = {
          select: (_columns?: string, options?: { head?: boolean; count?: string }) => {
            selectOptions = options;
            return builder;
          },
          eq: (field: string, value: any) => {
            filters.push({ method: 'eq', field, value });
            return builder;
          },
          in: (field: string, value: any) => {
            filters.push({ method: 'in', field, value });
            return builder;
          },
          gte: (field: string, value: any) => {
            filters.push({ method: 'gte', field, value });
            return builder;
          },
          single: async () => resolve(),
          then: (resolvePromise: (value: any) => unknown, reject?: (reason: unknown) => unknown) =>
            Promise.resolve(resolve()).then(resolvePromise, reject),
        };

        return builder;
      }),
    };

    (createClient as jest.Mock).mockResolvedValue(client);
    return client;
  }

  it('un error de RPC invalida incluso los datos recibidos y evita sumas parciales', async () => {
    const client = setupDashboardClient({
      rpcResults: {
        get_active_users_count: { data: 7, error: null },
        beta_reconcile_ledger: { data: balanced, error: { message: 'error interno' } },
      },
      rooms: [{ clients: 2 }, { clients: 0 }, { clients: 1 }],
    });
    const result = await getAdminDashboardStats();
    expect(result).toMatchObject({
      activeUsers: 7, activeGames: 2,
      totalUsersBalance: null, totalLedgerBalance: null, ledgerIntegrityDiff: null,
      ledgerIntegrityStatus: 'INCOMPLETO', ledgerReview: null,
    });
    expect(client.from).not.toHaveBeenCalledWith('wallets');
    expect(client.from).not.toHaveBeenCalledWith('ledger');
    expect(result.warnings).toContainEqual(expect.stringMatching(/conciliación/i));
    expect(JSON.stringify(result)).not.toContain('error interno');
  });

  it('señala diferencias de menos de una ficha y detecta dispositivos compartidos', async () => {
    setupDashboardClient({
      rpcResults: {
        beta_reconcile_ledger: { data: { ...balanced, ledger_cents: 10050, difference_cents: 50 }, error: null },
      },
      tables: {
        deviceRows: [
          { fingerprint: 'shared-device', user_id: 'user-a' },
          { fingerprint: 'shared-device', user_id: 'user-b' },
          { fingerprint: '', user_id: 'ignored' },
          { fingerprint: 'solo', user_id: 'user-c' },
        ],
      },
    });

    const result = await getAdminDashboardStats();

    expect(result.ledgerIntegrityStatus).toBe('CRÍTICO');
    expect(result.ledgerIntegrityDiff).toBe(50);
    expect(result.fraudAccountsCount).toBe(2);
    expect(result).not.toHaveProperty('totalRake');
    expect(result).not.toHaveProperty('volume24h');
  });
});
