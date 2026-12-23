/**
 * @jest-environment node
 */
import { getBroadcastHistory, sendBroadcast, sendPlayerNotice } from '../admin-broadcast'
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
      mfa: { getAuthenticatorAssuranceLevel: jest.fn().mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null }) },
      getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null }),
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

  it('notifica al motor configurado solo después de confirmar la audiencia', async () => {
    const receipt = { broadcastId: 'aviso', audienceCount: 1, createdAt: '2026-07-01T00:00:00Z' }
    const confirmation = Promise.withResolvers<{ data: typeof receipt; error: null }>()
    const entered = Promise.withResolvers<void>()
    const rpc = jest.fn(() => {
      entered.resolve()
      return confirmation.promise
    })
    ;(createClient as jest.Mock).mockResolvedValue({ ...createAdminSupabaseMock(), rpc })
    jest.replaceProperty(process, 'env', {
      ...process.env, GAME_SERVER_URL: 'https://motor.test', INTERNAL_API_SECRET: 'valor-de-prueba',
    })
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 204 }))
    const result = sendBroadcast({ type: 'security', title: 'Cambio', body: 'Texto' })
    await entered.promise
    expect(fetch).not.toHaveBeenCalled()
    confirmation.resolve({ data: receipt, error: null })
    await expect(result).resolves.toMatchObject({ success: true, broadcastId: receipt.broadcastId })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('https://motor.test/api/internal/broadcast', expect.objectContaining({
      headers: { 'Content-Type': 'application/json', 'x-internal-secret': 'valor-de-prueba' },
    }))
    expect(fetch.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[0])
  })

  it('respeta el recibo durable al fallar la difusión en tiempo real', async () => {
    const receipt = { broadcastId: 'aviso', audienceCount: 2, createdAt: '2026-07-01T00:00:00Z' }
    const rpc = jest.fn().mockResolvedValue({ data: receipt, error: null })
    ;(createClient as jest.Mock).mockResolvedValue({ ...createAdminSupabaseMock(), rpc })
    const env = { ...process.env, INTERNAL_API_SECRET: 'valor-de-prueba' }
    jest.replaceProperty(process, 'env', env)
    delete process.env.GAME_SERVER_URL
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'))
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const input = { type: 'security', title: 'Cambio', body: 'Texto' } as const
    await expect(sendBroadcast(input)).resolves.toEqual({ success: true, broadcastId: 'aviso', audienceCount: 2 })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('http://localhost:2567/api/internal/broadcast', expect.objectContaining({
      method: 'POST', redirect: 'error',
      body: JSON.stringify({ broadcastId: 'aviso', ...input, createdAt: receipt.createdAt }),
    }))
  })

  it('consulta únicamente el anuncio solicitado por identificador', async () => {
    const id = '00000000-0000-4000-8000-000000000013'
    const rpc = jest.fn().mockResolvedValue({ data: [{ id }], error: null })
    ;(createClient as jest.Mock).mockResolvedValue({ ...createAdminSupabaseMock(), rpc })
    await expect(getBroadcastHistory(50, id)).resolves.toEqual([{ id }])
    expect(rpc).toHaveBeenNthCalledWith(1, 'admin_broadcast_by_id', { p_id: id })
    expect(rpc).not.toHaveBeenCalledWith('admin_broadcast_history', expect.anything())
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
