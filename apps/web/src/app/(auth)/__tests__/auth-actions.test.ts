import { limitAttempts } from '../player-challenges'
import { loginWithPin, setPlayerPin, startPinRecovery, loginAdmin, loginWithPhone, redeemAdminRecoveryCode, registerAdmin, registerPlayer, verifyAdminTotp, checkPhoneHasPin } from '../auth-actions'
import { createAdminClient, createClient } from '@/utils/supabase/server'
import { redirect } from 'next/navigation'
import { enforceSessionPolicy } from '../auth-actions-helpers'
import { enforceRateLimiting } from '@/app/actions/anti-fraud'

jest.mock('@/lib/admin-recovery-codes', () => ({
  hashAdminRecoveryCode: jest.fn((code: string) => `hash:${code}`),
}))

jest.mock('@/app/actions/admin-audit', () => ({
  logAdminAction: jest.fn(),
}))

jest.mock('../player-challenges', () => ({
  limitAttempts: jest.fn().mockResolvedValue(null),
  beginSms: jest.fn().mockResolvedValue({ confirm: jest.fn() }),
  currentSms: jest.fn().mockResolvedValue({ phone: '+573000000000', consume: async () => true }),
  allowPin: jest.fn().mockResolvedValue(true),
  consumePin: jest.fn().mockResolvedValue(true),
}))

jest.mock('@/lib/security/turnstile', () => ({
  verifyTurnstile: jest.fn().mockResolvedValue({ success: true }),
}))

// Mock de enforceRateLimiting
jest.mock('@/app/actions/anti-fraud', () => ({
  enforceRateLimiting: jest.fn().mockResolvedValue({ success: true })
}))

// Mock de next/headers
jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({ set: jest.fn() })
}))

// Mock supabase server 
jest.mock('@/utils/supabase/server', () => ({
  createAdminClient: jest.fn(),
  createClient: jest.fn(),
}))

// Mock next/navigation
jest.mock('next/navigation', () => ({
  redirect: jest.fn(),
}))

