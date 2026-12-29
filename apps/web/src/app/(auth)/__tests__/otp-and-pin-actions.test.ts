import { betaCampaignError } from '@/lib/security/beta-campaign'
import crypto from 'crypto'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/utils/supabase/server'
import { enforceSessionPolicy } from '../auth-actions-helpers'
import { allowPin, limitAttempts } from '../player-challenges'
import { verifyTurnstile } from '@/lib/security/turnstile'
import {
  enrollAdminTotp,
  loginWithPhone,
  loginWithPin,
  registerPlayer,
  resendOtp,
  setPlayerPin,
  signOut,
  startPinRecovery,
  verifyAdminTotpSetup,
  verifyOtp,
} from '../auth-actions'

jest.mock('@/lib/security/beta-campaign', () => ({
  betaCampaignError: jest.fn().mockResolvedValue(null), reserveBetaSms: jest.fn().mockResolvedValue('ticket'),
}))

const TEST_PHONE_LOCAL = '3000000000'
const TEST_PHONE_E164 = '+573000000000'

const cookieGet = jest.fn()
const cookieSet = jest.fn()
const mockAfter = jest.fn()

jest.mock('next/server', () => ({ after: mockAfter }))

jest.mock('../player-challenges', () => ({
  limitAttempts: jest.fn().mockResolvedValue(null),
  beginSms: jest.fn().mockResolvedValue({ confirm: jest.fn() }),
  currentSms: jest.fn().mockResolvedValue({ phone: '+573000000000', consume: async () => true }),
  expired: 'Verificación vencida',
  allowPin: jest.fn().mockResolvedValue(true),
  consumePin: jest.fn().mockResolvedValue(true),
}))

jest.mock('@/lib/security/turnstile', () => ({
  verifyTurnstile: jest.fn().mockResolvedValue({ success: true }),
}))

jest.mock('@/app/actions/anti-fraud', () => ({
  enforceRateLimiting: jest.fn().mockResolvedValue({ success: true }),
}))

jest.mock('next/headers', () => ({
  cookies: jest.fn(),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
  createAdminClient: jest.fn(),
}))

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('NEXT_REDIRECT')
  }),
}))

jest.mock('../auth-actions-helpers', () => ({
  enforceSessionPolicy: jest.fn().mockResolvedValue(undefined),
}))

function formData(fields: Record<string, string>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value)
  }
  data.set('cf-turnstile-response', 'test-token')
  data.set('adult', 'on')
  data.set('terms', 'on')
  return data
}

function buildSupabase(overrides: Record<string, unknown> = {}) {
  const firstEq = jest.fn().mockReturnThis()
  const secondEq = jest.fn().mockResolvedValue({ error: null })
  const update = jest.fn().mockReturnValue({ eq: firstEq })
  firstEq.mockReturnValue({ eq: secondEq })

  const supabase = {
    auth: {
      verifyOtp: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
      getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
      updateUser: jest.fn().mockResolvedValue({ error: null }),
      signInWithOtp: jest.fn().mockResolvedValue({ error: null }),
      signOut: jest.fn().mockResolvedValue({ error: null }),
      mfa: {
        enroll: jest.fn().mockResolvedValue({
          data: { id: 'factor-1', totp: { qr_code: 'qr-svg', secret: 'secret-123' } },
          error: null,
        }),
        challenge: jest.fn().mockResolvedValue({ data: { id: 'challenge-1' }, error: null }),
        verify: jest.fn().mockResolvedValue({ error: null }),
      },
    },
    rpc: jest.fn().mockImplementation((name: string) => {
      if (name === 'check_account_eligibility') {
        return Promise.resolve({ data: { blocked: false }, error: null })
      }
      if (name === 'user_has_pin') return Promise.resolve({ data: false, error: null })
      if (name === 'check_phone_exists') {
        return Promise.resolve({ data: true, error: null })
      }
      return Promise.resolve({ data: null, error: null })
    }),
    from: jest.fn().mockReturnValue({ update }),
    update,
    firstEq,
    secondEq,
    ...overrides,
  }

  return supabase
}

