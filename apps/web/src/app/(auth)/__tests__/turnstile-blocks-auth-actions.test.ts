import { verifyTurnstile } from '@/lib/security/turnstile'
import { registerPlayer, loginWithPin, loginWithPhone, startPinRecovery, resendOtp } from '../auth-actions'
import { createClient } from '@/utils/supabase/server'

const TEST_PHONE_LOCAL = '3000000000'

jest.mock('@/lib/security/turnstile', () => ({
  verifyTurnstile: jest.fn().mockResolvedValue({
    success: false,
    error: 'Verificación de seguridad fallida. Recarga la página e intenta de nuevo.',
  }),
}))

jest.mock('@/app/actions/anti-fraud', () => ({
  enforceRateLimiting: jest.fn(),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

function buildFormData(fields: Record<string, string>) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    formData.set(key, value)
  }
  return formData
}

describe('turnstile blocks auth actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it.each([
    ['register', registerPlayer],
    ['login_pin', loginWithPin],
    ['login_phone', loginWithPhone],
    ['recovery', startPinRecovery],
    ['resend', (_: unknown, data: FormData) => resendOtp('login-set-pin', data)],
  ] as const)('exige el desafío de %s antes de llamar a Supabase', async (action, handler) => {
    const form = buildFormData({ action: 'otra' })
    await handler(null, form)
    expect(verifyTurnstile).toHaveBeenCalledWith(form, action)
    expect(createClient).not.toHaveBeenCalled()
  })

  it('bloquea registerPlayer antes de crear cliente Supabase', async () => {
    const result = await registerPlayer(null, buildFormData({
      phone: TEST_PHONE_LOCAL,
      fullName: 'Jose Carlos',
      nickname: 'Chepe',
      avatarId: 'as-oros',
    }))

    expect(result).toEqual({
      error: 'Verificación de seguridad fallida. Recarga la página e intenta de nuevo.',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('bloquea loginWithPin antes de llamar a signInWithPassword', async () => {
    const result = await loginWithPin(null, buildFormData({
      phone: TEST_PHONE_LOCAL,
      pin: '123456',
    }))

    expect(result).toEqual({
      error: 'Verificación de seguridad fallida. Recarga la página e intenta de nuevo.',
    })
    expect(createClient).not.toHaveBeenCalled()
  })
})
