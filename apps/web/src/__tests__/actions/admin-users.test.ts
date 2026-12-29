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

    const item = {
      id: '87000000-0000-4000-8000-000000000003', created_at: '2026-05-18T10:00:00.123456+00:00',
      display_name: 'Ana Mesa', username: 'ana', phone: '', role: 'player', is_banned: false,
      ban_reason: null, balance_cents: 2500, sharesDevice: true, games_played: 7,
    };

    it('solo consulta la página autorizada y conserva los microsegundos del cursor', async () => {
      const before = { id: item.id, created_at: item.created_at };
      const page = { items: [{ ...item, created_at: null, balance_cents: null }], more: false };
      mockSupabase.rpc.mockResolvedValueOnce({ data: page, error: null });
      await expect(getUsersList({ sharedOnly: true, query: ' Ana ', before })).resolves.toEqual(page);
      expect(mockSupabase.rpc).toHaveBeenCalledWith('admin_user_directory', {
        p_query: 'Ana', p_shared_only: true, p_before_at: before.created_at, p_before_id: before.id,
      });
      expect(mockSupabase.from).not.toHaveBeenCalledWith('user_devices');
    });

    it('acepta una página llena y distingue el final del directorio', async () => {
      const items = Array.from({ length: 50 }, (_, i) => ({ ...item, id: item.id.slice(0,-2) + String(i).padStart(2, '0') }));
      mockSupabase.rpc.mockResolvedValueOnce({ data: { items, more: true } });
      await expect(getUsersList()).resolves.toEqual({ items, more: true });
      mockSupabase.rpc.mockResolvedValueOnce({ data: { items: [], more: false } });
      await expect(getUsersList({ before: { id: item.id, created_at: null } })).resolves.toEqual({ items: [], more: false });
      expect(mockSupabase.rpc).toHaveBeenLastCalledWith('admin_user_directory', {
        p_query: '', p_shared_only: false, p_before_at: null, p_before_id: item.id,
      });
    });

    it.each([
      { query: 'z'.repeat(161) }, { before: { id: 'ajeno', created_at: null } },
      { before: { id: item.id, created_at: 'ayer' } },
    ])('rechaza filtros o cursores inválidos (%#)', async input => {
      await expect(getUsersList(input)).rejects.toThrow();
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it.each([
      { data: null }, { data: {} }, { data: { items: [], more: true } },
      { data: { items: [item,item], more: false } },
      { data: { items: [{ ...item, sharesDevice: false }], more: false } },
      { data: { items: [{ ...item, fingerprint: 'privado' }], more: false } },
      { data: { items: [{ ...item, balance_cents: 0.1 }], more: false } },
      { data: { items: [item], more: false }, error: { message: 'privado' } },
    ])('no presenta una lectura inválida como directorio vacío (%#)', async result => {
      mockSupabase.rpc.mockResolvedValueOnce(result);
      await expect(getUsersList({ sharedOnly: true })).rejects.toThrow('No se pudo verificar el directorio');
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

  describe('adjustUserBalance', () => {
    it.each([null, '', '   '])('impide el ajuste sin referencia útil (%j)', async ref => {
      await expect(adjustUserBalance('jugador', 25, 'Corrección', ref as string)).rejects.toThrow('Falta la referencia');
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it('rechaza montos fraccionarios y respuestas sin confirmación', async () => {
      await expect(adjustUserBalance('user-1', 0.5, 'Ajuste', 'op-1')).rejects.toThrow('Monto no válido');
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
      mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: null });
      await expect(adjustUserBalance('user-1', 5000, 'Ajuste', 'op-1')).rejects.toThrow('no confirmó');
      expect(logAdminAction).not.toHaveBeenCalled();
    });
    it('should call admin_adjust_user_balance RPC with positive delta', async () => {
      const result = await adjustUserBalance('user-1', 5000, 'Bonificación por evento', 'op-1');

      expect(mockSupabase.rpc).toHaveBeenCalledWith('admin_adjust_user_balance', {
        p_user_id: 'user-1',
        p_delta_cents: 5000,
        p_operation_id: 'op-1',
        p_reason: 'Bonificación por evento',
      });
      expect(result.success).toBe(true);
    });

    it('should call admin_adjust_user_balance RPC with negative delta', async () => {
      await adjustUserBalance('user-1', -3000, 'Corrección por error', 'op-1');

      expect(mockSupabase.rpc).toHaveBeenCalledWith('admin_adjust_user_balance', expect.objectContaining({
        p_user_id: 'user-1',
        p_delta_cents: -3000,
        p_reason: 'Corrección por error',
      }));
    });

    it('la misma operación no crea avisos ni registros adicionales en la web', async () => {
      await adjustUserBalance('user-1', 5000, 'Premio', 'op-1');
      expect(mockSupabase.insert).not.toHaveBeenCalled();
      expect(logAdminAction).not.toHaveBeenCalled();
      expect(revalidatePath).toHaveBeenCalledWith('/admin/users');
    });

    it('should throw if delta is zero', async () => {
      await expect(adjustUserBalance('user-1', 0, 'No aplica', 'op-1'))
        .rejects.toThrow('El monto debe ser diferente de cero');
    });

    it('should throw if reason is empty', async () => {
      await expect(adjustUserBalance('user-1', 1000, '   ', 'op-1'))
        .rejects.toThrow('El motivo del ajuste es obligatorio');
    });

    it('should throw when RPC returns an error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { error: 'Saldo insuficiente' },
        error: null,
      });

      await expect(adjustUserBalance('user-1', -99999, 'Test', 'op-1'))
        .rejects.toThrow('Saldo insuficiente');
    });

    it('should throw when RPC call fails with supabase error', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'Database connection lost' },
      });

      await expect(adjustUserBalance('user-1', 1000, 'Test', 'op-1'))
        .rejects.toThrow('Database connection lost');
    });

    it('rechaza ajustes de saldo cuando la sesion admin esta en AAL1', async () => {
      mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: 'aal1', nextLevel: 'aal2' },
        error: null,
      });

      await expect(adjustUserBalance('user-1', 1000, 'Test', 'op-1'))
        .rejects.toThrow('Se requiere autenticación multifactor');

      expect(mockSupabase.rpc).not.toHaveBeenCalled();
      expect(mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel).toHaveBeenCalled();
    });

    it('falla cerrado si no puede determinar el nivel AAL', async () => {
      mockSupabase.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
        data: null,
        error: null,
      });

      await expect(adjustUserBalance('user-1', 1000, 'Test', 'op-1'))
        .rejects.toThrow('Se requiere autenticación multifactor');

      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('should reject non-admin users', async () => {
      mockSupabase.single.mockResolvedValue({ data: { role: 'player' }, error: null });

      await expect(adjustUserBalance('user-1', 1000, 'Test', 'op-1'))
        .rejects.toThrow('Acceso denegado');
    });
  });
});