// Mock enforceSessionPolicy
jest.mock('../auth-actions-helpers', () => ({
  enforceSessionPolicy: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('@/lib/security/beta-campaign', () => ({
  betaCampaignError: jest.fn().mockResolvedValue(null), reserveBetaSms: jest.fn().mockResolvedValue('ticket'),
}))

describe('Auth Actions', () => {
  const TEST_PHONE_LOCAL = '3000000000'
  const TEST_PHONE_E164 = '+573000000000'
    let mockSignInWithOtp: ReturnType<typeof jest.fn>;

  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    // @ts-expect-error -- NODE_ENV is read-only but needs to be overridden for tests
    process.env.NODE_ENV = 'test'; // Ensure we don't hit the DEV bypass
    mockSignInWithOtp = jest.fn().mockResolvedValue({ error: null })
    const mockSupabase = {
      auth: {
        signInWithOtp: mockSignInWithOtp,
      },
      rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
    }
    ;(createClient as any).mockResolvedValue(mockSupabase)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('registerPlayer', () => {
    it('bloquea registro antes de Supabase cuando el rate limit está agotado', async () => {
      jest.mocked(limitAttempts).mockResolvedValueOnce('Demasiados intentos de registro.')
      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)
      formData.append('fullName', 'Jose Carlos')
      formData.append('nickname', 'Chepe')
      formData.append('avatarId', 'as-oros')
      formData.append('adult', 'on')
      formData.append('terms', 'on')

      await expect(registerPlayer({}, formData)).resolves.toEqual({ error: 'Demasiados intentos de registro.' })
      expect(createClient).not.toHaveBeenCalled()
    })

    const id = '56f10011-4404-4824-b01c-e2ebaa9f0aeb'
    it.each([
      [undefined, {}],
      [id, { beta_photo_ref: id }],
      ['referencia inválida', {}],
    ] as const)('registra solo una referencia válida de foto (%s)', async (photoRef, metadata) => {
      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)
      formData.append('fullName', 'Jose Carlos')
      formData.append('nickname', 'Chepe')
      formData.append('avatarId', 'as-oros')
      if (photoRef) formData.append('photoRef', photoRef)
      formData.append('adult', 'on')
      formData.append('terms', 'on')

      try {
        await registerPlayer({}, formData)
      } catch (e) {
        expect((e as Error).message).toBe('NEXT_REDIRECT')
      }

      expect(mockSignInWithOtp).toHaveBeenCalledWith({
        phone: TEST_PHONE_E164,
        options: {
          shouldCreateUser: true,
          data: {
            full_name: 'Jose Carlos',
            username: 'Chepe',
            avatar_url: 'as-oros',
            ...metadata,
            role: 'player',
            beta1_ticket: 'ticket',
            beta1_adult_confirmed: true,
            beta1_terms_accepted_at: expect.any(String),
          },
        },
      })
      expect(redirect).toHaveBeenCalledWith('/register/player/verify')
    })
  })

  describe('loginWithPhone', () => {
    beforeEach(() => {
      const rpc = jest.fn(async (name: string) => ({ data: name === 'check_phone_exists', error: null }))
      ;(createClient as jest.Mock).mockResolvedValue({ auth: { signInWithOtp: mockSignInWithOtp }, rpc })
    })

    it('debe llamar a signInWithOtp solo con el telefono y redirigir', async () => {
      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)

      try {
        await loginWithPhone({}, formData)
      } catch (e: any) {
        expect(e.message).toBe('NEXT_REDIRECT')
      }

      expect(mockSignInWithOtp).toHaveBeenCalledWith({
        phone: TEST_PHONE_E164,
        options: {
          shouldCreateUser: false
        }
      })
      expect(redirect).toHaveBeenCalledWith('/login/player/verify')
    })

    it('debe devolver un error si signInWithOtp falla', async () => {
      (mockSignInWithOtp as jest.Mock).mockResolvedValueOnce({ 
        error: { message: 'Error de prueba de SMS' } 
      })

      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)

      const result = await loginWithPhone({}, formData)

      expect(result).toEqual({ error: expect.stringContaining('No pudimos enviar') })
      expect(console.error).not.toHaveBeenCalled()
      expect(redirect).not.toHaveBeenCalled()
    })

    it('muestra un mensaje operativo cuando Supabase rechaza legacy API keys', async () => {
      ;(mockSignInWithOtp as jest.Mock).mockResolvedValueOnce({
        error: { message: 'Legacy API keys are disabled' },
      })

      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)

      const result = await loginWithPhone({}, formData)

      expect(result).toEqual({
        error: expect.stringContaining('servidor de autenticación'),
      })
      // Nunca filtramos el mensaje crudo del proveedor al usuario final
      expect((result as { error: string }).error).not.toContain('Legacy API keys')
      expect(redirect).not.toHaveBeenCalled()
    })
  })

  describe('checkPhoneHasPin', () => {
    it('devuelve true cuando la RPC responde con data=true', async () => {
      const mockSupabase = {
        auth: { signInWithOtp: jest.fn() },
        rpc: jest.fn().mockResolvedValue({ data: true, error: null }),
      }
      ;(createClient as any).mockResolvedValue(mockSupabase)

      await expect(checkPhoneHasPin(TEST_PHONE_LOCAL)).resolves.toBe(true)
      expect(mockSupabase.rpc).toHaveBeenCalledWith('user_has_pin', { p_phone: TEST_PHONE_E164 })
    })

    it('devuelve false cuando la RPC responde con data=false', async () => {
      const mockSupabase = {
        auth: { signInWithOtp: jest.fn() },
        rpc: jest.fn().mockResolvedValue({ data: false, error: null }),
      }
      ;(createClient as any).mockResolvedValue(mockSupabase)

      await expect(checkPhoneHasPin(TEST_PHONE_LOCAL)).resolves.toBe(false)
    })

    it('devuelve null (desconocido) cuando la RPC retorna un error — no debe caer a false silenciosamente', async () => {
      const mockSupabase = {
        auth: { signInWithOtp: jest.fn() },
        rpc: jest.fn().mockResolvedValue({
          data: null,
          error: { message: 'Legacy API keys are disabled' },
        }),
      }
      ;(createClient as any).mockResolvedValue(mockSupabase)

      await expect(checkPhoneHasPin(TEST_PHONE_LOCAL)).resolves.toBeNull()
    })

    it('devuelve null cuando createClient falla (sin env Supabase)', async () => {
      ;(createClient as any).mockRejectedValueOnce(new Error('Missing required Supabase environment variables'))

      await expect(checkPhoneHasPin(TEST_PHONE_LOCAL)).resolves.toBeNull()
    })
  })

  describe('checkPhoneHasPin', () => {
    it('devuelve null sin filtrar detalles cuando createClient lanza un valor no-Error', async () => {
      const consoleErrSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
      ;(createClient as any).mockImplementationOnce(() => {
        throw 'boom from createClient'
      })

      const result = await checkPhoneHasPin(TEST_PHONE_LOCAL)

      expect(result).toBeNull()
      expect(consoleErrSpy).not.toHaveBeenCalled()
    })
  })

  describe('redeemAdminRecoveryCode', () => {
    function recoverySession() {
      const form = new FormData()
      form.set('code', 'ABCD-EFGH-JKLM')
      const getUser = jest.fn().mockResolvedValue({ data: { user: { id: 'admin-1' } } })
      const single = jest.fn().mockResolvedValue({ data: { role: 'admin' } })
      const listFactors = jest.fn().mockResolvedValue({ data: { totp: [{ id: 'factor', status: 'verified' }] } })
      const rpc = jest.fn().mockResolvedValue({ data: true })
      const deleteFactor = jest.fn().mockResolvedValue({ error: null })
      ;(createClient as jest.Mock).mockResolvedValue({
        auth: { getUser, mfa: { listFactors } },
        from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
      })
      ;(createAdminClient as jest.Mock).mockResolvedValue({ rpc, auth: { admin: { mfa: { deleteFactor } } } })
      return { form, getUser, single, listFactors, rpc, deleteFactor }
    }

    it('reintenta el mismo canje si se pierde la respuesta de la base', async () => {
      const { form, rpc, deleteFactor } = recoverySession()
      rpc.mockRejectedValueOnce(new Error('respuesta perdida'))
      await redeemAdminRecoveryCode(null, form)
      expect(rpc).toHaveBeenCalledTimes(2)
      expect(rpc.mock.calls[0][1].p_attempt).toBeTruthy()
      expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0])
      expect(deleteFactor).toHaveBeenCalledTimes(1)
    })

    it('retira únicamente el factor de la identidad confirmada tras el canje', async () => {
      const { form, rpc, deleteFactor, listFactors } = recoverySession()
      await redeemAdminRecoveryCode(null, form)
      expect(rpc).toHaveBeenCalledWith('admin_consume_recovery_code', { p_admin: 'admin-1', p_hash: 'hash:ABCD-EFGH-JKLM', p_attempt: expect.any(String) })
      expect(deleteFactor).toHaveBeenCalledWith({ userId: 'admin-1', id: 'factor' })
      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa/setup?recovery=1')
      listFactors.mockResolvedValueOnce({ data: { totp: [] } })
      await redeemAdminRecoveryCode(null, form)
      expect(deleteFactor).toHaveBeenCalledTimes(1)
    })

    it('rechaza sesión, rol, consulta de factores y canje fallidos sin retirar el TOTP', async () => {
      const { form, getUser, single, listFactors, rpc, deleteFactor } = recoverySession()
      getUser.mockResolvedValueOnce({ data: { user: null } })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: expect.stringContaining('Sesión inválida') })
      single.mockResolvedValueOnce({ data: { role: 'player' } })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: 'Acceso denegado.' })
      listFactors.mockResolvedValueOnce({ error: new Error() })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: expect.stringContaining('segundo factor') })
      expect(rpc).not.toHaveBeenCalled()
      rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ error: new Error() }).mockResolvedValueOnce({ error: new Error() })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: expect.stringContaining('ya utilizado') })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: expect.stringContaining('consumir') })
      expect(deleteFactor).not.toHaveBeenCalled()
      deleteFactor.mockResolvedValueOnce({ error: new Error() })
      await expect(redeemAdminRecoveryCode(null, form)).resolves.toMatchObject({ error: expect.stringContaining('Código consumido') })
    })

    it('devuelve fieldErrors para un código de recuperación con formato inválido sin tocar Supabase', async () => {
      const formData = new FormData()
      formData.append('code', '12345') // muy corto y solo dígitos en zona prohibida

      const result = await redeemAdminRecoveryCode(null, formData)

      expect(result).toEqual({
        fieldErrors: { '': 'El código de recuperación debe tener formato XXXX-XXXX-XXXX' },
      })
      expect(createClient).not.toHaveBeenCalled()
    })

    it('bloquea antes de Supabase cuando el rate limit de códigos de recuperación está agotado', async () => {
      ;(enforceRateLimiting as jest.Mock).mockResolvedValueOnce({
        success: false,
        error: 'Demasiados intentos. Espera 5 minutos antes de volver a intentar.',
      })
      const formData = new FormData()
      formData.append('code', 'ABCD-EFGH-JKLM')

      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({
        error: 'Demasiados intentos. Espera 5 minutos antes de volver a intentar.',
      })
      expect(createClient).not.toHaveBeenCalled()
    })

  })

  describe('registerAdmin', () => {
    const previousInvite = process.env.ADMIN_INVITE_TOKEN

    afterEach(() => {
      process.env.ADMIN_INVITE_TOKEN = previousInvite
    })

    it('rechaza token de invitación inválido o no configurado', async () => {
      delete process.env.ADMIN_INVITE_TOKEN
      const formData = new FormData()
      formData.append('inviteToken', 'wrong')

      await expect(registerAdmin(null, formData)).resolves.toEqual({ error: 'Token de invitación inválido o no configurado.' })
      expect(createClient).not.toHaveBeenCalled()
    })

    it('registra admin con token válido, propaga errores y redirige al login', async () => {
      process.env.ADMIN_INVITE_TOKEN = 'secret-token'
      const signUp = jest.fn()
        .mockResolvedValueOnce({ error: { message: 'Email already registered' } })
        .mockResolvedValueOnce({ error: null })
      ;(createClient as any).mockResolvedValue({ auth: { signUp } })
      const formData = new FormData()
      formData.append('inviteToken', 'secret-token')
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')
      formData.append('fullName', 'Admin Mesa')

      await expect(registerAdmin(null, formData)).resolves.toEqual({ error: 'Email already registered' })
      await registerAdmin(null, formData)

      expect(signUp).toHaveBeenCalledWith(expect.objectContaining({
        email: 'admin@mesa.test',
        password: 'SecureP4ss!',
        options: { data: { full_name: 'Admin Mesa' } },
      }))
      expect(redirect).toHaveBeenCalledWith('/login/admin?alta=pendiente')
    })

    it('valida email, contraseña y nombre antes de crear admin', async () => {
      process.env.ADMIN_INVITE_TOKEN = 'secret-token'
      const signUp = jest.fn().mockResolvedValue({ error: null })
      ;(createClient as any).mockResolvedValue({ auth: { signUp } })
      const formData = new FormData()
      formData.append('inviteToken', 'secret-token')
      formData.append('email', 'no-es-email')
      formData.append('password', 'short')
      formData.append('fullName', '<script>alert(1)</script>')

      await expect(registerAdmin(null, formData)).resolves.toEqual({
        fieldErrors: expect.objectContaining({
          email: 'Correo electrónico inválido',
          password: 'La contraseña debe tener al menos 8 caracteres',
          fullName: 'Solo letras, espacios y guiones. Entre 2 y 80 caracteres',
        }),
      })

      expect(signUp).not.toHaveBeenCalled()
    })
  })

  describe('loginAdmin', () => {
    function buildAdminSupabase(overrides: Record<string, unknown> = {}) {
      return {
        auth: {
          signInWithPassword: jest.fn().mockResolvedValue({
            data: { user: { id: 'admin-123' } },
            error: null,
          }),
          getUser: jest.fn().mockResolvedValue({
            data: { user: { id: 'admin-123' } },
            error: null,
          }),
          mfa: {
            listFactors: jest.fn().mockResolvedValue({
              data: {
                totp: [{ id: 'totp-1', factor_type: 'totp', status: 'verified' }],
                phone: [],
              },
              error: null,
            }),
          },
          signOut: jest.fn().mockResolvedValue({ error: null }),
        },
        from: jest.fn((table: string) => {
          if (table === 'profiles') {
            return {
              select: jest.fn().mockReturnThis(),
              eq: jest.fn().mockReturnThis(),
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }
          }
          throw new Error(`Unexpected table ${table}`)
        }),
        ...overrides,
      }
    }

    it('redirects to /login/admin/mfa when admin has a verified TOTP factor', async () => {
      const supabase = buildAdminSupabase()
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await loginAdmin(null, formData)

      expect(supabase.auth.signInWithPassword).toHaveBeenCalled()
      // Must check role BEFORE redirecting to MFA
      expect(supabase.from).toHaveBeenCalledWith('profiles')
      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa')
    })

    it('redirects to MFA setup flow using first TOTP factor when none is verified', async () => {
      const supabase = buildAdminSupabase()
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: { totp: [{ id: 'totp-unverified', factor_type: 'totp', status: 'unverified' }], phone: [] },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await loginAdmin(null, formData)

      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa')
      expect(enforceSessionPolicy).not.toHaveBeenCalled()
    })

    it('does NOT call enforceSessionPolicy before MFA is completed (deferred to verifyAdminTotp)', async () => {
      const supabase = buildAdminSupabase()
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await loginAdmin(null, formData)

      expect(enforceSessionPolicy).not.toHaveBeenCalled()
    })

    it('redirects to /login/admin/mfa/setup when admin has no TOTP factor', async () => {
      const supabase = buildAdminSupabase()
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: { totp: [], phone: [] },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await loginAdmin(null, formData)

      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa/setup')
      // Should NOT enforceSessionPolicy before setup is complete
      expect(enforceSessionPolicy).not.toHaveBeenCalled()
    })

    it('rejects non-admin users even if they have a TOTP factor', async () => {
      const supabase = buildAdminSupabase()
      supabase.from = jest.fn((table: string) => {
        if (table === 'profiles') {
          return {
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({ data: { role: 'player' }, error: null }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'player@mesa.test')
      formData.append('password', 'SecureP4ss!')

      const result = await loginAdmin(null, formData)

      expect(result).toEqual({ error: 'Acceso denegado: Se requiere rol de administrador' })
      expect(supabase.auth.signOut).toHaveBeenCalled()
      expect(redirect).not.toHaveBeenCalled()
    })

    it('returns error on invalid credentials', async () => {
      const supabase = buildAdminSupabase()
      supabase.auth.signInWithPassword.mockResolvedValue({
        data: { user: null },
        error: { message: 'Invalid login credentials' },
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'WrongButLongEnough1')

      const result = await loginAdmin(null, formData)

      expect(result).toEqual({ error: 'Correo o contraseña incorrectos.' })
      expect(redirect).not.toHaveBeenCalled()
    })

    it('devuelve fieldErrors y mensaje seguro para login admin inválido o API key rota', async () => {
      const invalid = new FormData()
      invalid.append('email', 'bad')
      invalid.append('password', '')

      await expect(loginAdmin(null, invalid)).resolves.toHaveProperty('fieldErrors')

      const supabase = buildAdminSupabase()
      supabase.auth.signInWithPassword.mockResolvedValue({ data: { user: null }, error: { message: 'No API key found' } })
      ;(createClient as any).mockResolvedValue(supabase)
      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await expect(loginAdmin(null, formData)).resolves.toEqual({ error: expect.stringContaining('servidor de autenticación') })
    })

    it('bloquea login admin antes de Supabase cuando el rate limit está agotado', async () => {
      ;(enforceRateLimiting as jest.Mock).mockResolvedValueOnce({
        success: false,
        error: 'Demasiados intentos de admin.',
      })
      const formData = new FormData()
      formData.append('email', 'admin@mesa.test')
      formData.append('password', 'SecureP4ss!')

      await expect(loginAdmin(null, formData)).resolves.toEqual({ error: 'Demasiados intentos de admin.' })
      expect(createClient).not.toHaveBeenCalled()
    })
  })

  describe('verifyAdminTotp', () => {
    function buildMfaSupabase(overrides: Record<string, unknown> = {}) {
      return {
        auth: {
          getUser: jest.fn().mockResolvedValue({
            data: { user: { id: 'admin-123' } },
            error: null,
          }),
          mfa: {
            listFactors: jest.fn().mockResolvedValue({
              data: {
                totp: [{ id: 'totp-1', factor_type: 'totp', status: 'verified' }],
                phone: [],
              },
              error: null,
            }),
            challenge: jest.fn().mockResolvedValue({
              data: { id: 'challenge-1' },
              error: null,
            }),
            verify: jest.fn().mockResolvedValue({ error: null }),
          },
        },
        ...overrides,
      }
    }

    it('verifies TOTP code and redirects to /admin on success', async () => {
      const supabase = buildMfaSupabase()
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      await verifyAdminTotp(null, formData)

      expect(supabase.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'totp-1' })
      expect(supabase.auth.mfa.verify).toHaveBeenCalledWith({
        factorId: 'totp-1',
        challengeId: 'challenge-1',
        code: '123456',
      })
      expect(enforceSessionPolicy).toHaveBeenCalledWith('admin-123')
      expect(redirect).toHaveBeenCalledWith('/admin')
    })

    it('returns distinct error when session is invalid (no user)', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.getUser.mockResolvedValue({
        data: { user: null },
        error: { message: 'Auth session missing' },
      })
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: { totp: [], phone: [] },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      const result = await verifyAdminTotp(null, formData)

      // Should tell the user their session is invalid, not that TOTP is missing
      expect(result?.error).toBeDefined()
      expect(redirect).not.toHaveBeenCalled()
    })

    it('returns error when admin has no TOTP factor configured', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: { totp: [], phone: [] },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      const result = await verifyAdminTotp(null, formData)

      expect(result).toEqual({ error: 'No hay factor TOTP configurado' })
      expect(redirect).not.toHaveBeenCalled()
    })

    it('returns error on wrong TOTP code', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.mfa.verify.mockResolvedValue({
        error: { message: 'Invalid TOTP code' },
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '999999')

      const result = await verifyAdminTotp(null, formData)

      expect(result).toEqual({ error: 'Invalid TOTP code' })
      expect(redirect).not.toHaveBeenCalled()
    })

    it('returns challenge error before verifying TOTP', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.mfa.challenge.mockResolvedValue({ data: null, error: { message: 'challenge failed' } })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      await expect(verifyAdminTotp(null, formData)).resolves.toEqual({ error: 'challenge failed' })
      expect(supabase.auth.mfa.verify).not.toHaveBeenCalled()
    })

    it('prefers verified TOTP factor over unverified one', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: {
          totp: [
            { id: 'totp-unverified', factor_type: 'totp', status: 'unverified' },
            { id: 'totp-verified', factor_type: 'totp', status: 'verified' },
          ],
          phone: [],
        },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      await verifyAdminTotp(null, formData)

      expect(supabase.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'totp-verified' })
    })

    it('usa el primer factor TOTP cuando ninguno está verificado', async () => {
      const supabase = buildMfaSupabase()
      supabase.auth.mfa.listFactors.mockResolvedValue({
        data: {
          totp: [{ id: 'totp-unverified', factor_type: 'totp', status: 'unverified' }],
          phone: [],
        },
        error: null,
      })
      ;(createClient as any).mockResolvedValue(supabase)

      const formData = new FormData()
      formData.append('code', '123456')

      await verifyAdminTotp(null, formData)

      expect(supabase.auth.mfa.challenge).toHaveBeenCalledWith({ factorId: 'totp-unverified' })
    })
  })

  it.each([
    ['registro de jugador', registerPlayer],
    ['acceso con PIN', loginWithPin],
    ['acceso con SMS', loginWithPhone],
    ['acceso administrativo', loginAdmin],
    ['recuperación administrativa', redeemAdminRecoveryCode],
    ['configurar PIN', setPlayerPin],
    ['recuperar PIN', startPinRecovery],
  ] as const)('valida campos ausentes en %s antes de emitir una sesión', async (_, action) => {
    await expect(action(null, new FormData())).resolves.toHaveProperty('fieldErrors')
    expect(createClient).not.toHaveBeenCalled()
    expect(redirect).not.toHaveBeenCalled()
  })

  it('exige invitación y cierra la sesión local creada por un alta administrativa pendiente', async () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, ADMIN_INVITE_TOKEN: 'invitación-local' })
    try {
      const form = new FormData()
      await expect(registerAdmin(null, form)).resolves.toEqual({ error: 'Token de invitación inválido o no configurado.' })
      form.set('inviteToken', 'invitación-local')
      await expect(registerAdmin(null, form)).resolves.toHaveProperty('fieldErrors')
      expect(createClient).not.toHaveBeenCalled()

      const signUp = jest.fn().mockResolvedValue({ data: { session: { user: { id: 'pendiente' } } }, error: null })
      const signOut = jest.fn().mockResolvedValue({ error: null })
      ;(createClient as jest.Mock).mockResolvedValue({ auth: { signUp, signOut } })
      form.set('email', 'pendiente@example.test')
      form.set('password', 'ClaveDePrueba4!')
      form.set('fullName', 'Alta Pendiente')
      await registerAdmin(null, form)
      expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
      expect(redirect).toHaveBeenCalledWith('/login/admin?alta=pendiente')
      expect(signOut.mock.invocationCallOrder[0]).toBeLessThan((redirect as unknown as jest.Mock).mock.invocationCallOrder[0])
    } finally {
      env.restore()
    }
  })
})
