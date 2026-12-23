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
      mockSupabase.order.mockResolvedValueOnce({ data: null, error: null });
      await expect(getUsersList()).resolves.toEqual([]);
    });

    it('mantiene las estadísticas parciales separadas por jugador', async () => {
      mockSupabase.order.mockResolvedValueOnce({ data: [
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

    it('should return mapped array of users', async () => {
      mockSupabase.order.mockResolvedValue({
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
      mockSupabase.order.mockResolvedValue({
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
      mockSupabase.order.mockResolvedValue({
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
      mockSupabase.order.mockResolvedValue({ data: null, error: new Error('query failed') });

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
