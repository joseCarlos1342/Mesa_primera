/**
 * @jest-environment node
 */
import { getTransferReceipt, lookupUserByPhone, transferToPlayer } from '@/app/actions/transfer'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))
jest.mock('@/utils/redis', () => ({ redis: { publish: jest.fn() } }))
jest.mock('@/app/actions/anti-fraud', () => ({ enforceRateLimiting: jest.fn() }))

import { redis } from '@/utils/redis'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'

describe('Transfer Server Actions', () => {
  let mockSupabase: any

  beforeEach(() => {
    jest.resetAllMocks()

    mockSupabase = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }),
      },
      rpc: jest.fn().mockResolvedValue({ data: null, error: null }),
    }

    ;(createClient as jest.Mock).mockResolvedValue(mockSupabase)
    ;(redis.publish as jest.Mock).mockResolvedValue(1)
    ;(enforceRateLimiting as jest.Mock).mockResolvedValue({ success: true })
  })

  describe('getTransferReceipt', () => {
    const op = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33'

    it('consulta el monto por emisor y referencia, sin volver a ejecutar la transferencia', async () => {
      const query = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: { amount_cents: 100000 }, error: null }) }
      mockSupabase.from = jest.fn(() => query)
      await expect(getTransferReceipt('user-1', op)).resolves.toBe(100000)
      expect(mockSupabase.from).toHaveBeenCalledWith('player_transfers')
      expect(query.select).toHaveBeenCalledWith('amount_cents')
      expect(query.eq.mock.calls).toEqual([['sender_id', 'user-1'], ['operation_id', op]])
      query.maybeSingle.mockResolvedValueOnce({ data: { amount_cents: 100000 }, error: {} })
      await expect(getTransferReceipt('user-1', op)).resolves.toBeNull()
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it('rechaza referencias dañadas, otra sesión y credenciales vencidas', async () => {
      await expect(getTransferReceipt('user-1', 'mal')).resolves.toBeNull()
      await expect(getTransferReceipt('otro', op)).resolves.toBeNull()
      mockSupabase.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: {} })
        .mockResolvedValueOnce({ data: { user: null } })
      await expect(getTransferReceipt('user-1', op)).resolves.toBeNull()
      await expect(getTransferReceipt('user-1', op)).resolves.toBeNull()
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
    })

    it.each([null, -1, 0, 100001, 51000000, '100000'])('no presenta un recibo inválido (%s)', async amount => {
      mockSupabase.from = jest.fn(() => ({
        select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: amount === null ? null : { amount_cents: amount } }),
      }))
      await expect(getTransferReceipt('user-1', op)).resolves.toBeNull()
    })
  })

  describe('lookupUserByPhone', () => {
    it.each([1, 2])('frena la búsqueda antes de la RPC al agotarse el contador %i', async exhausted => {
      const limit = jest.mocked(enforceRateLimiting)
      if (exhausted === 2) limit.mockResolvedValueOnce({ success: true })
      limit.mockResolvedValueOnce({ error: 'Demasiados intentos.' })
      await expect(lookupUserByPhone('3000000000')).resolves.toEqual({ error: 'Demasiados intentos.' })
      expect(limit).toHaveBeenCalledTimes(exhausted)
      expect(limit).toHaveBeenNthCalledWith(1, 'transfer_lookup', 30, 60)
      if (exhausted === 2) expect(limit).toHaveBeenLastCalledWith('transfer_lookup', 10, 60, 'user-1')
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
    })

    it('returns error when not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } })
      const result = await lookupUserByPhone('+573001234567')
      expect(result).toEqual({ error: 'No autenticado' })
    })

    it('returns error for invalid phone format', async () => {
      const result = await lookupUserByPhone('abc')
      expect(result).toEqual({ error: 'Número de teléfono inválido' })
    })

    it('returns error when phone too short', async () => {
      const result = await lookupUserByPhone('123')
      expect(result).toEqual({ error: 'Número de teléfono inválido' })
    })

    it('returns user data on successful lookup', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { found: true, user_id: 'user-2', username: 'TestPlayer', avatar_url: '/avatar.png', level: 5 },
        error: null,
      })

      const result = await lookupUserByPhone('+573001234567')
      expect(mockSupabase.rpc).toHaveBeenCalledWith('lookup_user_by_phone', { p_phone: '+573001234567' })
      expect(result).toEqual({
        user: { id: 'user-2', username: 'TestPlayer', avatar_url: '/avatar.png', level: 5 },
      })
    })

    it('returns error when phone not registered', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { found: false, error: 'Número no registrado' },
        error: null,
      })

      const result = await lookupUserByPhone('+573009999999')
      expect(result).toEqual({ error: 'Número no registrado' })
    })

    it('returns error on RPC failure', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: null,
        error: { message: 'DB error' },
      })

      const result = await lookupUserByPhone('+573001234567')
      expect(result).toEqual({ error: 'Error al buscar usuario' })
    })

    it('normalizes Colombian mobile number to E.164', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { found: true, user_id: 'user-2', username: 'RealPlayer', avatar_url: null, level: 1 },
        error: null,
      })

      await lookupUserByPhone('3000000000')
      expect(mockSupabase.rpc).toHaveBeenCalledWith('lookup_user_by_phone', { p_phone: '+573000000000' })
    })

    it('normalizes legacy hackathon number (0000000002) to +570000000002', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { found: true, user_id: 'user-legacy', username: 'LegacyPlayer', avatar_url: null, level: 1 },
        error: null,
      })

      await lookupUserByPhone('0000000002')
      expect(mockSupabase.rpc).toHaveBeenCalledWith('lookup_user_by_phone', { p_phone: '+570000000002' })
    })

    it('normalizes legacy hackathon number (0000000003) to +570000000003', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { found: true, user_id: 'user-legacy-3', username: 'LegacyPlayer3', avatar_url: null, level: 1 },
        error: null,
      })

      await lookupUserByPhone('0000000003')
      expect(mockSupabase.rpc).toHaveBeenCalledWith('lookup_user_by_phone', { p_phone: '+570000000003' })
    })
  })

  describe('transferToPlayer', () => {
    const OP = 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33'
    const RECIPIENT = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22'

    it('returns error when not authenticated', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: null } })
      const result = await transferToPlayer(OP, RECIPIENT, 100000)
      expect(result).toEqual({ error: 'No autenticado' })
    })

    it.each([
      ['no-uuid', RECIPIENT, 100000, 'Operación inválida'],
      [OP, 'not-a-uuid', 100000, 'ID de destinatario inválido'],
      [OP, RECIPIENT, 5000, 'El monto mínimo es $1.000'],
      [OP, RECIPIENT, 150000, 'El monto debe ser múltiplo de $1.000 COP'],
      [OP, RECIPIENT, 50100000, 'El máximo por transferencia es $500.000'],
    ])('valida %s / %s / %s', async (op, recipient, amount, error) => {
      const result = await transferToPlayer(op, recipient, amount)
      expect(result).toEqual({ error })
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
    })

    it('limita al titular de la sesión antes del cobro aun cuando la IP tiene cupo', async () => {
      const limit = jest.mocked(enforceRateLimiting)
      limit.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ error: 'Espera' })
      await expect(transferToPlayer(OP, RECIPIENT, 100000)).resolves.toEqual({ error: 'Espera' })
      expect(limit.mock.calls).toEqual([['transfer_player', 10, 60], ['transfer_player', 10, 60, 'user-1']])
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it('respeta el límite de intentos', async () => {
      ;(enforceRateLimiting as jest.Mock).mockResolvedValue({ error: 'Demasiados intentos.' })
      const result = await transferToPlayer(OP, RECIPIENT, 100000)
      expect(result).toEqual({ error: 'Demasiados intentos.' })
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
    })

    it('no cobra a la cuenta de otra sesión si cambió el emisor durante la revisión', async () => {
      await expect(transferToPlayer(OP, RECIPIENT, 100000, 'user-2')).resolves.toHaveProperty('error')
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it('llama a transfer_from_wallet con el operationId y avisa a la mesa del receptor', async () => {
      mockSupabase.rpc.mockResolvedValue({
        data: { success: true, operation_id: OP, recipient_id: RECIPIENT, display_reference: 'TRF-8', sender_balance_after: 450000, recipient_name: 'PlayerTwo', amount_cents: 100000 },
        error: null,
      })

      const result = await transferToPlayer(OP, RECIPIENT, 100000)

      expect(mockSupabase.rpc).toHaveBeenCalledWith('transfer_from_wallet', {
        p_operation_id: OP,
        p_recipient_id: RECIPIENT,
        p_amount_cents: 100000,
      })
      expect(redis.publish).toHaveBeenCalledWith('wallet_credit', JSON.stringify({ userId: RECIPIENT }))
      expect(result).toEqual({
        success: true,
        operationId: OP,
        display_reference: 'TRF-8',
        senderBalanceAfter: 450000,
        recipientName: 'PlayerTwo',
        amountCents: 100000,
      })
    })

    it.each([
      { operation_id: RECIPIENT }, { recipient_id: OP }, { amount_cents: 99999 },
      { error: 'Saldo insuficiente' }, { error: { message: 'Error' } },
      { sender_balance_after: -1 }, { sender_balance_after: 0.01 }, { sender_balance_after: null },
    ])('no anuncia el abono con un recibo contradictorio %j', async invalid => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: {
        success: true, operation_id: OP, recipient_id: RECIPIENT, amount_cents: 100000,
        sender_balance_after: 0, recipient_name: 'Ana', display_reference: 'TRF-1', ...invalid,
      } })
      await expect(transferToPlayer(OP, RECIPIENT, 100000)).resolves.toMatchObject({
        error: expect.stringContaining('confirmar'), retryable: true,
      })
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it('acepta un recibo idempotente de la misma operación incluso con saldo final cero', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: {
        success: true, idempotent: true, operation_id: OP, recipient_id: RECIPIENT,
        amount_cents: 100000, sender_balance_after: 0, recipient_name: 'Ana',
      } })
      await expect(transferToPlayer(OP.toUpperCase(), RECIPIENT.toUpperCase(), 100000)).resolves.toMatchObject({
        success: true, operationId: OP, senderBalanceAfter: 0,
      })
      expect(mockSupabase.rpc).toHaveBeenCalledTimes(1)
    })

    it('no consulta ni envía con una sesión que devuelve titular y error', async () => {
      mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: 'user' } }, error: new Error('caducada') })
      await expect(lookupUserByPhone('3001234567')).resolves.toEqual({ error: 'No autenticado' })
      await expect(transferToPlayer(OP, RECIPIENT, 100000)).resolves.toEqual({ error: 'No autenticado' })
      expect(mockSupabase.rpc).not.toHaveBeenCalled()
    })

    it('distingue un teléfono ausente de un fallo al consultar', async () => {
      mockSupabase.rpc.mockResolvedValueOnce({ data: { found: false }, error: null })
      await expect(lookupUserByPhone('3001234567')).resolves.toEqual({ error: 'Número no registrado en la plataforma' })
    })

    it('confirma aunque Redis no esté disponible', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { success: true, operation_id: OP, recipient_id: RECIPIENT, sender_balance_after: 0, recipient_name: 'Ana', amount_cents: 100000 }, error: null })
      ;(redis.publish as jest.Mock).mockRejectedValue(new Error('sin redis'))
      const result = await transferToPlayer(OP, RECIPIENT, 100000)
      expect(result).toMatchObject({ success: true, operationId: OP })
    })

    it('devuelve el error de negocio sin marcarlo como reintentable', async () => {
      mockSupabase.rpc.mockResolvedValue({ data: { error: 'Saldo insuficiente' }, error: null })
      const result = await transferToPlayer(OP, RECIPIENT, 100000)
      expect(result).toEqual({ error: 'Saldo insuficiente', retryable: false })
      expect(redis.publish).not.toHaveBeenCalled()
    })

    it.each([
      [{ data: null, error: { message: 'connection refused' } }],
      [{ data: { error: 7 }, error: null }],
      [{ data: { error: '  ' }, error: null }],
      [{ data: { success: false }, error: null }],
    ])('marca como reintentable un fallo transitorio (%o)', async (response) => {
      mockSupabase.rpc.mockResolvedValue(response)
      const result = await transferToPlayer(OP, RECIPIENT, 100000)
      expect(result).toEqual({ error: 'No pudimos confirmar la transferencia. Inténtalo de nuevo.', retryable: true })
    })
  })
})
