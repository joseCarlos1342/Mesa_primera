/**
 * @jest-environment node
 */
import {
  cleanupStaleGames,
  getTableFinancials,
  getTablesList,
  createTable,
  createCustomTable,
  kickPlayer,
  setGameStatus,
  updateTable,
  toggleTableActive,
  getLobbyTables,
} from '@/app/actions/admin-tables';
import { createClient } from '@/utils/supabase/server';
import { logAdminAction } from '@/app/actions/admin-audit';
import { revalidatePath } from 'next/cache';

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/app/actions/admin-audit', () => ({ logAdminAction: jest.fn() }));

function buildMockSupabase(overrides: Record<string, unknown> = {}) {
  // All methods return `chainable` so chaining always works.
  // When awaited directly, the chainable resolves to { data: ..., error: null }.
  const chainable: any = {};

  // Default resolution for awaiting any point of the chain
  const defaultResolve = { data: null, error: null, count: 1 };

  const methodNames = ['select', 'eq', 'match', 'neq', 'in', 'gte', 'lt', 'order', 'limit', 'update', 'delete', 'insert'];
  for (const name of methodNames) {
    chainable[name] = jest.fn().mockReturnValue(chainable);
  }
  chainable.single = jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null });
  chainable.maybeSingle = jest.fn().mockResolvedValue({ data: null, error: null });

  // Make chainable thenable so it can be awaited (resolves to defaultResolve)
  chainable.then = jest.fn((resolve: any) => resolve?.(defaultResolve));

  const base = {
    auth: {
      mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } } }),
    },
    from: jest.fn().mockReturnValue(chainable),
    rpc: jest.fn().mockResolvedValue({ data: [], error: null }),
    ...overrides,
  };

  (base as any)._chain = chainable;
  return base;
}

