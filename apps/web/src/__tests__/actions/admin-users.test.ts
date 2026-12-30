/**
 * @jest-environment node
 */
import { getUsersList, toggleBanStatus, adjustUserBalance } from '@/app/actions/admin-users';
import { createClient } from '@/utils/supabase/server';
import { revalidatePath } from 'next/cache';
import { logAdminAction } from '@/app/actions/admin-audit';

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}));

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/app/actions/admin-audit', () => ({
  logAdminAction: jest.fn().mockResolvedValue(undefined),
}));

describe('Admin Users Server Actions', () => {
  let mockSupabase: any;

  beforeEach(() => {
    jest.resetAllMocks();

    mockSupabase = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-id' } } }),
        mfa: {
          getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({
            data: { currentLevel: 'aal2', nextLevel: 'aal2' },
            error: null,
          }),
        },
      },
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      insert: jest.fn().mockResolvedValue({ error: null }),
      single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
      order: jest.fn().mockReturnThis(),
      range: jest.fn(),
      rpc: jest.fn().mockResolvedValue({
        data: { success: true, ledger_id: 'ledger-123', balance_before: 10000, balance_after: 15000 },
        error: null,
      }),
    };

    (createClient as jest.Mock).mockResolvedValue(mockSupabase);
  });

  describe('getUsersList', () => {
    it.each([
      { role: 'admin', error: { message: 'lectura denegada' } },
      { role: 'player', error: null },
    ])('rechaza un rol sin confirmar y protege el listado (%j)', async ({ role, error }) => {
      mockSupabase.single.mockResolvedValueOnce({ data: { role }, error });
      await expect(getUsersList()).rejects.toThrow('Acceso denegado');
      expect(mockSupabase.order).not.toHaveBeenCalled();
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('no consulta datos personales si falla MFA', async () => {
      mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockRejectedValueOnce(new Error('sin conexión'));
      await expect(getUsersList()).rejects.toThrow('Se requiere autenticación multifactor');
      expect(mockSupabase.order).not.toHaveBeenCalled();
    });

    it('distingue una lista nula de un error de consulta', async () => {
      mockSupabase.range.mockResolvedValueOnce({ data: null, count: 0, error: null });
      await expect(getUsersList()).resolves.toEqual([]);
    });

    it('mantiene las estadísticas parciales separadas por jugador', async () => {
      mockSupabase.range.mockResolvedValueOnce({ count: 3, data: [
        { id: 'uno', stats: [], wallets: null },
        { id: 'dos', stats: {}, wallets: {} },
        { id: 'tres', stats: { games_won: 3, games_played: 7 }, wallets: [] },
      ], error: null });
      const rows = await getUsersList();
      expect(rows.map(row => row.stats)).toEqual([
        { games_played: 0, games_won: 0 },
        { games_played: 0, games_won: 0 },
        { games_played: 7, games_won: 3 },
      ]);
      expect(rows.map(row => row.balance_cents)).toEqual([null, null, null]);
    });

    it('compara los titulares de distintos lotes si la base recorta el directorio', async () => {
      const first = { id: 'uno', devices: [{ fingerprint: 'mismo' }] };
      const next = { id: 'dos', devices: [{ fingerprint: { hash: 'mismo' } }] };
      mockSupabase.range
        .mockResolvedValueOnce({ data: [first], count: 2, error: null })
        .mockResolvedValueOnce({ data: [next], count: 2, error: null });

      const users = await getUsersList();
      expect(users.map(u => [u.id, u.sharesDevice])).toEqual([['uno', true], ['dos', true]]);
      expect(mockSupabase.range).toHaveBeenLastCalledWith(1, expect.any(Number));
      expect(mockSupabase.order).toHaveBeenCalledWith('id', { ascending: true });
      expect(JSON.stringify(users)).not.toContain('mismo');
    });

    it.each([
      { count: null, data: [] },
      { count: 0, data: [{ id: 'uno' }] },
      { count: 1, data: [] },
    ])('rechaza un total ausente o incompatible con la primera página (%j)', async batch => {
      mockSupabase.range.mockResolvedValueOnce({ ...batch, error: null });
      await expect(getUsersList()).rejects.toThrow('directorio completo');
      expect(mockSupabase.range).toHaveBeenCalledTimes(1);
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('propaga el error de la segunda página sin publicar un directorio parcial', async () => {
      mockSupabase.range.mockResolvedValueOnce({ data: [{ id: 'uno' }], count: 2, error: null })
        .mockResolvedValueOnce({ error: new Error('segunda página no disponible') });
      await expect(getUsersList()).rejects.toThrow('segunda página no disponible');
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it.each([{ batch: [], count: 2 }, { batch: [{ id: 'uno' }], count: 2 }, { batch: [{ id: 'dos' }], count: 3 }])('rechaza un lote incompleto, duplicado o con otro total (%j)', async ({ batch, count }) => {
      mockSupabase.range
        .mockResolvedValueOnce({ data: [{ id: 'uno' }], count: 2, error: null })
        .mockResolvedValueOnce({ data: batch, count, error: null });
      await expect(getUsersList()).rejects.toThrow('directorio completo');
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('solo expone la señal entre titulares distintos aunque cambie la fecha de la huella', async () => {
      const rows = Array.from({ length: 21 }, (_, i) => ({ id: 'u' + i, devices: [] as { fingerprint: unknown }[] }));
      rows[0].devices = [{ fingerprint: { hash: 'equipo', last_seen: '2026-01-01' } }];
      rows[20].devices = [{ fingerprint: { hash: 'equipo', last_seen: '2026-12-28' } }];
      rows[1].devices = [{ fingerprint: 'solo' }, { fingerprint: { hash: 'solo' } }];
      rows[2].devices = [{ fingerprint: {} }, { fingerprint: null }, { fingerprint: ' ' }];
      rows[3].devices = [{ fingerprint: { hash: 10 } }, { fingerprint: ' ' }];
      rows[4].devices = [{ fingerprint: ['lista'] }, { fingerprint: 'equipo-2' }];
      rows[5].devices = [{ fingerprint: { hash: 'equipo-2' } }];
      mockSupabase.range.mockResolvedValue({ data: rows, count: rows.length, error: null });
      const result = await getUsersList();
      expect(result.filter(user => user.sharesDevice).map(user => user.id)).toEqual(['u0', 'u4', 'u5', 'u20']);
      expect(JSON.stringify(result)).not.toMatch(/devices|fingerprint|last_seen|equipo/i);
    });

    it('should return mapped array of users', async () => {
      mockSupabase.range.mockResolvedValue({
        count: 1,
        data: [{
          id: 'user-1',
          full_name: 'Player One',
          wallets: [{ currency: 'COP', balance_cents: 1000 }],
          is_banned: false,
          stats: [{ games_played: 5, games_won: 2 }],
          devices: [{ fingerprint: 'xyz' }]
        }],
        error: null,
      });

      const result = await getUsersList();
      expect(result).toHaveLength(1);
      expect(result[0].balance_cents).toBeNull();
      expect(result[0].stats?.games_played).toBe(5);
      expect(result[0].display_name).toBe('Player One');
    });

    it('should default stats to 0 if not present', async () => {
      mockSupabase.range.mockResolvedValue({
        count: 1,
        data: [{
          id: 'user-2',
          full_name: 'Player Two',
          wallets: [],
          is_banned: false,
          stats: null,
          devices: []
        }],
        error: null,
      });

      const result = await getUsersList();
      expect(result[0].stats?.games_played).toBe(0);
    });

    it('normaliza datos parciales de perfil sin filtrar usuarios validos', async () => {
      mockSupabase.range.mockResolvedValue({
        count: 1,
        data: [{
          id: 'abc-def-ghi',
          full_name: null,
          username: null,
          phone: null,
          role: 'player',
          wallets: { balance_cents: 2500, currency: 'DEMO' },
          is_banned: false,
          stats: { games_played: 7, games_won: 3 },
          devices: [],
          created_at: '2026-06-20T10:00:00.000Z',
        }],
        error: null,
      });

      const [user] = await getUsersList();

      expect(user).toEqual(expect.objectContaining({
        username: '',
        display_name: 'Desconocido',
        phone: 'abc',
        balance_cents: 2500,
        last_login: '2026-06-20T10:00:00.000Z',
        stats: { games_played: 7, games_won: 3 },
      }));
    });

    it('propaga errores de consulta sin intentar mapear datos incompletos', async () => {
      mockSupabase.range.mockResolvedValue({ data: null, error: new Error('query failed') });

      await expect(getUsersList()).rejects.toThrow('query failed');
    });

    it('rechaza usuarios sin sesion antes de consultar el listado', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });

      await expect(getUsersList()).rejects.toThrow('No autenticado');
      expect(mockSupabase.order).not.toHaveBeenCalled();
    });
  });

  describe('toggleBanStatus', () => {
    it('should correctly update banning details when banning a user', async () => {
      await toggleBanStatus('user-1', true, 'Cheating detected');

      expect(mockSupabase.rpc).toHaveBeenCalledWith('set_player_ban', {
        p_user_id: 'user-1', p_banned: true, p_reason: 'Cheating detected',
      });
    });

    it('should correctly clear ban details when unbanning a user', async () => {
      await toggleBanStatus('user-1', false);

      expect(mockSupabase.rpc).toHaveBeenCalledWith('set_player_ban', {
        p_user_id: 'user-1', p_banned: false, p_reason: null,
      });
    });

    it('usa motivo por defecto y deja la auditoría en la transacción SQL', async () => {
      await toggleBanStatus('user-2', true);

      expect(mockSupabase.rpc).toHaveBeenCalledWith('set_player_ban', {
        p_user_id: 'user-2', p_banned: true, p_reason: 'Violación de términos del local.',
      });
      expect(logAdminAction).not.toHaveBeenCalled();
      expect(revalidatePath).toHaveBeenCalledWith('/admin/users');
    });

    it('propaga errores de actualizacion y no audita cambios fallidos', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ error: new Error('update failed') });

      await expect(toggleBanStatus('user-1', false)).rejects.toThrow('update failed');

      expect(logAdminAction).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  it.each([100000, -100000])('impide un ajuste manual de %i aun con sesión AAL2', async delta => {
    await expect(adjustUserBalance('user-1', delta, 'Corrección de prueba')).rejects.toThrow('Beta 1');
    expect(createClient).not.toHaveBeenCalled();
    expect(logAdminAction).not.toHaveBeenCalled();
  });
});
