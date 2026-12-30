import { readRecoveryReceipt, resolveRecoveredRoom } from '../recovery'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

describe('readRecoveryReceipt', () => {
  const userId = '00000000-1111-4444-8888-111111111111'
  const row = { status: 'cancelled_crash', refund_cents: 500_000 }
  function setup(data: unknown, error: Error | null = null) {
    const rpc = jest.fn().mockResolvedValue({ data, error })
    const getUser = jest.fn().mockResolvedValue({ data: { user: { id: userId } }, error: null })
    jest.mocked(createClient).mockResolvedValue({ auth: { getUser }, rpc } as never)
    return { rpc, getUser }
  }

  it('lee solo el recibo de la sesión actual para la sala solicitada', async () => {
    const { rpc } = setup([row])
    await expect(readRecoveryReceipt(' inicio ', userId)).resolves.toEqual({ refundCents: 500_000 })
    expect(rpc).toHaveBeenCalledWith('read_my_recovery_receipt', { p_room_id: 'inicio' })
    rpc.mockResolvedValueOnce({ data: [{ ...row, refund_cents: null }] })
    await expect(readRecoveryReceipt('inicio', userId)).resolves.toEqual({ refundCents: null })
  })

  it('no consulta recibos sin sesión, tras un cambio de cuenta o con entradas inválidas', async () => {
    const { getUser, rpc } = setup([row])
    await expect(readRecoveryReceipt(' ', userId)).resolves.toBeNull()
    await expect(readRecoveryReceipt('inicio', 'invalido')).resolves.toBeNull()
    expect(getUser).not.toHaveBeenCalled()
    getUser.mockResolvedValueOnce({ data: { user: null } })
      .mockResolvedValueOnce({ data: { user: { id: 'otro' } } })
      .mockResolvedValueOnce({ data: { user: { id: userId } }, error: new Error('caducó') })
    for (let i = 0; i < 3; i++) await expect(readRecoveryReceipt('inicio', userId)).resolves.toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('no atribuye abonos a un reloj, un error o una respuesta ambigua', async () => {
    const { rpc } = setup([row], new Error('sin confirmar'))
    for (const data of [null, [], [row, row], [{ ...row, status: 'manual_review' }],
      [{ ...row, refund_cents: 0 }], [{ ...row, refund_cents: 2.5 }]]) {
      rpc.mockResolvedValueOnce({ data })
      await expect(readRecoveryReceipt('inicio', userId)).resolves.toBeNull()
    }
    await expect(readRecoveryReceipt('inicio', userId)).resolves.toBeNull()
    rpc.mockRejectedValueOnce(new Error('Sin conexión'))
    await expect(readRecoveryReceipt('inicio', userId)).resolves.toBeNull()
  })
})

describe('resolveRecoveredRoom', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('rechaza la consulta si hay usuario pero Auth no confirma la sesión', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: [] })
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'jugador' } }, error: new Error('sesión caducada') }) }, rpc,
    })
    await expect(resolveRecoveredRoom('mesa')).resolves.toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([[], [{ status: 'resumed', recovered_room_id: 'sala', recovery_deadline_at: 'ayer' }]])(
    'no restaura una sala sin un plazo válido (%j)', async (...rows) => {
      const rpc = jest.fn().mockResolvedValue({ data: rows, error: null })
      ;(createClient as jest.Mock).mockResolvedValue({
        auth: { getUser: async () => ({ data: { user: { id: 'jugador' } } }) }, rpc,
      })
      await expect(resolveRecoveredRoom('mesa')).resolves.toBeNull()
      expect(rpc).toHaveBeenCalledWith('resolve_player_recovery_room', { p_original_room_id: 'mesa' })
    },
  )

  it('admite el plazo con zona horaria de PostgreSQL', async () => {
    const deadline = '2026-12-28T12:05:00.123456+00:00'
    const rpc = jest.fn().mockResolvedValue({data: [{
      status: 'recovery_pending', recovered_room_id: 'reemplazo', recovery_deadline_at: deadline,
    }], error:null})
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'jugador' } } }) }, rpc,
    })
    await expect(resolveRecoveredRoom('mesa')).resolves.toEqual({
      status: 'recovery_pending', recoveredRoomId: 'reemplazo', deadline,
    })
  })

  it('resuelve una sala recuperada para el usuario autenticado', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [{
        status: 'resumed',
        recovered_room_id: 'recovered-room-456',
        recovery_deadline_at: '2026-07-13T12:05:00.000Z',
      }],
      error: null,
    })
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } } }) },
      rpc,
    })

    await expect(resolveRecoveredRoom('room-123')).resolves.toEqual({
      status: 'resumed',
      recoveredRoomId: 'recovered-room-456',
      deadline: '2026-07-13T12:05:00.000Z',
    })
    expect(rpc).toHaveBeenCalledWith('resolve_player_recovery_room', {
      p_original_room_id: 'room-123',
    })
  })

  it('rechaza solicitudes sin sesión antes de consultar el RPC', async () => {
    const rpc = jest.fn()
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) },
      rpc,
    })

    await expect(resolveRecoveredRoom('room-123')).resolves.toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rechaza room ids inválidos antes de crear cliente', async () => {
    await expect(resolveRecoveredRoom('')).resolves.toBeNull()
    expect(createClient).not.toHaveBeenCalled()
  })

  it('no expone errores ni resultados incompletos del RPC', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: null, error: { message: 'database failure' } })
    ;(createClient as jest.Mock).mockResolvedValue({
      auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } } }) },
      rpc,
    })

    await expect(resolveRecoveredRoom('room-123')).resolves.toBeNull()
  })
})
