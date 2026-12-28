import { resolveRecoveredRoom } from '../recovery'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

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