describe('Admin Tables Server Actions', () => {
  let mockSupabase: ReturnType<typeof buildMockSupabase>;
  let chain: any;

  beforeEach(() => {
    jest.resetAllMocks();
    mockSupabase = buildMockSupabase();
    chain = (mockSupabase as any)._chain;
    (createClient as jest.Mock).mockResolvedValue(mockSupabase);
  });

  // ── Auth guard ────────────────────────────────────────────
  describe('ensureAdmin guard', () => {
    it('throws when user is not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } });
      await expect(getTablesList()).rejects.toThrow('No autenticado');
    });

    it('throws when user is not admin role', async () => {
      chain.single.mockResolvedValue({ data: { role: 'player' }, error: null });
      await expect(getTablesList()).rejects.toThrow('Acceso denegado');
    });
  });

  it('ordena empates por id y pide solo la página con una fila para saber si hay más', async () => {
    chain.range = jest.fn().mockReturnValue(chain);
    await getTablesList('common', 3);
    expect(chain.order).toHaveBeenLastCalledWith('id', { ascending: true });
    expect(chain.range).toHaveBeenLastCalledWith(40, 60);
    mockSupabase.rpc.mockReturnValue(chain);
    await getTableFinancials(2);
    expect(chain.order).toHaveBeenCalledWith('last_activity', { ascending: false, nullsFirst: false });
    expect(chain.order).toHaveBeenLastCalledWith('table_id', { ascending: true });
    expect(chain.range).toHaveBeenLastCalledWith(20, 40);
    await getTablesList(undefined, -1);
    expect(chain.range).toHaveBeenLastCalledWith(0, 20);
  });

  // ── getTablesList (extended) ──────────────────────────────
  it('distingue listados nulos de errores y no asigna actividad sin recuento', async () => {
    chain.order.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: [{ id: 't1', games: null }], error: null });
    await expect(getTablesList()).resolves.toEqual([]);
    await expect(getTablesList()).resolves.toEqual([{ id: 't1', games: null, active_games: 0 }]);
    mockSupabase.rpc.mockResolvedValue({ data: null, error: null });
    await expect(getTableFinancials()).resolves.toEqual([]);
    await expect(getLobbyTables()).resolves.toEqual({ common: [], custom: [] });
    expect(chain.eq).toHaveBeenCalledWith('is_active', true);
  });

  it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('exige un recuento de limpieza confirmado (%s)', async data => {
    mockSupabase.rpc.mockResolvedValueOnce({ data, error: null });
    await expect(cleanupStaleGames()).rejects.toThrow('La base no confirmó la limpieza');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('no permite modificar una mesa sin cambios ni subir el pique sobre la entrada almacenada', async () => {
    await expect(updateTable('t1', {})).rejects.toThrow('No hay cambios');
    chain.single.mockResolvedValueOnce({ data: { role: 'admin' } })
      .mockResolvedValueOnce({ data: { id: 't1', table_category: 'custom', min_entry_cents: 5000000, min_pique_cents: 500000 } });
    await expect(updateTable('t1', { min_pique_cents: 6000000 })).rejects.toThrow(/mayor o igual al pique/);
    expect(chain.update).not.toHaveBeenCalled();
    expect(logAdminAction).not.toHaveBeenCalled();
  });

  it.each([1.5, Number.MAX_SAFE_INTEGER + 1])('rechaza importes imprecisos antes de crear una mesa (%s)', async value => {
    await expect(createCustomTable({
      name: 'Prueba', max_players: 4, min_entry_cents: value, min_pique_cents: 500000, disabled_chips: [],
    })).rejects.toThrow(/enteros seguros/);
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  describe('getTablesList', () => {
    it('returns tables with new category fields', async () => {
      const tables = [
        {
          id: 't1', name: 'Mesa #1', min_bet: 1, max_players: 7, game_type: 'primera_28',
          table_category: 'common', min_entry_cents: 5000000, min_pique_cents: 500000,
          disabled_chips: [], lobby_slot: 1, is_active: true, created_at: '2026-01-01',
          games: [{ count: 2 }],
        },
        {
          id: 't2', name: 'VIP Diamante', min_bet: 1, max_players: 5, game_type: 'primera_28',
          table_category: 'custom', min_entry_cents: 20000000, min_pique_cents: 2000000,
          disabled_chips: [100000, 200000], lobby_slot: null, is_active: true, created_at: '2026-04-14',
          games: [{ count: 0 }],
        },
      ];
      chain.then.mockImplementation((resolve: any) => resolve?.({ data: tables, error: null }));

      const result = await getTablesList();

      expect(result).toHaveLength(2);
      expect(result[0].table_category).toBe('common');
      expect(result[1].table_category).toBe('custom');
      expect(result[1].min_entry_cents).toBe(20000000);
      expect(result[1].disabled_chips).toEqual([100000, 200000]);
    });

    it('can filter by category when provided', async () => {
      chain.then.mockImplementation((resolve: any) => resolve?.({ data: [], error: null }));

      await getTablesList('custom');

      const eqCalls = chain.eq.mock.calls;
      const categoryCall = eqCalls.find((c: any) => c[0] === 'table_category');
      expect(categoryCall).toBeTruthy();
      expect(categoryCall[1]).toBe('custom');
    });

    it('throws query errors and supports games count returned as an object', async () => {
      chain.then.mockImplementationOnce((resolve: any) => resolve?.({ data: null, error: { message: 'tables failed' } }));

      await expect(getTablesList()).rejects.toEqual({ message: 'tables failed' });

      chain.then.mockImplementationOnce((resolve: any) => resolve?.({
        data: [{ id: 't-object-count', games: { count: 4 } }],
        error: null,
      }));

      await expect(getTablesList()).resolves.toEqual([
        expect.objectContaining({ id: 't-object-count', active_games: 4 }),
      ]);
    });
  });

  it('rechaza una referencia de sala incompleta antes de tocar datos', async () => {
    await expect(setGameStatus('g1', 'paused')).rejects.toThrow();
    await expect(kickPlayer('g1', 'p1')).rejects.toThrow();
    expect(chain.update).not.toHaveBeenCalled();
  });

  // ── createTable (common) ──────────────────────────────────
  describe('createTable (common)', () => {
    it('inserts a common table with fixed defaults', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: '00000000-0000-4000-8000-000000000111', error: null });

      const result = await createTable({
        name: 'Mesa #3',
        max_players: 7,
      });

      expect(result).toEqual({ success: true });
      expect(chain.insert).not.toHaveBeenCalled();
      expect(mockSupabase.rpc).toHaveBeenCalledWith('admin_create_table', expect.objectContaining({
        p_name: 'Mesa #3', p_category: 'common', p_max_players: 7,
      }));
      expect(logAdminAction).not.toHaveBeenCalled();
    });

    it.each(['common', 'custom'])('no confirma la creación %s sin el id devuelto por la base', async category => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: null });
      const result = category === 'common' ? createTable({ name: 'Mesa' }) : createCustomTable({ name: 'VIP', max_players: 5, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [] });
      await expect(result).rejects.toThrow('No se pudo confirmar la creación');
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
    });

    it('oculta errores internos de RPC antes de revalidar', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockResolvedValue({ error: { code: 'XX000', message: 'secreto interno', details: 'datos privados' } });

      await expect(createTable({ name: 'Mesa rota' })).rejects.toThrow('No se pudo crear la mesa. Inténtalo de nuevo.');
      expect(log).toHaveBeenCalledWith('[admin_create_table] Error RPC', { category: 'common', code: 'XX000' });
      log.mockRestore();
      expect(logAdminAction).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('informa cuando la posición del lobby ya está ocupada', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockResolvedValue({ error: { code: 'P7501', message: 'mensaje independiente del idioma', details: 'dato privado' } });

      await expect(createTable({ name: 'Mesa', lobby_slot: 1 })).rejects.toThrow('La posición del lobby ya está ocupada.');
      expect(log).toHaveBeenCalledWith('[admin_create_table] Error RPC', { category: 'common', code: 'P7501' });
      log.mockRestore();
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('no confunde otros conflictos de unicidad con una posición ocupada', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockResolvedValue({ error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_tables_common_lobby_slot"' } });

      await expect(createTable({ name: 'Mesa', lobby_slot: 1 })).rejects.toThrow('No se pudo crear la mesa. Inténtalo de nuevo.');
      log.mockRestore();
    });

    it('sanitiza rechazos de transporte en mesa común', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockRejectedValue(new Error('token secreto de transporte'));

      await expect(createTable({ name: 'Mesa' })).rejects.toThrow('No se pudo crear la mesa. Inténtalo de nuevo.');
      expect(log).toHaveBeenCalledWith('[admin_create_table] Error RPC', { category: 'common', code: 'transport' });
      expect(revalidatePath).not.toHaveBeenCalled();
      log.mockRestore();
    });
  });

  // ── createCustomTable ─────────────────────────────────────
  describe('createCustomTable', () => {
    it('inserts a custom table with admin-specified config', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: '00000000-0000-4000-8000-000000000112', error: null });

      const result = await createCustomTable({
        name: 'VIP Diamante',
        max_players: 5,
        min_entry_cents: 20000000,
        min_pique_cents: 2000000,
        disabled_chips: [100000, 200000],
      });

      expect(result).toEqual({ success: true });
      expect(chain.insert).not.toHaveBeenCalled();
      expect(mockSupabase.rpc).toHaveBeenCalledWith('admin_create_table', expect.objectContaining({
        p_name: 'VIP Diamante', p_category: 'custom', p_max_players: 5,
        p_min_entry_cents: 20000000, p_min_pique_cents: 2000000,
        p_disabled_chips: [100000, 200000],
      }));
      expect(logAdminAction).not.toHaveBeenCalled();
    });

    it('rejects when name is empty', async () => {
      await expect(createCustomTable({
        name: '',
        max_players: 5,
        min_entry_cents: 20000000,
        min_pique_cents: 2000000,
        disabled_chips: [],
      })).rejects.toThrow();
    });

    it('rejects when all chips are disabled', async () => {
      await expect(createCustomTable({
        name: 'Test',
        max_players: 5,
        min_entry_cents: 20000000,
        min_pique_cents: 2000000,
        disabled_chips: [100000, 200000, 500000, 1000000, 2000000, 5000000],
      })).rejects.toThrow();
    });

    it('rejects invalid max_players', async () => {
      await expect(createCustomTable({
        name: 'Test',
        max_players: 10,
        min_entry_cents: 5000000,
        min_pique_cents: 500000,
        disabled_chips: [],
      })).rejects.toThrow();
    });

    it('impide crear mesas con un pique superior al límite de la mano', async () => {
      await expect(createCustomTable({
        name: 'Beta', max_players: 4, min_entry_cents: 20_000_000, min_pique_cents: 10_100_000, disabled_chips: [],
      })).rejects.toThrow('100.000 fichas')
      expect(mockSupabase.rpc).not.toHaveBeenCalledWith('admin_create_table', expect.anything())
    })

    it('rejects a pique greater than the minimum entry', async () => {
      await expect(createCustomTable({
        name: 'Mesa inválida',
        max_players: 5,
        min_entry_cents: 1_000_000,
        min_pique_cents: 1_500_000,
        disabled_chips: [],
      })).rejects.toThrow('El saldo mínimo debe ser mayor o igual al pique mínimo.');
    });

    it('rejects custom financial values that are not multiples of 1.000 fichas', async () => {
      await expect(createCustomTable({
        name: 'Mesa inválida',
        max_players: 5,
        min_entry_cents: 1_050_000,
        min_pique_cents: 500_000,
        disabled_chips: [],
      })).rejects.toThrow('Los montos deben ser múltiplos de 1.000 fichas.');
    });

    it('oculta errores internos de RPC para mesas personalizadas', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockResolvedValue({ error: { code: 'secreto interno', message: 'secreto interno', details: 'datos privados' } });

      await expect(createCustomTable({
        name: 'VIP Error',
        max_players: 5,
        min_entry_cents: 20000000,
        min_pique_cents: 2000000,
        disabled_chips: [100000],
      })).rejects.toThrow('No se pudo crear la mesa. Inténtalo de nuevo.');
      expect(log).toHaveBeenCalledWith('[admin_create_table] Error RPC', { category: 'custom', code: 'unknown' });
      log.mockRestore();
      expect(logAdminAction).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('sanitiza rechazos de transporte en mesa personalizada', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      mockSupabase.rpc.mockRejectedValue({ code: 'P7501', message: 'secreto' });

      await expect(createCustomTable({ name: 'VIP', max_players: 5, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [] }))
        .rejects.toThrow('No se pudo crear la mesa. Inténtalo de nuevo.');
      expect(log).toHaveBeenCalledWith('[admin_create_table] Error RPC', { category: 'custom', code: 'transport' });
      expect(revalidatePath).not.toHaveBeenCalled();
      log.mockRestore();
    });
  });

  // ── updateTable ───────────────────────────────────────────
  describe('updateTable', () => {
    it('updates allowed fields on a custom table', async () => {
      // single() called: 1st for role check, 2nd for table fetch
      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't2', table_category: 'custom', is_active: true, min_entry_cents: 20000000, min_pique_cents: 1000000 }, error: null });

      const result = await updateTable('t2', {
        name: 'VIP Updated',
        min_entry_cents: 30000000,
      });

      expect(result).toEqual({ success: true });

      expect(chain.match).toHaveBeenCalledWith({ min_entry_cents: 20000000, min_pique_cents: 1000000 });
    });

    it('pide recargar si otro administrador modificó los límites antes de confirmar', async () => {
      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't2', table_category: 'custom', min_entry_cents: 20000000, min_pique_cents: 1000000 }, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: 'PGRST116' } });
      await expect(updateTable('t2', { min_entry_cents: 30000000 })).rejects.toThrow('La mesa cambió');
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('impide editar el pique por encima del límite por jugador de la beta', async () => {
      chain.single.mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't2', table_category: 'custom', min_entry_cents: 20_000_000 }, error: null })
      await expect(updateTable('t2', { min_pique_cents: 10_100_000 })).rejects.toThrow('100.000 fichas')
      expect(chain.update).not.toHaveBeenCalled()
    })

    it('rejects invalid financial values when updating a custom table', async () => {
      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't2', table_category: 'custom', is_active: true }, error: null });

      await expect(updateTable('t2', {
        min_entry_cents: 1_000_000,
        min_pique_cents: 1_500_000,
      })).rejects.toThrow('El saldo mínimo debe ser mayor o igual al pique mínimo.');
    });

    it('rejects editing a common table entry/pique/chips', async () => {
      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't1', table_category: 'common', is_active: true }, error: null });

      await expect(updateTable('t1', {
        min_entry_cents: 10000000,
      })).rejects.toThrow('parámetros financieros');
    });

    it('rejects missing tables and propagates update errors', async () => {
      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: 'not found' } });

      await expect(updateTable('missing', { name: 'Nada' })).rejects.toThrow('Mesa no encontrada.');

      chain.single
        .mockResolvedValueOnce({ data: { role: 'admin' }, error: null })
        .mockResolvedValueOnce({ data: { id: 't-custom', table_category: 'custom', is_active: true }, error: null });
      chain.single.mockResolvedValueOnce({ data: null, error: { message: 'update failed' } });

      await expect(updateTable('t-custom', { name: 'Falla' })).rejects.toEqual({ message: 'update failed' });
    });
  });

  describe('game/table controls', () => {
    it('propaga el error al alternar una mesa', async () => {
      chain.then.mockImplementationOnce((resolve: any) => resolve?.({ data: null, error: { message: 'toggle failed' } }));
      await expect(toggleTableActive('t1', false)).rejects.toEqual({ message: 'toggle failed' });
    });
  });

  // ── toggleTableActive ─────────────────────────────────────
  describe('toggleTableActive', () => {
    it('deactivates a table (soft delete)', async () => {
      chain.update.mockReturnThis();

      const result = await toggleTableActive('t2', false);

      expect(result).toEqual({ success: true });
      expect(chain.update).toHaveBeenCalledWith({ is_active: false }, { count: 'exact' });
    });

    it('no confirma una mesa sin cambios persistidos', async () => {
      chain.then.mockImplementationOnce((resolve: (value: unknown) => void) => resolve({ error: null, count: 0 }));
      await expect(toggleTableActive('t2', true)).rejects.toThrow('Mesa no encontrada');
    });

    it('activates a table', async () => {
      chain.update.mockReturnThis();

      const result = await toggleTableActive('t2', true);

      expect(result).toEqual({ success: true });
      expect(chain.update).toHaveBeenCalledWith({ is_active: true }, { count: 'exact' });
    });
  });

  // ── getLobbyTables ────────────────────────────────────────
  describe('getLobbyTables', () => {
    it('calls the get_lobby_tables RPC and returns structured data', async () => {
      const lobbyData = [
        { id: 't1', name: 'Mesa #1', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 1, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 1 },
        { id: 't2', name: 'Mesa #2', game_type: 'primera_28', max_players: 7, table_category: 'common', lobby_slot: 2, min_entry_cents: 5000000, min_pique_cents: 500000, disabled_chips: [], sort_order: 2 },
        { id: 't3', name: 'VIP', game_type: 'primera_28', max_players: 5, table_category: 'custom', lobby_slot: null, min_entry_cents: 20000000, min_pique_cents: 2000000, disabled_chips: [100000, 200000], sort_order: 0 },
      ];
      mockSupabase.rpc.mockResolvedValue({ data: lobbyData, error: null });

      const result = await getLobbyTables();

      expect(mockSupabase.rpc).toHaveBeenCalledWith('get_lobby_tables');
      expect(result.common).toHaveLength(2);
      expect(result.custom).toHaveLength(1);
      expect(result.common[0].lobby_slot).toBe(1);
      expect(result.custom[0].disabled_chips).toEqual([100000, 200000]);
    });

    it('falls back to direct query when RPC returns empty data', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: null, error: null });
      chain.then.mockImplementationOnce((resolve: any) => resolve?.({
        data: [
          { id: 'common-1', table_category: 'common', sort_order: 1 },
          { id: 'custom-1', table_category: 'custom', sort_order: 2 },
        ],
        error: null,
      }));

      await expect(getLobbyTables()).resolves.toEqual({
        common: [expect.objectContaining({ id: 'common-1' })],
        custom: [expect.objectContaining({ id: 'custom-1' })],
      });
      expect(chain.eq).toHaveBeenCalledWith('is_active', true);
    });

    it('throws direct query errors and throws for missing RPC', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } });
      await expect(getTableFinancials()).rejects.toEqual({ code: 'PGRST202' });

      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'financials failed' } });
      await expect(getTableFinancials()).rejects.toEqual({ message: 'financials failed' });

      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc unavailable' } });
      chain.then.mockImplementationOnce((resolve: any) => resolve?.({ data: null, error: { message: 'tables fallback failed' } }));
      await expect(getLobbyTables()).rejects.toEqual({ message: 'tables fallback failed' });
    });
  });

  describe('cleanupStaleGames', () => {
    it('propagates cleanup update errors', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'cleanup failed' } });

      await expect(cleanupStaleGames()).rejects.toEqual({ message: 'cleanup failed' });
    });
  });
});
