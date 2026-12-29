/**
 * @jest-environment node
 */
import { getAdminDashboardStats } from '@/app/actions/admin-dashboard';
import { getActiveGames } from '@/app/actions/admin-tables';
import { createClient } from '@/utils/supabase/server';

jest.mock('@/app/actions/admin-tables', () => ({ getActiveGames: jest.fn() }));
jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

const summary = {
  accounts: 1205, checked: 1205, ledger_entries: 1552, checked_entries: 1552,
  invalid_accounts: 0, invalid_entries: 0, invalid_requests: 0, invalid_transfers: 0, invalid_games: 0,
  wallet_cents: 10_000, ledger_cents: 10_000, difference_cents: 0, rake_cents: 15, volume_24h_cents: 500,
};

describe('Admin Dashboard Server Actions', () => {
  let mockSupabase: any;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(getActiveGames).mockResolvedValue([]);

    mockSupabase = {
      auth: {
        mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } } }),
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

  it('redirige a MFA antes de consultar estadísticas sin segundo factor', async () => {
    mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValueOnce({ data: { currentLevel: 'aal1' }, error: null });
    await expect(getAdminDashboardStats()).rejects.toMatchObject({ digest: expect.stringContaining('/login/admin/mfa') });
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
    expect(getActiveGames).not.toHaveBeenCalled();
  });

  it.each([
    null, {}, { coverage: 100 },
    { total_deposits: 200, total_withdrawals: 50, vault_balance: 150 },
    { total_deposits: 200, total_withdrawals: 50, vault_balance: 150, coverage: Infinity },
    { total_deposits: 200, total_withdrawals: 50, vault_balance: 149, user_balances: 149, coverage: 100 },
  ])(
    'no infiere cobertura de la bóveda de una lectura incompleta (%j)', async data => {
      setupDashboardClient({
        rpcResults: { get_vault_status: { data, error: null } },
      });
      const stats = await getAdminDashboardStats();
      expect(stats.totalRake).toBe(15);
      expect(stats.vaultStatus).toBe('DESCONOCIDO');
      expect(stats.warnings).toContainEqual(expect.stringContaining('cobertura de la bóveda'));
    }
  );

  it('should deny access if user is not admin', async () => {
    mockSupabase.single.mockResolvedValue({ data: { role: 'player' }, error: null });
    
    await expect(getAdminDashboardStats()).rejects.toThrow('NEXT_REDIRECT');
  });

  it('should deny access if user is not authenticated', async () => {
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'Not logged in' } });
    
    await expect(getAdminDashboardStats()).rejects.toThrow('NEXT_REDIRECT');
  });

  it('muestra una sola lectura coherente de saldos, comisiones y apuestas', async () => {
    const client = setupDashboardClient({ playersByRoom: [2, 0, 1], rpcResults: {
      get_active_users_count: { data: 7, error: null },
    } });
    expect(await getAdminDashboardStats()).toMatchObject({
      activeUsers: 7, activeGames: 2, ledgerIntegrityStatus: 'OPERATIVO',
      totalUsersBalance: 10_000, totalLedgerBalance: 10_000, totalRake: 15, volume24h: 500,
    });
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual([
      'get_active_users_count', 'commercial_ledger_snapshot', 'admin_shared_device_count', 'get_vault_status',
    ]);
    expect(client.from).not.toHaveBeenCalledWith('wallets');
    expect(client.from).not.toHaveBeenCalledWith('ledger');
  });

  it.each([
    { invalid_accounts: 1, ledger_cents: 9000, difference_cents: -1000 },
    { invalid_accounts: 2 }, { invalid_entries: 1 }, { invalid_transfers: 1 }, { invalid_games: 1 },
    { invalid_requests: 1 },
    { invalid_entries: 2, ledger_cents: 10_001, difference_cents: 1 },
  ])('muestra un estado crítico aun cuando varios errores se compensan (%#)', async changes => {
    setupDashboardClient({ rpcResults: { commercial_ledger_snapshot: { data: { ...summary, ...changes } } } });
    const stats = await getAdminDashboardStats();
    expect(stats.ledgerIntegrityStatus).toBe('CRÍTICO');
    expect(stats.warnings).toContainEqual(expect.stringMatching(/cuentas.*asientos.*recargas y retiros.*transferencias.*partidas/i));
  });

  it('should include fetchedAt ISO timestamp', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0 });

    const result = await getAdminDashboardStats();

    expect(result.fetchedAt).toBeDefined();
    expect(() => new Date(result.fetchedAt)).not.toThrow();
  });

  it('should include empty warnings array when all RPCs succeed', async () => {
    mockSupabase.rpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'commercial_ledger_snapshot') return Promise.resolve({ data: summary, error: null });
      if (rpcName === 'get_vault_status') return Promise.resolve({ data: { total_deposits: 10000, total_withdrawals: 0, vault_balance: 10000, user_balances: 10000, coverage: 100 }, error: null });
      return Promise.resolve({ data: 0, error: null });
    });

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

  it('should show DESCONOCIDO vault status and warning when get_vault_status RPC fails', async () => {
    mockSupabase.rpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'get_vault_status') return Promise.resolve({ data: null, error: { message: 'not found' } });
      return Promise.resolve({ data: 0, error: null });
    });

    const result = await getAdminDashboardStats();

    expect(result.vaultStatus).toBe('DESCONOCIDO');
    expect(result.warnings).toContainEqual(expect.stringContaining('cobertura de la bóveda'));
  });

  it('cuenta solo salas con jugadores mediante la misma consulta protegida de Mesas', async () => {
    const client = setupDashboardClient({ playersByRoom: [2, 0, 1] });
    const result = await getAdminDashboardStats();
    expect(getActiveGames).toHaveBeenCalledTimes(1);
    expect(getActiveGames).toHaveBeenCalledWith({ requireComplete: true });
    expect(result).toMatchObject({ activeGames: 2, occupiedSeats: 3, activeGamesSource: 'motor' });
    expect(client.from).not.toHaveBeenCalledWith('games');
  });

  it('acepta cero si el motor confirmó que no hay mesas ocupadas', async () => {
    setupDashboardClient({});
    expect(await getAdminDashboardStats()).toMatchObject({ activeGames: 0, occupiedSeats: 0, activeGamesSource: 'motor' });
  });

  it('marca la estimación si falla la consulta al motor', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0, error: null });
    jest.mocked(getActiveGames).mockRejectedValue(new Error('detalle privado'));
    mockSupabase.gte.mockResolvedValueOnce({ count: 3, error: null });
    const result = await getAdminDashboardStats();
    expect(result).toMatchObject({ activeGames: 3, occupiedSeats: null, activeGamesSource: 'estimacion' });
    expect(result.warnings).toContainEqual(expect.stringMatching(/estimación/i));
    expect(JSON.stringify(result)).not.toContain('detalle privado');
  });

  it('no inventa cero ni pierde el panel si fallan ambas fuentes', async () => {
    mockSupabase.rpc.mockResolvedValue({ data: 0, error: null });
    jest.mocked(getActiveGames).mockRejectedValue(new Error('motor'));
    for (const failure of ['permiso', 'red']) {
      if (failure === 'red') mockSupabase.gte.mockRejectedValueOnce(new Error('red'));
      else mockSupabase.gte.mockResolvedValueOnce({ count: 8, error: { message: 'sin permiso' } });
      expect(await getAdminDashboardStats()).toMatchObject({ activeGames: null, activeGamesSource: 'sin_datos' });
    }
  });

  function setupDashboardClient({
    rpcResults = {},
    tables = {},
    playersByRoom = [],
  }: {
    rpcResults?: Record<string, { data: unknown; error?: unknown } | Error>;
    tables?: Record<string, any>;
    playersByRoom?: number[];
  }) {
    jest.mocked(getActiveGames).mockResolvedValue(playersByRoom.map((size, index) => ({
      id: String(index), gameId: String(index), name: 'Mesa', status: 'playing',
      max_players: 4, min_bet_cents: 0,
      players: Array.from({ length: size }, (_, seat) => ({
        id: String(seat), display_name: 'Jugador', seat_number: seat + 1, status: 'active',
      })),
    })));

    const client = {
      auth: {
        mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } }, error: null }),
      },
      rpc: jest.fn(async (name: string) => {
        const result = rpcResults[name];
        if (result instanceof Error) throw result;
        return result ?? { data: name === 'commercial_ledger_snapshot' ? summary : 0, error: null };
      }),
      from: jest.fn((table: string) => {
        let selectOptions: { head?: boolean; count?: string } | undefined;

        const resolve = () => {
          if (table === 'profiles') return { data: { role: 'admin' }, error: null };

          if (selectOptions?.head && selectOptions.count === 'exact') {
            const configuredCount = tables[`${table}:count`];
            return { count: configuredCount ?? 0, error: null };
          }


          return { data: tables[table] ?? [], error: null };
        };

        const builder = {
          select: (_columns?: string, options?: { head?: boolean; count?: string }) => {
            selectOptions = options;
            return builder;
          },
          eq: () => builder,
          in: () => builder,
          gte: () => builder,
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

  it.each([
    new Error('información privada'), { data: null }, { data: summary, error: { message: 'información privada' } },
    { data: {} }, { data: { ...summary, checked: 1000 } }, { data: { ...summary, checked_entries: 1000 } },
    { data: { ...summary, difference_cents: -1 } }, { data: { ...summary, invalid_accounts: 1206 } },
    { data: { ...summary, invalid_entries: 1553 } }, { data: { ...summary, ledger_entries: 0, checked_entries: 0 } },
    { data: { ...summary, accounts: 0, checked: 0 } }, { data: { ...summary, invalid_games: -1 } },
    { data: { ...summary, invalid_requests: undefined } }, { data: { ...summary, invalid_requests: -1 } },
    { data: { ...summary, volume_24h_cents: 0.1 } }, { data: { ...summary, rake_cents: Number.MAX_SAFE_INTEGER + 1 } },
    { data: { ...summary, affected: ['información privada'] } },
  ])('no sustituye un corte inválido por lecturas parciales o por ceros (%#)', async response => {
    const client = setupDashboardClient({ rpcResults: { commercial_ledger_snapshot: response } });
    const stats = await getAdminDashboardStats();
    expect(stats).toMatchObject({
      ledgerIntegrityStatus: 'DESCONOCIDO', ledgerIntegrityDiff: null, totalUsersBalance: null,
      totalLedgerBalance: null, totalRake: null, volume24h: null,
    });
    expect(stats.warnings).toContainEqual(expect.stringMatching(/conciliación/i));
    expect(JSON.stringify(stats)).not.toContain('información privada');
    expect(client.from).not.toHaveBeenCalledWith('wallets');
    expect(client.from).not.toHaveBeenCalledWith('ledger');
  });

  it('acepta un corte confirmado sin cuentas ni movimientos', async () => {
    const data = Object.fromEntries(Object.keys(summary).map(key => [key, 0]));
    setupDashboardClient({ rpcResults: { commercial_ledger_snapshot: { data } } });
    expect(await getAdminDashboardStats()).toMatchObject({
      ledgerIntegrityStatus: 'OPERATIVO', ledgerIntegrityDiff: 0, totalRake: 0, volume24h: 0,
    });
  });

  it.each([
    [99_999, 100_000, 100, 'CRÍTICO'],
    [100_000, 100_000, 100, 'ALERTA'],
    [10_000, 0, 100, 'ALERTA'],
    [-1, 2_000, -0.1, 'CRÍTICO'],
    [90_000, 100_000, 100, 'DESCONOCIDO'],
  ] as const)('verifica la bóveda por centavos incluso si se redondea el porcentaje (%#)', async (cash, wallets, coverage, status) => {
    setupDashboardClient({ rpcResults: { get_vault_status: { data: {
      total_deposits: Math.max(0, cash), total_withdrawals: Math.max(0, -cash), vault_balance: cash, user_balances: wallets, coverage,
    } } } });
    expect((await getAdminDashboardStats()).vaultStatus).toBe(status);
  });

  it.each([
    { data: null }, { data: '2' }, { data: -1 }, { data: 0.1 }, { data: Number.MAX_SAFE_INTEGER + 1 },
    { data: 0, error: { message: 'privado' } }, new Error('privado'),
  ])('distingue un recuento sin verificar de cero cuentas con dispositivo compartido (%#)', async response => {
    const client = setupDashboardClient({ rpcResults: { admin_shared_device_count: response } });
    const result = await getAdminDashboardStats();
    expect(result.fraudAccountsCount).toBeNull();
    expect(result.warnings).toContainEqual(expect.stringMatching(/dispositivo compartido/i));
    expect(JSON.stringify(result)).not.toContain('privado');
    expect(client.from).not.toHaveBeenCalledWith('user_devices');
  });

  it('muestra una alerta menor y cuenta titulares distintos sin descargar las huellas', async () => {
    const client = setupDashboardClient({
      rpcResults: {
        admin_shared_device_count: { data: 1204 },
        commercial_ledger_snapshot: { data: {
          ...summary, ledger_cents: 10_050, difference_cents: 50, invalid_accounts: 1, rake_cents: 150,
        } },
        get_vault_status: {
          data: { total_deposits: 100_000, total_withdrawals: 25_000, vault_balance: 75_000, user_balances: 83_333, coverage: 90 },
          error: null,
        },
      },
    });

    const result = await getAdminDashboardStats();

    expect(result.ledgerIntegrityStatus).toBe('ALERTA');
    expect(result.ledgerIntegrityDiff).toBe(50);
    expect(result.fraudAccountsCount).toBe(1204);
    expect(client.from).not.toHaveBeenCalledWith('user_devices');
    expect(result.totalRake).toBe(150);
    expect(result.vaultStatus).toBe('CRÍTICO');
    expect(result.vaultCoverage).toBe(90);
  });

  it('keeps vault status in ALERTA when coverage reaches 100 percent', async () => {
    setupDashboardClient({
      rpcResults: {
        get_vault_status: {
          data: { total_deposits: 50_000, total_withdrawals: 0, vault_balance: 50_000, user_balances: 50_000, coverage: 100 },
          error: null,
        },
      },
    });

    const result = await getAdminDashboardStats();

    expect(result.vaultStatus).toBe('ALERTA');
    expect(result.vaultTotalDeposits).toBe(50_000);
    expect(result.vaultTotalWithdrawals).toBe(0);
    expect(result.vaultBalance).toBe(50_000);
  });
});