describe('OTP y PIN auth actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockAfter.mockReset()
    cookieGet.mockReset().mockReturnValue(undefined)
    ;(cookies as jest.Mock).mockResolvedValue({ get: cookieGet, set: cookieSet })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(crypto, 'randomUUID').mockReturnValue('trusted-device-123' as `${string}-${string}-${string}-${string}-${string}`)
    ;(createAdminClient as jest.Mock).mockResolvedValue({
      auth: {
        admin: {
          updateUserById: jest.fn().mockResolvedValue({ error: null }),
        },
      },
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('verifyOtp sincroniza el teléfono verificado por Auth y redirige a PIN', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'register',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.verifyOtp).toHaveBeenCalledWith({
      phone: TEST_PHONE_E164,
      token: '123456',
      type: 'sms',
    })
    expect(supabase.rpc).toHaveBeenCalledWith('sync_my_auth_profile')
    expect(createAdminClient).not.toHaveBeenCalled()
    expect(redirect).toHaveBeenCalledWith('/register/player/pin')
  })

  it('bloquea el alta, la verificación pendiente y el reenvío de alta al cerrar la campaña', async () => {
    const data = formData({ phone: TEST_PHONE_LOCAL, fullName: 'Jose Carlos', nickname: 'ChepeNuevo', avatarId: 'as-oros' })
    const error = 'La Beta 1 está cerrada.'
    jest.mocked(betaCampaignError).mockResolvedValueOnce(error).mockResolvedValueOnce(error).mockResolvedValueOnce(error)
    await expect(registerPlayer(null, data)).resolves.toEqual({ error })
    await expect(verifyOtp(null, formData({ token: '123456', flow: 'register' }))).resolves.toEqual({ error })
    await expect(resendOtp('register', data)).resolves.toEqual({ error })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('registerPlayer devuelve fieldErrors para datos inválidos sin tocar Supabase', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(registerPlayer(null, formData({
      phone: '123',
      fullName: '',
      nickname: '',
      avatarId: 'as-oros',
    }))).resolves.toHaveProperty('fieldErrors')

    expect(createClient).not.toHaveBeenCalled()
  })

  it('registerPlayer rechaza un teléfono ya registrado antes de enviar OTP', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(registerPlayer(null, formData({
      phone: TEST_PHONE_LOCAL,
      fullName: 'Jose Carlos',
      nickname: 'ChepeNuevo',
      avatarId: 'as-oros',
    }))).resolves.toEqual({
      fieldErrors: { phone: 'Este número ya está registrado. Por favor, inicia sesión.' },
    })
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('registerPlayer devuelve mensaje seguro cuando el proveedor OTP está deshabilitado', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
      auth: {
        ...buildSupabase().auth,
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'otp_disabled' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(registerPlayer(null, formData({
      phone: TEST_PHONE_LOCAL,
      fullName: 'Jose Carlos',
      nickname: 'ChepeNuevo',
      avatarId: 'as-oros',
    }))).resolves.toEqual({
      error: 'El servicio de SMS no está disponible en este momento. Inténtalo más tarde.',
    })
  })

  it('registerPlayer devuelve mensajes seguros para claves Supabase legacy y errores de perfil', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
      auth: {
        ...buildSupabase().auth,
        signInWithOtp: jest.fn()
          .mockResolvedValueOnce({ error: { message: 'Invalid API key' } })
          .mockResolvedValueOnce({ error: { message: 'saving new user failed' } })
          .mockResolvedValueOnce({ error: { message: 'SMS provider down' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const data = () => formData({ phone: TEST_PHONE_LOCAL, fullName: 'Jose Carlos', nickname: 'ChepeNuevo', avatarId: 'as-oros' })

    await expect(registerPlayer(null, data())).resolves.toEqual({ error: expect.stringContaining('servidor de autenticación') })
    await expect(registerPlayer(null, data())).resolves.toEqual({ error: expect.stringContaining('Error al crear el perfil') })
    await expect(registerPlayer(null, data())).resolves.toEqual({ error: expect.stringContaining('No pudimos enviar') })
  })

  it.each(['vigente', 'inválido', 'rechazo', 'tiempo agotado', 'sin tarea', 'sin sesión'])(
    'difiere la comprobación del dispositivo anterior tras confirmar la sesión (%s)', async mode => {
      const supabase = buildSupabase()
      ;(createClient as jest.Mock).mockResolvedValue(supabase)
      const previous = mode === 'inválido' ? 'malformado' : 'bc9af550-85cc-4896-8d81-a73feff73927'
      cookieGet.mockReturnValueOnce({ value: previous })
      if (mode === 'sin sesión') jest.mocked(enforceSessionPolicy).mockRejectedValueOnce(Error(previous))
      const abortSignal = jest.fn().mockResolvedValue({ error: mode === 'rechazo' ? { code: 'error' } : null })
      if (mode === 'tiempo agotado') abortSignal.mockRejectedValueOnce(Error(previous))
      if (mode === 'sin tarea') mockAfter.mockImplementationOnce(() => { throw Error(previous) })
      const rpc = jest.fn().mockReturnValue({ abortSignal })
      ;(createAdminClient as jest.Mock).mockResolvedValue({ rpc })
      const login = verifyOtp(null, formData({
        phone: TEST_PHONE_E164, token: '654321', flow: 'device-verify',
      }))
      if (mode === 'sin sesión') await expect(login).resolves.toHaveProperty('error')
      else await expect(login).rejects.toThrow('NEXT_REDIRECT')
      expect(rpc).not.toHaveBeenCalled()
      if (mode === 'inválido' || mode === 'sin sesión') {
        expect(mockAfter).not.toHaveBeenCalled()
      } else {
        expect(mockAfter).toHaveBeenCalledTimes(1)
        if (mode !== 'sin tarea') {
          await mockAfter.mock.calls[0][0]()
          expect(createAdminClient).toHaveBeenCalledWith({ isolated: true })
          expect(rpc).toHaveBeenCalledWith('note_previous_device', {
            p_user_id: 'user-123', p_previous_device: previous,
          })
          expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal))
        }
      }
      expect(jest.mocked(console.error).mock.calls.flat().join(' ')).not.toContain(previous)
    },
  )

  it('verifyOtp en device-verify registra dispositivo confiable y completa sesión', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '654321',
      flow: 'device-verify',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.rpc).toHaveBeenCalledWith('check_account_eligibility', { p_user_id: 'user-123' })
    expect(cookieSet).toHaveBeenCalledWith('device_trusted_id', 'trusted-device-123', expect.objectContaining({
      httpOnly: true,
      maxAge: 60 * 60 * 24 * 30,
    }))
    expect(supabase.rpc).toHaveBeenCalledWith('register_trusted_device', {
      p_device_id: 'trusted-device-123',
      p_trust_days: 30,
    })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(cookieSet).toHaveBeenCalledWith('mesa_primera_auth_bypass', '1', expect.objectContaining({
      httpOnly: false,
      maxAge: 60,
    }))
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  it.each(['register', 'device-verify', 'recovery', 'login-set-pin'])(
    'asocia al campo el código SMS incorrecto o vencido en %s', async flow => {
      const supabase = buildSupabase({
        auth: {
          ...buildSupabase().auth,
          verifyOtp: jest.fn().mockResolvedValue({
            data: { user: null },
            error: { code: 'otp_expired', message: 'Token has expired or is invalid' },
          }),
        },
      })
      ;(createClient as jest.Mock).mockResolvedValue(supabase)
      await expect(verifyOtp(null, formData({
        phone: TEST_PHONE_E164,
        token: '123456',
        flow,
      }))).resolves.toEqual({ fieldErrors: { token: expect.stringContaining('El código es incorrecto') } })
      expect(redirect).not.toHaveBeenCalled()
    },
  )

  it('verifyOtp rechaza tokens inválidos antes de llamar Supabase', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '12',
      flow: 'register',
    }))).resolves.toEqual({ fieldErrors: { token: 'El código debe tener exactamente 6 dígitos' } })

    expect(createClient).not.toHaveBeenCalled()
  })

  it('verifyOtp bloquea antes de Supabase cuando el rate limit está agotado', async () => {
    jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiados códigos enviados.')

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'device-verify',
    }))).resolves.toEqual({ error: 'Demasiados códigos enviados.' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('verifyOtp devuelve error cuando Supabase verifica OTP sin usuario', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        verifyOtp: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'device-verify',
    }))).resolves.toEqual({ error: 'Error de verificación. Intenta de nuevo.' })
  })

  it('verifyOtp no avanza si no puede sincronizar el perfil', async () => {
    const supabase = buildSupabase({ rpc: jest.fn().mockResolvedValueOnce({ data: null, error: null }).mockResolvedValue({ error: { code: '42501' } }) })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'register',
    }))).resolves.toEqual({ error: expect.any(String) })
    expect(redirect).not.toHaveBeenCalled()
  })

  it('verifyOtp redirige a /register/player/pin para usuarios legacy con flow=login-set-pin', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'login-set-pin',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(redirect).toHaveBeenCalledWith('/register/player/pin')
    expect(supabase.rpc).toHaveBeenCalledWith('check_account_eligibility', { p_user_id: 'user-123' })
  })

  it('asocia al código el rechazo por vencimiento aunque el proveedor omita el identificador', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        verifyOtp: jest.fn().mockResolvedValue({
          data: { user: null },
          error: { message: 'Token has expired or is invalid' },
        }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'device-verify',
    }))).resolves.toEqual({ fieldErrors: { token: expect.stringContaining('El código es incorrecto') } })
  })

  it('una falla del servicio no culpa al jugador ni muestra detalles internos', async () => {
    const supabase = buildSupabase()
    supabase.auth.verifyOtp.mockResolvedValueOnce({
      data: { user: null },
      error: { code: 'unexpected_failure', message: 'Service unavailable' },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'register',
    }))).resolves.toEqual({ error: 'No pudimos verificar el código. Intenta de nuevo en unos minutos.' })
    expect(redirect).not.toHaveBeenCalled()
  })

  it('verifyOtp en dispositivo nuevo valida sanción, aplica sesión y redirige al dashboard', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'device-verify',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.rpc).toHaveBeenCalledWith('check_account_eligibility', { p_user_id: 'user-123' })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(cookieSet).toHaveBeenCalledWith('mesa_primera_auth_bypass', '1', expect.any(Object))
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  it('verifyOtp bloquea login cuando la sanción no tiene fecha de expiración (permanente)', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockImplementation((name: string) => {
        if (name === 'check_account_eligibility') {
          return Promise.resolve({
            data: { blocked: true, reason: 'fraude confirmado' },
            error: null,
          })
        }
        return Promise.resolve({ data: null, error: null })
      }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await verifyOtp(null, formData({ phone: TEST_PHONE_E164, token: '123456', flow: 'device-verify' }))

    expect(result).toEqual({ error: 'Tu cuenta ha sido suspendida permanentemente. Motivo: fraude confirmado' })
    expect(supabase.auth.signOut).toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('verifyOtp bloquea el login cuando no puede verificar la elegibilidad', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockImplementation((name: string) => {
        if (name === 'check_account_eligibility') {
          return Promise.reject(new Error('network down'))
        }
        return Promise.resolve({ data: null, error: null })
      }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'device-verify',
    }))).resolves.toEqual({
      error: 'No pudimos contactar al servidor de autenticación. Inténtalo de nuevo en unos minutos o contacta soporte si el problema persiste.',
    })

    expect(redirect).not.toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('verifyOtp bloquea login cuando la cuenta tiene sanción activa', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockImplementation((name: string) => {
        if (name === 'check_account_eligibility') {
          return Promise.resolve({
            data: { blocked: true, reason: 'fraude', expires_at: '2026-07-01T00:00:00.000Z' },
            error: null,
          })
        }
        return Promise.resolve({ data: null, error: null })
      }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await verifyOtp(null, formData({ phone: TEST_PHONE_E164, token: '123456', flow: 'device-verify' }))

    expect(result).toEqual({ error: expect.stringContaining('Tu cuenta está suspendida hasta') })
    expect(supabase.auth.signOut).toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('verifyOtp en recovery redirige a cambio de PIN', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyOtp(null, formData({
      phone: TEST_PHONE_E164,
      token: '123456',
      flow: 'recovery',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(redirect).toHaveBeenCalledWith('/recovery/pin')
  })

  it('loginWithPin bloquea antes de Supabase cuando el rate limit está agotado', async () => {
    jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiados intentos. Espera 60 segundos antes de volver a intentar.')

    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).resolves.toEqual({
      error: 'Demasiados intentos. Espera 60 segundos antes de volver a intentar.',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('startPinRecovery bloquea antes de Supabase cuando Turnstile falla', async () => {
    ;(verifyTurnstile as jest.Mock).mockResolvedValueOnce({
      success: false,
      error: 'Verificación de seguridad fallida. Intenta de nuevo.',
    })
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'Verificación de seguridad fallida. Intenta de nuevo.',
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('loginWithPhone bloquea antes de Supabase cuando Turnstile falla', async () => {
    ;(verifyTurnstile as jest.Mock).mockResolvedValueOnce({
      success: false,
      error: 'Verificación de seguridad fallida. Intenta de nuevo.',
    })
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPhone(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'Verificación de seguridad fallida. Intenta de nuevo.',
    })
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('loginWithPin devuelve fieldErrors para phone o pin mal formateados', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const phoneInvalid = await loginWithPin(null, formData({ phone: '123', pin: '123456' }))
    expect(phoneInvalid).toHaveProperty('fieldErrors')
    expect(phoneInvalid.fieldErrors).toEqual(
      expect.objectContaining({ phone: expect.any(String) }),
    )
    expect(createClient).not.toHaveBeenCalled()

    const pinInvalid = await loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '12a' }))
    expect(pinInvalid).toHaveProperty('fieldErrors')
    expect(pinInvalid.fieldErrors).toEqual(
      expect.objectContaining({ pin: expect.any(String) }),
    )
    expect(createClient).not.toHaveBeenCalled()
  })

  it('setPlayerPin devuelve fieldErrors cuando pin y pinConfirm no coinciden', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await setPlayerPin(null, formData({
      pin: '123456',
      pinConfirm: '654321',
      flow: 'register',
    }))

    expect(result).toEqual({
      fieldErrors: { pinConfirm: 'Las claves no coinciden' },
    })
    expect(supabase.auth.updateUser).not.toHaveBeenCalled()
    expect(createClient).not.toHaveBeenCalled()
  })

  it('setPlayerPin bloquea antes de Supabase cuando el rate limit está agotado', async () => {
    jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiados cambios de PIN.')

    await expect(setPlayerPin(null, formData({
      pin: '123456',
      pinConfirm: '123456',
      flow: 'register',
    }))).resolves.toEqual({ error: 'Demasiados cambios de PIN.' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('startPinRecovery devuelve fieldErrors para teléfono inválido sin tocar Supabase', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await startPinRecovery(null, formData({ phone: 'no-es-colombiano' }))

    expect(result).toMatchObject({ fieldErrors: { phone: expect.any(String) } })
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('startPinRecovery bloquea antes de Supabase cuando el rate limit está agotado', async () => {
    jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiadas recuperaciones.')

    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'Demasiadas recuperaciones.',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('loginWithPin devuelve error cuando la contraseña no entrega usuario', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({
      phone: TEST_PHONE_LOCAL,
      pin: '123456',
    }))).resolves.toEqual({ error: 'Error al iniciar sesión. Intenta de nuevo.' })
  })

  it('loginWithPin en dispositivo desconocido reporta outage de claves legacy cuando el OTP falla con ese motivo', async () => {
    cookieGet.mockReturnValue(undefined)
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'Legacy API keys are disabled' } }),
        signOut: jest.fn().mockResolvedValue({ error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))

    expect(result).toHaveProperty('error')
    expect(result.error).toEqual(expect.stringContaining('servidor de autenticación'))
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  it('loginWithPin devuelve mensaje seguro cuando falla el OTP de dispositivo desconocido', async () => {
    cookieGet.mockReturnValue(undefined)
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'otp_disabled' } }),
        signOut: jest.fn().mockResolvedValue({ error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({
      phone: TEST_PHONE_LOCAL,
      pin: '123456',
    }))).resolves.toEqual({ error: 'El servicio de SMS no está disponible en este momento. Inténtalo más tarde.' })
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  it('loginWithPin trata la ausencia de sanción (RPC sin fila) como cuenta habilitada', async () => {
    cookieGet.mockReturnValue({ value: 'device-1' })
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
      },
      rpc: jest.fn().mockImplementation((name: string) => {
        if (name === 'is_device_trusted') return Promise.resolve({ data: true, error: null })
        return Promise.resolve({ data: null, error: null })
      }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
    expect(supabase.auth.signOut).not.toHaveBeenCalled()
  })

  it('loginWithPin completa sesión en dispositivo confiable', async () => {
    cookieGet.mockReturnValue({ value: 'device-1' })
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
      },
      rpc: jest.fn().mockImplementation((name: string) => {
        if (name === 'is_device_trusted') return Promise.resolve({ data: true, error: null })
        if (name === 'check_account_eligibility') return Promise.resolve({ data: { blocked: false }, error: null })
        return Promise.resolve({ data: null, error: null })
      }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.rpc).toHaveBeenCalledWith('is_device_trusted', { p_phone: TEST_PHONE_E164, p_device_id: 'device-1' })
    expect(supabase.update).toHaveBeenCalledWith(expect.objectContaining({ last_login_at: expect.any(String) }))
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  it('loginWithPin normaliza errores de PIN y de OTP de dispositivo desconocido', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn()
          .mockResolvedValueOnce({ data: { user: null }, error: { message: 'Invalid login credentials' } })
          .mockResolvedValueOnce({ data: { user: null }, error: { message: 'Invalid API key' } })
          .mockResolvedValueOnce({ data: { user: null }, error: { message: 'otro error' } })
          .mockResolvedValueOnce({ data: { user: { id: 'user-123' } }, error: null }),
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'network fail' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).resolves.toEqual({ error: 'Número o clave incorrectos. Verifica tus datos.' })
    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).resolves.toEqual({ error: expect.stringContaining('servidor de autenticación') })
    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).resolves.toEqual({ error: 'Número o clave incorrectos. Verifica tus datos.' })
    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).resolves.toEqual({ error: 'No pudimos enviar el código de verificación. Inténtalo de nuevo.' })
  })

  it('loginWithPin redirige a verificacion de dispositivo cuando el OTP se envia correctamente en dispositivo desconocido', async () => {
    cookieGet.mockReturnValue(undefined)
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithPassword: jest.fn().mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPin(null, formData({ phone: TEST_PHONE_LOCAL, pin: '123456' }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.signOut).toHaveBeenCalled()
    expect(supabase.auth.signInWithOtp).toHaveBeenCalledWith({ phone: TEST_PHONE_E164, options: { shouldCreateUser: false } })
    expect(redirect).toHaveBeenCalledWith('/login/player/device-verify')
  })

  it('loginWithPhone devuelve fieldErrors para teléfonos inválidos', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPhone(null, formData({ phone: '123' }))).resolves.toHaveProperty('fieldErrors')
    expect(createClient).not.toHaveBeenCalled()
  })

  it('loginWithPhone devuelve mensaje seguro cuando OTP está deshabilitado', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'otp_disabled' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(loginWithPhone(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'El servicio de SMS no está disponible en este momento. Inténtalo más tarde.',
    })
  })

  it('no permite omitir un PIN existente ni crear una cuenta con permisos elevados', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    supabase.rpc.mockResolvedValueOnce({ data: true, error: null })
    await expect(loginWithPhone(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toHaveProperty('error')
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
    supabase.auth.signInWithOtp.mockResolvedValueOnce({ error: { message: 'user not found' } })
    await expect(loginWithPhone(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toHaveProperty('error')
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('setPlayerPin actualiza password, perfil, trusted device y entra al dashboard tras el registro', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(setPlayerPin(null, formData({
      pin: '123456',
      pinConfirm: '123456',
      flow: 'register',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.updateUser).toHaveBeenCalledWith({ password: '123456' })
    expect(supabase.rpc).toHaveBeenCalledWith('sync_my_auth_profile', { p_confirm_pin: true })
    expect(supabase.rpc).toHaveBeenCalledWith('register_trusted_device', {
      p_device_id: 'trusted-device-123',
      p_trust_days: 30,
    })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  it('setPlayerPin redirige a login cuando no hay usuario autenticado', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(setPlayerPin(null, formData({
      pin: '123456',
      pinConfirm: '123456',
      flow: 'register',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(redirect).toHaveBeenCalledWith('/login/player')
    expect(supabase.auth.updateUser).not.toHaveBeenCalled()
  })

  it('setPlayerPin en recovery actualiza sesión y vuelve al dashboard', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(setPlayerPin(null, formData({
      pin: '654321',
      pinConfirm: '654321',
      flow: 'recovery',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.updateUser).toHaveBeenCalledWith({ password: '654321' })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(redirect).toHaveBeenCalledWith('/dashboard')
  })

  it('reintenta sincronizar el PIN ya guardado y solo completa la sesión tras confirmar el perfil', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    const input = formData({ pin: '654321', pinConfirm: '654321', flow: 'register' })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ error: { code: 'network' } })
    await expect(setPlayerPin(null, input)).resolves.toEqual({ error: expect.stringContaining('sincronizar') })
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
    supabase.auth.updateUser.mockResolvedValueOnce({ error: { code: 'same_password' } })
    await expect(setPlayerPin(null, input)).rejects.toThrow('NEXT_REDIRECT')
    expect(supabase.rpc.mock.calls.filter(([name]) => name === 'sync_my_auth_profile')).toHaveLength(2)
    expect(enforceSessionPolicy).toHaveBeenCalledTimes(1)
  })

  it('same_password no sustituye la confirmación del perfil ni habilita el dispositivo', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    supabase.auth.updateUser.mockResolvedValueOnce({ error: { code: 'same_password' } })
    supabase.rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ error: { code: '42501' } })
    const input = formData({ pin: '654321', pinConfirm: '654321', flow: 'recovery' })
    await expect(setPlayerPin(null, input)).resolves.toEqual({ error: expect.stringContaining('sincronizar') })
    expect(supabase.rpc).toHaveBeenCalledTimes(2)
    expect(supabase.rpc).toHaveBeenCalledWith('sync_my_auth_profile', { p_confirm_pin: true })
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })

  it('setPlayerPin no completa el ingreso si falla Auth o la sincronización', async () => {
    const supabaseWithUpdateError = buildSupabase({
      auth: { ...buildSupabase().auth, updateUser: jest.fn().mockResolvedValue({ error: { message: 'weak password' } }) },
    })
    ;(createClient as jest.Mock).mockResolvedValueOnce(supabaseWithUpdateError)

    await expect(setPlayerPin(null, formData({ pin: '123456', pinConfirm: '123456', flow: 'register' }))).resolves.toEqual({ error: 'No se pudo configurar la clave. Intenta de nuevo.' })

    const supabaseWithProfileError = buildSupabase({ rpc: jest.fn().mockResolvedValueOnce({ data: null, error: null }).mockResolvedValue({ error: { code: '42501' } }) })
    ;(createClient as jest.Mock).mockResolvedValue(supabaseWithProfileError)

    await expect(setPlayerPin(null, formData({ pin: '654321', pinConfirm: '654321', flow: 'recovery' }))).resolves.toEqual({ error: expect.any(String) })
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('startPinRecovery no envía OTP cuando el teléfono no existe', async () => {
    const supabase = buildSupabase({
      rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'No encontramos una cuenta con este número. ¿Deseas registrarte?',
    })
    expect(supabase.rpc).toHaveBeenCalledWith('check_phone_exists', { p_phone: TEST_PHONE_E164 })
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('startPinRecovery envía OTP y redirige cuando el teléfono existe', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.signInWithOtp).toHaveBeenCalledWith({
      phone: TEST_PHONE_E164,
      options: { shouldCreateUser: false },
    })
    expect(redirect).toHaveBeenCalledWith('/recovery/verify')
  })

  it('startPinRecovery devuelve mensaje seguro cuando SMS está deshabilitado', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        signInWithOtp: jest.fn().mockResolvedValue({ error: { message: 'otp_disabled' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toEqual({
      error: 'El servicio de SMS no está disponible en este momento. Inténtalo más tarde.',
    })
  })

  it('la recuperación no crea un usuario aunque Auth no encuentre la cuenta', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    supabase.auth.signInWithOtp.mockResolvedValueOnce({ error: { message: 'user not found' } })
    await expect(startPinRecovery(null, formData({ phone: TEST_PHONE_LOCAL }))).resolves.toHaveProperty('error')
    expect(createAdminClient).not.toHaveBeenCalled()
    expect(supabase.auth.signInWithOtp).toHaveBeenCalledTimes(1)
  })

  it('enrollAdminTotp devuelve QR y secreto para una sesión admin válida', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(enrollAdminTotp()).resolves.toEqual({
      factorId: 'factor-1',
      qrCode: 'qr-svg',
      secret: 'secret-123',
    })
    expect(supabase.auth.mfa.enroll).toHaveBeenCalledWith({
      factorType: 'totp',
      issuer: 'Mesa Primera',
      friendlyName: 'Mesa Primera Admin',
    })
  })

  it('enrollAdminTotp devuelve el error crudo de mfa.enroll', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        mfa: {
          ...buildSupabase().auth.mfa,
          enroll: jest.fn().mockResolvedValue({ data: null, error: { message: 'factor limit reached' } }),
        },
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(enrollAdminTotp()).resolves.toEqual({ error: 'factor limit reached' })
  })

  it('enrollAdminTotp marca sesión expirada cuando no hay usuario', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(enrollAdminTotp()).resolves.toEqual({
      error: 'Sesión expirada. Inicia sesión de nuevo.',
      sessionExpired: true,
    })
  })

  it('verifyAdminTotpSetup exige factor y código', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyAdminTotpSetup(null, formData({ factorId: '', code: '' }))).resolves.toEqual({
      error: 'Factor ID y código son requeridos.',
    })
    expect(supabase.auth.mfa.challenge).not.toHaveBeenCalled()
  })

  it('verifyAdminTotpSetup retorna error cuando la sesión admin ya no es válida', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: { message: 'expired' } }),
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await verifyAdminTotpSetup(null, formData({ factorId: 'factor-1', code: '123456' }))

    expect(result).toEqual({ error: 'Sesión expirada. Inicia sesión de nuevo.' })
    expect(supabase.auth.mfa.challenge).not.toHaveBeenCalled()
  })

  it('verifyAdminTotpSetup oculta el error del proveedor cuando challenge falla', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        mfa: {
          ...buildSupabase().auth.mfa,
          challenge: jest.fn().mockResolvedValue({
            data: null,
            error: { message: 'factor not found' },
          }),
        },
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await verifyAdminTotpSetup(null, formData({ factorId: 'factor-1', code: '123456' }))

    expect(result).toEqual({ error: 'factor not found' })
    expect(supabase.auth.mfa.verify).not.toHaveBeenCalled()
  })

  it('verifyAdminTotpSetup devuelve error amigable cuando verify rechaza el código', async () => {
    const supabase = buildSupabase({
      auth: {
        ...buildSupabase().auth,
        mfa: {
          ...buildSupabase().auth.mfa,
          verify: jest.fn().mockResolvedValue({ error: { message: 'Invalid TOTP code' } }),
        },
      },
    })
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    const result = await verifyAdminTotpSetup(null, formData({ factorId: 'factor-1', code: '000000' }))

    expect(result).toEqual({ error: 'Código inválido. Asegúrate de ingresar el código actual de tu app.' })
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('verifyAdminTotpSetup verifica challenge, aplica sesión única y redirige al admin', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(verifyAdminTotpSetup(null, formData({
      factorId: 'factor-1',
      code: '123456',
    }))).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'factor-1' })
    expect(supabase.auth.mfa.verify).toHaveBeenCalledWith({
      factorId: 'factor-1',
      challengeId: 'challenge-1',
      code: '123456',
    })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-123')
    expect(redirect).toHaveBeenCalledWith('/admin')
  })

  it('signOut cierra sesión y redirige al destino solicitado', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)

    await expect(signOut('/login/admin')).rejects.toThrow('NEXT_REDIRECT')

    expect(supabase.auth.signOut).toHaveBeenCalled()
    expect(redirect).toHaveBeenCalledWith('/login/admin')
  })

  it('asocia los errores de invitación al campo si la beta requiere código', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, BETA_REGISTRATION_MODE: 'invite_only' })
    try {
      await expect(registerPlayer(null, new FormData())).resolves.toEqual({
        fieldErrors: { inviteCode: expect.stringContaining('invitación') },
      })
    } finally {
      env.restore()
    }
  })

  it('bloquea registerPlayer y el reenvío cuando BETA_REGISTRATION_MODE=closed (AUTH-01)', async () => {
    const prevMode = process.env.BETA_REGISTRATION_MODE
    process.env.BETA_REGISTRATION_MODE = 'closed'
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    try {
      const regResult = await registerPlayer(null, formData({
        phone: TEST_PHONE_LOCAL,
        fullName: 'Jose Carlos',
        nickname: 'AsDeOros',
      }))
      expect(regResult).toEqual({
        error: 'El registro de la Beta 1 está cerrado temporalmente. Inténtalo más tarde.',
      })

      await expect(resendOtp('register', formData({}))).resolves.toEqual(regResult)
      expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
    } finally {
      if (prevMode === undefined) delete process.env.BETA_REGISTRATION_MODE
      else process.env.BETA_REGISTRATION_MODE = prevMode
    }
  })

  it('limita los reenvíos por IP y por teléfono, y evita filtrar errores del proveedor', async () => {
    const supabase = buildSupabase()
    ;(createClient as jest.Mock).mockResolvedValue(supabase)
    jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiados intentos.')
    await expect(resendOtp('recovery', formData({}))).resolves.toEqual({ error: 'Demasiados intentos.' })
    jest.mocked(limitAttempts).mockResolvedValueOnce(null).mockResolvedValueOnce('Espera 60 segundos.')
    await expect(resendOtp('recovery', formData({}))).resolves.toEqual({ error: 'Espera 60 segundos.' })
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled()
    supabase.auth.signInWithOtp.mockResolvedValueOnce({ error: { message: 'rate limit' } })
    await expect(resendOtp('device-verify', formData({}))).resolves.toEqual({
      error: 'No pudimos enviar el código de verificación. Inténtalo de nuevo.',
    })
  })

  it.each(['Auth', 'perfil'])('cierra la sesión si no puede reactivar el permiso de PIN tras fallar %s', async cause => {
    const client = buildSupabase()
    if (cause === 'Auth') client.auth.updateUser.mockResolvedValueOnce({ error: { code: 'weak_password' } })
    else client.rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ error: { code: '42501' } })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    jest.mocked(allowPin).mockResolvedValueOnce(false)
    const input = formData({ pin: '654321', pinConfirm: '654321', flow: 'recovery' })
    await expect(setPlayerPin(null, input)).resolves.toEqual({ error: 'Verificación vencida' })
    expect(allowPin).toHaveBeenCalledWith('recovery', 'user-123')
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })

  it.each([registerPlayer, startPinRecovery])('no envía SMS con una respuesta de teléfono no booleana en %p', async action => {
    const client = buildSupabase()
    client.rpc.mockResolvedValueOnce({ data: 'false', error: null })
    ;(createClient as jest.Mock).mockResolvedValue(client)
    const input = formData({ phone: TEST_PHONE_LOCAL, fullName: 'Ana Prueba', nickname: 'Anita', terms: 'on', adult: 'on' })
    await expect(action(null, input)).resolves.toEqual({ error: expect.stringContaining('servidor de autenticación') })
    expect(client.auth.signInWithOtp).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })
})
