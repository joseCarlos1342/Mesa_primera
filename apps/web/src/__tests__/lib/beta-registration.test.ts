import { checkBetaRegistrationAccess, getBetaRegistrationMode } from '@/lib/security/beta-registration'

describe('beta-registration (AUTH-01)', () => {
  const originalMode = process.env.BETA_REGISTRATION_MODE
  const originalCodes = process.env.BETA_INVITE_CODES

  afterEach(() => {
    if (originalMode === undefined) delete process.env.BETA_REGISTRATION_MODE
    else process.env.BETA_REGISTRATION_MODE = originalMode
    if (originalCodes === undefined) delete process.env.BETA_INVITE_CODES
    else process.env.BETA_INVITE_CODES = originalCodes
  })

  it('no admite la ausencia de código en el registro por invitación', () => {
    process.env.BETA_REGISTRATION_MODE = 'invite_only'
    process.env.BETA_INVITE_CODES = 'ejemplo'
    expect(checkBetaRegistrationAccess()).toEqual({ allowed: false, error: expect.stringContaining('requiere') })
  })

  it('exige apertura explícita en producción', () => {
    const env = process.env as Record<string, string | undefined>
    const previous = env.NODE_ENV
    try {
      env.NODE_ENV = 'production'
      delete process.env.BETA_REGISTRATION_MODE
      expect(getBetaRegistrationMode()).toBe('closed')
      process.env.BETA_REGISTRATION_MODE = '  '
      expect(checkBetaRegistrationAccess()).toMatchObject({ allowed: false })
      process.env.BETA_REGISTRATION_MODE = 'open'
      expect(checkBetaRegistrationAccess()).toEqual({ allowed: true })
    } finally {
      env.NODE_ENV = previous
    }
  })

  it('permite registro local cuando BETA_REGISTRATION_MODE está vacío o en open', () => {
    delete process.env.BETA_REGISTRATION_MODE
    expect(getBetaRegistrationMode()).toBe('open')
    expect(checkBetaRegistrationAccess()).toEqual({ allowed: true })

    process.env.BETA_REGISTRATION_MODE = ' OPEN '
    expect(getBetaRegistrationMode()).toBe('open')
    expect(checkBetaRegistrationAccess()).toEqual({ allowed: true })
  })

  it('bloquea registro cuando está en closed o con un valor no reconocido (fail-closed)', () => {
    process.env.BETA_REGISTRATION_MODE = 'closed'
    expect(getBetaRegistrationMode()).toBe('closed')
    expect(checkBetaRegistrationAccess()).toEqual({
      allowed: false,
      error: 'El registro de la Beta 1 está cerrado temporalmente. Inténtalo más tarde.',
    })

    process.env.BETA_REGISTRATION_MODE = 'clsoed'
    expect(getBetaRegistrationMode()).toBe('closed')
    expect(checkBetaRegistrationAccess()).toMatchObject({ allowed: false })
  })

  it('exige código de invitación válido en modo invite_only', () => {
    process.env.BETA_REGISTRATION_MODE = 'invite_only'
    delete process.env.BETA_INVITE_CODES
    expect(checkBetaRegistrationAccess('BETA-2026')).toEqual({
      allowed: false,
      error: 'El registro requiere un código de invitación válido para la Beta 1.',
    })

    process.env.BETA_INVITE_CODES = 'BETA-01, BETA-02 '
    expect(checkBetaRegistrationAccess('')).toEqual({
      allowed: false,
      error: 'El registro requiere un código de invitación válido para la Beta 1.',
    })
    expect(checkBetaRegistrationAccess('SHORT')).toEqual({
      allowed: false,
      error: 'El código de invitación no es válido para la Beta 1.',
    })
    expect(checkBetaRegistrationAccess('BETA-0')).toEqual({
      allowed: false,
      error: 'El código de invitación no es válido para la Beta 1.',
    })
    expect(checkBetaRegistrationAccess('BETA-02X')).toEqual({
      allowed: false,
      error: 'El código de invitación no es válido para la Beta 1.',
    })
    expect(checkBetaRegistrationAccess('BETA-99')).toEqual({
      allowed: false,
      error: 'El código de invitación no es válido para la Beta 1.',
    })
    expect(checkBetaRegistrationAccess(' BETA-02 ')).toEqual({ allowed: true })
  })
})
