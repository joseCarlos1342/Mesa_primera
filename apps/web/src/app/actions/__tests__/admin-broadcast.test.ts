/**
 * @jest-environment node
 */
import { sendBroadcast, sendPlayerNotice } from '../admin-broadcast'
import { createClient } from '@/utils/supabase/server'

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}))

jest.mock('../admin-audit', () => ({
  logAdminAction: jest.fn(),
}))

function createAdminSupabaseMock() {
  return {
    auth: {
      mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) }, getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null }),
    },
    from: jest.fn((table: string) => {
      if (table === 'profiles') {
        return {
          select: jest.fn().mockReturnValue({
            eq: jest.fn((field: string) => {
              if (field === 'id') {
                return { single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }) }
              }
              return Promise.resolve({ data: [{ id: 'player-1' }], error: null })
            }),
          }),
        }
      }

      return {
        insert: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            single: jest.fn().mockResolvedValue({ data: { id: `${table}-1` }, error: null }),
          }),
        }),
      }
    }),
  }
}

describe('sendPlayerNotice', () => {
  const player = '50000000-0000-4000-8000-000000000002'
  it('exige MFA y valida el destino y el texto antes del envío individual', async () => {
    const client = createAdminSupabaseMock()
    const rpc = jest.fn().mockResolvedValue({ data: 'notice-id', error: null })
    const assurance = jest.fn().mockResolvedValueOnce({ data: { currentLevel: 'aal1' } })
      .mockResolvedValue({ data: { currentLevel: 'aal2' } })
    ;(createClient as jest.Mock).mockResolvedValue({
      ...client, rpc, auth: { ...client.auth, mfa: { getAuthenticatorAssuranceLevel: assurance } },
    })
    await expect(sendPlayerNotice(player, 'Hola')).rejects.toThrow(/multifactor/)
    await expect(sendPlayerNotice('todos', 'Hola')).rejects.toThrow(/inválido/)
    await expect(sendPlayerNotice(player, '   ')).rejects.toThrow(/inválido/)
    await expect(sendPlayerNotice(player, ' Hola ')).resolves.toEqual({ success: true })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('notify_user', {
      p_user_id: player, p_type: 'admin_message', p_title: 'Mensaje de administración', p_body: 'Hola',
    })
    rpc.mockResolvedValueOnce({ error: { message: 'interno' } })
    await expect(sendPlayerNotice(player, 'Hola')).rejects.toThrow('No se pudo confirmar el mensaje.')
  })
})

describe('sendBroadcast', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('rechaza título vacío antes de insertar', async () => {
    const supabase = createAdminSupabaseMock()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(sendBroadcast({ type: 'security', title: '   ', body: 'Mensaje válido' })).rejects.toThrow(
      'El título es obligatorio'
    )

    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza cuerpo vacío antes de insertar', async () => {
    const supabase = createAdminSupabaseMock()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(sendBroadcast({ type: 'security', title: 'Título válido', body: '   ' })).rejects.toThrow(
      'El mensaje es obligatorio'
    )

    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('rechaza contenido demasiado largo', async () => {
    const supabase = createAdminSupabaseMock()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(
      sendBroadcast({ type: 'security', title: 'x'.repeat(121), body: 'Mensaje válido' })
    ).rejects.toThrow('El título es demasiado largo')

    await expect(
      sendBroadcast({ type: 'security', title: 'Título válido', body: 'x'.repeat(5001) })
    ).rejects.toThrow('El mensaje es demasiado largo')
  })
})
