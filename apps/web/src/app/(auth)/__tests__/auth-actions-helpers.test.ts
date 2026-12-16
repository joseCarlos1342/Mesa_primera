import { cookies } from 'next/headers'
import { enforceSessionPolicy } from '../auth-actions-helpers'
import { redis } from '@/utils/redis'
import { createClient } from '@/utils/supabase/server'

const cookieSet = jest.fn()

jest.mock('next/headers', () => ({
  cookies: jest.fn(),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/utils/redis', () => ({
  redis: {
    publish: jest.fn(),
  },
}))

function buildSupabase() {
  return {
    auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } } }), signOut: jest.fn() },
    rpc: jest.fn().mockResolvedValue({ data: 'device-123', error: null }),
  }
}

describe('enforceSessionPolicy', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(cookies as jest.Mock).mockResolvedValue({ set: cookieSet })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('guarda el device id, actualiza el perfil y publica session_kick', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    ;(redis.publish as jest.Mock).mockResolvedValue(1)

    await enforceSessionPolicy('user-123')

    expect(cookieSet).toHaveBeenCalledWith('session_device_id', 'device-123', {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
    expect(supabase.rpc).toHaveBeenCalledWith('rotate_my_profile_device')
    expect(redis.publish).toHaveBeenCalledWith(
      'session_kick',
      JSON.stringify({ userId: 'user-123', deviceId: 'device-123' }),
    )
  })

  it.each(['Redis offline', 'HTTP 429'])('mantiene la sesión por cookie ante %s al publicar', async fallo => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    ;(redis.publish as jest.Mock).mockRejectedValue(new Error(fallo))

    await expect(enforceSessionPolicy('user-123')).resolves.toBeUndefined()

    expect(cookieSet).toHaveBeenCalledWith('session_device_id', 'device-123', expect.any(Object))
    expect(supabase.rpc).toHaveBeenCalledWith('rotate_my_profile_device')
    expect(warnSpy).toHaveBeenCalledWith('[SESSION_POLICY] No se pudo avisar del cierre de la sesión anterior.')
  })

  it('no rota la sesión ajena ni publica sin confirmación de la base', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    await expect(enforceSessionPolicy('otro')).rejects.toThrow()
    expect(supabase.rpc).not.toHaveBeenCalled()
    supabase.rpc.mockResolvedValue({ data: null, error: new Error('offline') })
    await expect(enforceSessionPolicy('user-123')).rejects.toThrow()
    expect(cookieSet).not.toHaveBeenCalled()
    expect(redis.publish).not.toHaveBeenCalled()
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    supabase.rpc.mockRejectedValueOnce(new Error('offline'))
    await expect(enforceSessionPolicy('user-123')).rejects.toThrow()
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(3)
  })
})
