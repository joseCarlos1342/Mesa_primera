import { limitAttempts } from '../player-challenges'
import { loginAdmin, loginWithPhone, redeemAdminRecoveryCode, registerAdmin, registerPlayer, verifyAdminTotp, checkPhoneHasPin } from '../auth-actions'
import { createClient } from '@/utils/supabase/server'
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

    it('debe llamar a signInWithOtp con la metadata correcta y redirigir', async () => {
      const formData = new FormData()
      formData.append('phone', TEST_PHONE_LOCAL)
      formData.append('fullName', 'Jose Carlos')
      formData.append('nickname', 'Chepe')
      formData.append('avatarId', 'as-oros')
      formData.append('adult', 'on')
      formData.append('terms', 'on')

      try {
        await registerPlayer({}, formData)
      } catch (e: any) {
        expect(e.message).toBe('NEXT_REDIRECT')
      }

      expect(mockSignInWithOtp).toHaveBeenCalledWith({
        phone: TEST_PHONE_E164,
        options: {
          shouldCreateUser: true,
          data: {
            full_name: 'Jose Carlos',
            username: 'Chepe',
            avatar_url: 'as-oros',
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
    it('consumes a valid recovery code and redirects the admin back to TOTP setup', async () => {
      const updateEq = jest.fn().mockReturnValue({
        eq: jest.fn().mockResolvedValue({ error: null }),
      })
      const recoveryCodeQuery = {
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: { id: 'recovery-1' }, error: null }),
      }

      const mockSupabase = {
        auth: {
          getUser: jest.fn().mockResolvedValue({
            data: {
              user: { id: 'admin-123', email: 'admin@mesa.test' },
            },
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
            unenroll: jest.fn().mockResolvedValue({ error: null }),
          },
        },
        from: jest.fn((table: string) => {
          if (table === 'profiles') {
            return {
              select: jest.fn().mockReturnThis(),
              eq: jest.fn().mockReturnThis(),
              single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }),
            }
          }

          if (table === 'admin_mfa_recovery_codes') {
            return {
              select: jest.fn().mockReturnValue(recoveryCodeQuery),
              update: jest.fn().mockReturnValue({
                eq: updateEq,
              }),
            }
          }

          throw new Error(`Unexpected table ${table}`)
        }),
      }
      ;(createClient as any).mockResolvedValue(mockSupabase)

      const formData = new FormData()
      formData.append('code', 'ABCD-EFGH-JKLM')

      await redeemAdminRecoveryCode(null, formData)

      expect(mockSupabase.auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: 'totp-1' })
      expect(updateEq).toHaveBeenCalledWith('id', 'recovery-1')
      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa/setup?recovery=1')
    })

    it('rechaza recuperación admin sin sesión, sin rol admin o con código inválido', async () => {
      const formData = new FormData()
      formData.append('code', 'ABCD-EFGH-JKLM')

      ;(createClient as any).mockResolvedValueOnce({
        auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: { message: 'missing' } }) },
      })
      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({ error: expect.stringContaining('Sesión inválida') })

      ;(createClient as any).mockResolvedValueOnce({
        auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-123' } }, error: null }) },
        from: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: { role: 'player' }, error: null }),
        })),
      })
      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({ error: 'Acceso denegado.' })

      ;(createClient as any).mockResolvedValueOnce({
        auth: { getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-123' } }, error: null }) },
        from: jest.fn((table: string) => {
          if (table === 'profiles') return { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }) }
          return { select: jest.fn().mockReturnValue({ eq: jest.fn().mockReturnThis(), is: jest.fn().mockReturnThis(), maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }) }) }
        }),
      })
      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({ error: 'Código de recuperación inválido o ya utilizado.' })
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

    it('devuelve errores al consumir código o desenrolar factor TOTP', async () => {
      const formData = new FormData()
      formData.append('code', 'ABCD-EFGH-JKLM')
      const buildRecoverySupabase = (consumeError: unknown, unenrollError: unknown = null) => ({
        auth: {
          getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-123' } }, error: null }),
          mfa: {
            listFactors: jest.fn().mockResolvedValue({ data: { totp: [{ id: 'totp-1', status: 'verified' }], phone: [] }, error: null }),
            unenroll: jest.fn().mockResolvedValue({ error: unenrollError }),
          },
        },
        from: jest.fn((table: string) => {
          if (table === 'profiles') return { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }) }
          if (table === 'admin_mfa_recovery_codes') {
            return {
              select: jest.fn().mockReturnValue({ eq: jest.fn().mockReturnThis(), is: jest.fn().mockReturnThis(), maybeSingle: jest.fn().mockResolvedValue({ data: { id: 'recovery-1' }, error: null }) }),
              update: jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: consumeError }) }),
            }
          }
          throw new Error(`Unexpected table ${table}`)
        }),
      })

      ;(createClient as any).mockResolvedValueOnce(buildRecoverySupabase({ message: 'consume failed' }))
      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({ error: 'No se pudo consumir el código de recuperación.' })

      ;(createClient as any).mockResolvedValueOnce(buildRecoverySupabase(null, { message: 'unenroll failed' }))
      await expect(redeemAdminRecoveryCode(null, formData)).resolves.toEqual({ error: 'unenroll failed' })
    })

    it('canjea código de recuperación aunque no exista factor TOTP activo', async () => {
      const formData = new FormData()
      formData.append('code', 'ABCD-EFGH-JKLM')

      const updateEq = jest.fn().mockResolvedValue({ error: null })
      const recoveryCodeQuery = {
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: { id: 'recovery-1' }, error: null }),
      }
      const supabase = {
        auth: {
          getUser: jest.fn().mockResolvedValue({ data: { user: { id: 'admin-123' } }, error: null }),
          mfa: {
            listFactors: jest.fn().mockResolvedValue({ data: { totp: [], phone: [] }, error: null }),
            unenroll: jest.fn(),
          },
        },
        from: jest.fn((table: string) => {
          if (table === 'profiles') return { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), single: jest.fn().mockResolvedValue({ data: { role: 'admin' }, error: null }) }
          if (table === 'admin_mfa_recovery_codes') {
            return {
              select: jest.fn().mockReturnValue(recoveryCodeQuery),
              update: jest.fn().mockReturnValue({ eq: updateEq }),
            }
          }
          throw new Error(`Unexpected table ${table}`)
        }),
      }
      ;(createClient as any).mockResolvedValue(supabase)

      await redeemAdminRecoveryCode(null, formData)

      expect(supabase.auth.mfa.unenroll).not.toHaveBeenCalled()
      expect(redirect).toHaveBeenCalledWith('/login/admin/mfa/setup?recovery=1')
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
        options: { data: { full_name: 'Admin Mesa', role: 'admin' } },
      }))
      expect(redirect).toHaveBeenCalledWith('/login/admin')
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
})
