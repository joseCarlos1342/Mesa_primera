const cookieSet = jest.fn()
const cookieGet = jest.fn()
const cookieDelete = jest.fn()
const createClient = jest.fn()
const createAdminClient = jest.fn()
const enforceRateLimiting = jest.fn()
const enforceSessionPolicy = jest.fn()
const redisSetex = jest.fn()
const redisConsume = jest.fn()
let redisChallengePurpose: 'registration' | 'authentication' = 'authentication'
let lastChallengeKey: string | null = null
const generateRegistrationOptions = jest.fn()
const verifyRegistrationResponse = jest.fn()
const generateAuthenticationOptions = jest.fn()
const verifyAuthenticationResponse = jest.fn()

jest.mock('next/headers', () => ({
  cookies: jest.fn(async () => ({ set: cookieSet, get: cookieGet, delete: cookieDelete })),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: (...args: unknown[]) => createClient(...args),
  createAdminClient: (...args: unknown[]) => createAdminClient(...args),
}))

jest.mock('@/app/actions/anti-fraud', () => ({
  enforceRateLimiting: (...args: unknown[]) => enforceRateLimiting(...args),
}))

jest.mock('@/utils/redis', () => ({
  redis: {
    setex: (...args: unknown[]) => redisSetex(...args),
    consume: (...args: unknown[]) => redisConsume(...args),
  },
}))

jest.mock('../auth-actions-helpers', () => ({
  enforceSessionPolicy: (...args: unknown[]) => enforceSessionPolicy(...args),
}))

jest.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: (...args: unknown[]) => generateRegistrationOptions(...args),
  verifyRegistrationResponse: (...args: unknown[]) => verifyRegistrationResponse(...args),
  generateAuthenticationOptions: (...args: unknown[]) => generateAuthenticationOptions(...args),
  verifyAuthenticationResponse: (...args: unknown[]) => verifyAuthenticationResponse(...args),
}))

type QueryResult = { data?: unknown; error?: { message: string } | null }

function query(result: QueryResult, updateResult: QueryResult = result) {
  const chain: Record<string, unknown> = {
    select: jest.fn(() => chain),
    eq: jest.fn(() => chain),
    is: jest.fn(() => chain),
    not: jest.fn(() => chain),
    update: jest.fn(() => chain),
    upsert: jest.fn(() => Promise.resolve(result)),
    maybeSingle: jest.fn()
      .mockResolvedValueOnce(result)
      .mockResolvedValue(updateResult),
    then: (resolve: (value: QueryResult) => void) => Promise.resolve(updateResult).then(resolve),
  }
  return chain
}

function clientWithUser(user: unknown, verifyOtp = jest.fn(async () => ({ error: null }))) {
  const signOut = jest.fn(async () => ({ error: null }))
  return {
    auth: {
      getUser: jest.fn(async () => ({ data: { user } })),
      verifyOtp,
      signOut,
    },
  }
}

function adminClientWithFrom(from: jest.Mock) {
  return {
    from,
    auth: {
      admin: {
        updateUserById: jest.fn(async () => ({ data: { user: {} }, error: null })),
        generateLink: jest.fn(async () => ({ data: { properties: { hashed_token: 'hash-1' } }, error: null })),
      },
    },
  }
}

type AdminTestClient = ReturnType<typeof adminClientWithFrom>

describe('passkey-actions', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    cookieGet.mockReturnValue({ value: 'challenge-1' })
    redisSetex.mockResolvedValue('OK')
    redisSetex.mockImplementation(async (key: string) => {
      lastChallengeKey = key
      return 'OK'
    })
    redisChallengePurpose = 'authentication'
    redisConsume.mockImplementation(async () => JSON.stringify({
      purpose: redisChallengePurpose,
      challenge: redisChallengePurpose === 'authentication' ? 'challenge-1' : 'challenge-1',
    }))
    enforceRateLimiting.mockResolvedValue({ success: true })
    enforceSessionPolicy.mockResolvedValue(undefined)
    generateRegistrationOptions.mockResolvedValue({ challenge: 'challenge-1', rp: { name: 'Mesa Primera' } })
    generateAuthenticationOptions.mockResolvedValue({ challenge: 'login-challenge', allowCredentials: [] })
    verifyRegistrationResponse.mockResolvedValue({
      verified: true,
      registrationInfo: {
        credential: {
          id: 'credential-1',
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 7,
          transports: ['internal'],
        },
        credentialBackedUp: false,
      },
    })
    verifyAuthenticationResponse.mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 8 } })
  })

  it('rechaza registro de passkey sin usuario autenticado', async () => {
    createClient.mockResolvedValue(clientWithUser(null))
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await expect(getPasskeyRegistrationOptions()).resolves.toEqual({ error: 'No autenticado' })
    expect(generateRegistrationOptions).not.toHaveBeenCalled()
  })

  it('genera opciones de registro y guarda challenge httpOnly', async () => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: { username: 'ana' } }))
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await expect(getPasskeyRegistrationOptions()).resolves.toEqual({ options: { challenge: 'challenge-1', rp: { name: 'Mesa Primera' } } })
    expect(generateRegistrationOptions).toHaveBeenCalledWith(expect.objectContaining({
      rpName: 'Mesa Primera',
      rpID: 'localhost',
      userName: 'ana',
      authenticatorSelection: expect.objectContaining({ userVerification: 'required' }),
    }))
    expect(cookieSet).toHaveBeenCalledWith('webauthn_challenge', expect.not.stringMatching(/^challenge-1$/), expect.objectContaining({ httpOnly: true, maxAge: 120 }))
    expect(redisSetex).toHaveBeenCalledWith(expect.stringMatching(/^webauthn:challenge:/), 120, expect.stringContaining('registration'))
  })

  it('consume exactamente la referencia de challenge guardada en la cookie', async () => {
    redisChallengePurpose = 'registration'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(jest.fn(() => query({ error: null }))))
    const { getPasskeyRegistrationOptions, verifyPasskeyRegistration } = await import('../passkey-actions')

    await getPasskeyRegistrationOptions()
    const cookieReference = (cookieSet.mock.calls.at(-1)?.[1] as string)
    expect(lastChallengeKey).toBe(`webauthn:challenge:${cookieReference}`)

    cookieGet.mockReturnValue({ value: cookieReference })
    await verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')

    expect(redisConsume).toHaveBeenCalledWith(lastChallengeKey)
  })

  it('falla cerrado si Redis no puede almacenar el challenge de registro', async () => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    redisSetex.mockResolvedValueOnce(null)
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await expect(getPasskeyRegistrationOptions()).resolves.toEqual({
      error: 'No se pudo preparar la verificación biométrica.',
    })
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('falla cerrado si Redis rechaza el almacenamiento del challenge', async () => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    redisSetex.mockRejectedValueOnce(new Error('Redis unavailable'))
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await expect(getPasskeyRegistrationOptions()).resolves.toEqual({
      error: 'No se pudo preparar la verificación biométrica.',
    })
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('verifica registro, consume challenge y guarda credencial confiable', async () => {
    redisChallengePurpose = 'registration'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const from = jest.fn(() => query({ error: null }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ ok: true, credentialId: 'credential-1' })
    expect(cookieDelete).toHaveBeenCalledWith('webauthn_challenge')
    expect(redisConsume).toHaveBeenCalledWith(expect.stringMatching(/^webauthn:challenge:/))
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(expect.objectContaining({ expectedChallenge: 'challenge-1' }))
    expect(from).toHaveBeenCalledWith('user_devices')
  })

  it('rechaza registro si no hay challenge, falla la verificacion o no hay registrationInfo', async () => {
    redisChallengePurpose = 'registration'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    cookieGet.mockReturnValueOnce(null)
    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'Challenge expirado. Intenta de nuevo.' })

    cookieGet.mockReturnValueOnce({ value: 'challenge-1' })
    verifyRegistrationResponse.mockRejectedValueOnce(new Error('bad attestation'))
    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'La verificación biométrica falló.' })
    expect(consoleError).toHaveBeenCalledWith('[PASSKEY] Registration verification failed:', 'bad attestation')

    cookieGet.mockReturnValueOnce({ value: 'challenge-1' })
    verifyRegistrationResponse.mockResolvedValueOnce({ verified: false })
    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'La verificación biométrica falló.' })
  })

  it('rechaza un challenge de autenticación cuando se presenta en registro', async () => {
    redisChallengePurpose = 'authentication'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({
      error: 'Challenge expirado. Intenta de nuevo.',
    })
    expect(verifyRegistrationResponse).not.toHaveBeenCalled()
  })

  it('rechaza payload corrupto o sin propósito al consumir challenge', async () => {
    redisChallengePurpose = 'registration'
    redisConsume.mockResolvedValueOnce('{"challenge":123}')
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({
      error: 'Challenge expirado. Intenta de nuevo.',
    })
    expect(verifyRegistrationResponse).not.toHaveBeenCalled()
  })

  it('rechaza el segundo consumo del mismo challenge de registro', async () => {
    redisChallengePurpose = 'registration'
    redisConsume
      .mockResolvedValueOnce(JSON.stringify({ purpose: 'registration', challenge: 'challenge-1' }))
      .mockResolvedValueOnce(null)
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(jest.fn(() => query({ error: null }))))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ ok: true, credentialId: 'credential-1' })
    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'Challenge expirado. Intenta de nuevo.' })
    expect(verifyRegistrationResponse).toHaveBeenCalledTimes(1)
  })

  it('rechaza registro si falla el upsert de credencial', async () => {
    redisChallengePurpose = 'registration'
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(jest.fn(() => query({ error: { message: 'db down' } }))))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'No se pudo guardar la credencial.' })
    expect(consoleError).toHaveBeenCalledWith('[PASSKEY] DB upsert failed:', 'db down')
  })

  it('devuelve passkey no disponible si no hay perfil para el telefono', async () => {
    createAdminClient.mockResolvedValue(adminClientWithFrom(jest.fn(() => query({ data: null, error: null }))))
    const { getPasskeyLoginOptions } = await import('../passkey-actions')

    await expect(getPasskeyLoginOptions('3001234567')).resolves.toEqual({ available: false })
    expect(enforceRateLimiting).toHaveBeenCalledWith('passkey_login_options', 10, 60)
    expect(generateAuthenticationOptions).not.toHaveBeenCalled()
  })

  it('genera opciones de login con credenciales confiables', async () => {
    const from = jest.fn((table: string) => {
      if (table === 'profiles') return query({ data: { id: 'user-1' }, error: null })
      return query({ data: [{ credential_id: 'credential-1', transports: ['internal'] }], error: null })
    })
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { getPasskeyLoginOptions } = await import('../passkey-actions')

    await expect(getPasskeyLoginOptions('3001234567')).resolves.toEqual({ available: true, options: { challenge: 'login-challenge', allowCredentials: [] } })
    expect(generateAuthenticationOptions).toHaveBeenCalledWith(expect.objectContaining({
      rpID: 'localhost',
      allowCredentials: [{ id: 'credential-1', transports: ['internal'] }],
      userVerification: 'required',
    }))
    expect(cookieSet).toHaveBeenCalledWith('webauthn_challenge', expect.not.stringMatching(/^login-challenge$/), expect.any(Object))
    expect(redisSetex).toHaveBeenCalledWith(expect.stringMatching(/^webauthn:challenge:/), 120, expect.stringContaining('authentication'))
  })

  it('limita la verificación por el titular registrado del dispositivo antes de validar o abrir sesión', async () => {
    const admin = adminClientWithFrom(jest.fn((table: string) => query({
      data: table === 'user_devices'
        ? { user_id: 'user-1', credential_id: 'credential-1', public_key: 'prueba', sign_count: 7 }
        : { id: 'user-1', phone: '+573001234567' },
      error: null,
    })))
    createAdminClient.mockResolvedValue(admin)
    enforceRateLimiting.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ error: 'Espera' })
    const { verifyPasskeyLogin } = await import('../passkey-actions')
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Espera' })
    expect(enforceRateLimiting).toHaveBeenLastCalledWith('passkey_login_verify', 5, 300, 'user-1')
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled()
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled()
  })

  it('rechaza opciones de login por rate limit o sin dispositivos confiables', async () => {
    const { getPasskeyLoginOptions } = await import('../passkey-actions')

    enforceRateLimiting.mockResolvedValueOnce({ success: false, error: 'Demasiados intentos' })
    await expect(getPasskeyLoginOptions('3001234567')).resolves.toEqual({ error: 'Demasiados intentos' })

    enforceRateLimiting.mockResolvedValueOnce({ success: true })
    const from = jest.fn((table: string) => {
      if (table === 'profiles') return query({ data: { id: 'user-1' }, error: null })
      return query({ data: [], error: null })
    })
    createAdminClient.mockResolvedValueOnce(adminClientWithFrom(from))
    await expect(getPasskeyLoginOptions('3001234567')).resolves.toEqual({ available: false })
  })

  it('verifica login biometrico, crea sesion y aplica politica de sesion', async () => {
    const verifyOtp = jest.fn(async () => ({ error: null }))
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1' }, verifyOtp))
    let deviceQuery: Record<string, jest.Mock> | undefined
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        const chain = query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
        deviceQuery = chain as unknown as Record<string, jest.Mock>
        return chain
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    const admin = adminClientWithFrom(from)
    createAdminClient.mockResolvedValue(admin)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ ok: true })
    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(expect.objectContaining({ expectedChallenge: 'challenge-1' }))
    expect(admin.auth.admin.updateUserById).toHaveBeenCalledWith('user-1', expect.objectContaining({ email_confirm: true }))
    expect(deviceQuery?.update).toHaveBeenCalledWith(expect.objectContaining({ sign_count: 8, last_login_at: expect.any(String) }))
    expect(deviceQuery?.eq).toHaveBeenCalledWith('credential_id', 'credential-1')
    expect(deviceQuery?.eq).toHaveBeenCalledWith('sign_count', 7)
    expect(deviceQuery?.select).toHaveBeenCalledWith('credential_id')
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'hash-1', type: 'magiclink' })
    expect(enforceSessionPolicy).toHaveBeenCalledWith('user-1')
  })

  it('rechaza login por rate limit, dispositivo desconocido o telefono que no coincide', async () => {
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    enforceRateLimiting.mockResolvedValueOnce({ success: false, error: 'Demasiados intentos' })
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Demasiados intentos' })

    enforceRateLimiting.mockResolvedValueOnce({ success: true })
    createAdminClient.mockResolvedValueOnce(adminClientWithFrom(jest.fn(() => query({ data: null, error: null }))))
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Dispositivo no reconocido.' })

    enforceRateLimiting.mockResolvedValueOnce({ success: true })
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
      return query({ data: null, error: null })
    })
    createAdminClient.mockResolvedValueOnce(adminClientWithFrom(from))
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Dispositivo no coincide con el teléfono.' })
  })

  it('rechaza login si falla verificacion biometrica o devuelve unverified', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    verifyAuthenticationResponse.mockRejectedValueOnce(new Error('bad assertion'))
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'La verificación biométrica falló.' })
    expect(consoleError).toHaveBeenCalledWith('[PASSKEY] Authentication verification failed:', 'bad assertion')

    verifyAuthenticationResponse.mockResolvedValueOnce({ verified: false })
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'La verificación biométrica falló.' })
  })

  it('rechaza login si no puede crear o verificar la sesion magic link', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    const admin = adminClientWithFrom(from)
    admin.auth.admin.generateLink = jest.fn(async () => ({ data: null, error: { message: 'link failed' } })) as unknown as AdminTestClient['auth']['admin']['generateLink']
    createAdminClient.mockResolvedValueOnce(admin)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Error al crear sesión. Intenta con SMS.' })
    expect(consoleError).toHaveBeenCalledWith('[PASSKEY] generateLink failed:', 'link failed')

    const verifyOtp = jest.fn(async () => ({ error: { message: 'otp failed' } })) as unknown as ReturnType<typeof clientWithUser>['auth']['verifyOtp']
    createClient.mockResolvedValueOnce(clientWithUser({ id: 'user-1' }, verifyOtp))
    createAdminClient.mockResolvedValueOnce(adminClientWithFrom(from))
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Error al crear sesión. Intenta con SMS.' })
    expect(consoleError).toHaveBeenCalledWith('[PASSKEY] Token exchange failed:', 'otp failed')
  })

  it('falla cerrado si no puede persistir el nuevo sign_count', async () => {
    let userDeviceCalls = 0
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        userDeviceCalls += 1
        return userDeviceCalls === 1
          ? query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
          : query({ data: null, error: { message: 'database unavailable' } })
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    const admin = adminClientWithFrom(from)
    createAdminClient.mockResolvedValueOnce(admin)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({
      error: 'No se pudo actualizar la credencial. Intenta de nuevo.',
    })
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('falla cerrado si el compare-and-swap del sign_count no encuentra la versión esperada', async () => {
    let deviceQuery: Record<string, jest.Mock> | undefined
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        const isLookup = !deviceQuery
        let maybeSingleCalls = 0
        const chain: Record<string, jest.Mock> = {
          select: jest.fn(() => chain),
          eq: jest.fn(() => chain),
          update: jest.fn(() => chain),
          maybeSingle: jest.fn(async () => {
            maybeSingleCalls += 1
            return isLookup && maybeSingleCalls === 1
              ? { data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null }
              : { data: null, error: null }
          }),
        }
        deviceQuery = chain
        return chain
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    createAdminClient.mockResolvedValueOnce(adminClientWithFrom(from))
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({
      error: 'No se pudo actualizar la credencial. Intenta de nuevo.',
    })
    expect(deviceQuery?.eq).toHaveBeenCalledWith('sign_count', 7)
    expect(deviceQuery?.update).toHaveBeenCalledWith(expect.objectContaining({ sign_count: 8, last_login_at: expect.any(String) }))
    expect(deviceQuery?.eq).toHaveBeenCalledWith('credential_id', 'credential-1')
    expect(deviceQuery?.select).toHaveBeenCalledWith('credential_id')
  })

  it('falla cerrado si no puede preparar el usuario auth para la sesión', async () => {
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    const admin = adminClientWithFrom(from)
    admin.auth.admin.updateUserById = jest.fn(async () => ({ data: null, error: { message: 'auth unavailable' } })) as unknown as AdminTestClient['auth']['admin']['updateUserById']
    createAdminClient.mockResolvedValueOnce(admin)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({
      error: 'Error al preparar la sesión. Intenta de nuevo.',
    })
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled()
  })

  it('falla cerrado si la sesión emitida no pertenece al propietario de la credencial', async () => {
    const verifyOtp = jest.fn(async () => ({ error: null }))
    const sessionClient = clientWithUser({ id: 'other-user' }, verifyOtp)
    createClient.mockResolvedValue(sessionClient)
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: 7 }, error: null })
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    const admin = adminClientWithFrom(from)
    createAdminClient.mockResolvedValueOnce(admin)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({
      error: 'La sesión biométrica no coincide con la cuenta.',
    })
    expect(sessionClient.auth.signOut).toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('rechaza login biometrico sin challenge vigente', async () => {
    cookieGet.mockReturnValue(null)
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)).resolves.toEqual({ error: 'Challenge expirado. Intenta de nuevo.' })
  })

  it('usa WEBAUTHN_ORIGINS y WEBAUTHN_RP_ID cuando estan configurados', async () => {
    redisChallengePurpose = 'registration'
    process.env.WEBAUTHN_RP_ID = 'mesa.test'
    process.env.WEBAUTHN_ORIGINS = 'https://mesa.test,https://staging.mesa.test'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(jest.fn(() => query({ error: null }))))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')

    expect(verifyRegistrationResponse).toHaveBeenCalledWith(expect.objectContaining({
      expectedOrigin: ['https://mesa.test', 'https://staging.mesa.test'],
      expectedRPID: 'mesa.test',
    }))
    delete process.env.WEBAUTHN_RP_ID
    delete process.env.WEBAUTHN_ORIGINS
  })

  it('usa phone como userName cuando user_metadata no tiene username', async () => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await getPasskeyRegistrationOptions()

    expect(generateRegistrationOptions).toHaveBeenCalledWith(expect.objectContaining({
      userName: '3001234567',
    }))
  })

  it('usa user.id como userName cuando no hay username ni phone', async () => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', user_metadata: {} }))
    const { getPasskeyRegistrationOptions } = await import('../passkey-actions')

    await getPasskeyRegistrationOptions()

    expect(generateRegistrationOptions).toHaveBeenCalledWith(expect.objectContaining({
      userName: 'user-1',
    }))
  })

  it('rechaza verificacion de registro sin usuario autenticado', async () => {
    createClient.mockResolvedValue(clientWithUser(null))
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await expect(verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')).resolves.toEqual({ error: 'No autenticado' })
    expect(verifyRegistrationResponse).not.toHaveBeenCalled()
  })

  it('usa transports internos por defecto cuando credential no incluye transports', async () => {
    redisChallengePurpose = 'registration'
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1', phone: '3001234567', user_metadata: {} }))
    const testChain = query({ error: null })
    const from = jest.fn(() => testChain)
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    verifyRegistrationResponse.mockResolvedValueOnce({
      verified: true,
      registrationInfo: {
        credential: {
          id: 'credential-1',
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 7,
          transports: undefined,
        },
        credentialBackedUp: false,
      },
    })
    const { verifyPasskeyRegistration } = await import('../passkey-actions')

    await verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')

    expect((testChain.upsert as jest.Mock)).toHaveBeenCalledWith(
      expect.objectContaining({ transports: ['internal'] }),
      { onConflict: 'user_id,device_id' },
    )
  })

  it('usa transports internos por defecto cuando el dispositivo no incluye transports en opciones de login', async () => {
    const from = jest.fn((table: string) => {
      if (table === 'profiles') return query({ data: { id: 'user-1' }, error: null })
      return query({ data: [{ credential_id: 'credential-1', transports: null }], error: null })
    })
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { getPasskeyLoginOptions } = await import('../passkey-actions')

    await getPasskeyLoginOptions('3001234567')

    expect(generateAuthenticationOptions).toHaveBeenCalledWith(expect.objectContaining({
      allowCredentials: [{ id: 'credential-1', transports: ['internal'] }],
    }))
  })

  it.each([null, undefined])('usa sign_count cero cuando el dispositivo no tiene contador (%s)', async counter => {
    const verifyOtp = jest.fn(async () => ({ error: null }))
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1' }, verifyOtp))
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        return query({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: counter }, error: null })
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)

    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(expect.objectContaining({
      credential: expect.objectContaining({ counter: 0 }),
    }))
  })

  it('usa IS NULL para persistir el primer contador de un dispositivo legacy', async () => {
    const verifyOtp = jest.fn(async () => ({ error: null }))
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1' }, verifyOtp))
    let deviceQuery: Record<string, jest.Mock> | undefined
    const from = jest.fn((table: string) => {
      if (table === 'user_devices') {
        const chain: Record<string, jest.Mock> = {
          select: jest.fn(() => chain),
          eq: jest.fn(() => chain),
          is: jest.fn(() => chain),
          update: jest.fn(() => chain),
          maybeSingle: jest.fn().mockResolvedValue({ data: { user_id: 'user-1', credential_id: 'credential-1', public_key: Buffer.from([1, 2, 3]).toString('base64'), sign_count: null }, error: null }),
        }
        deviceQuery = chain
        return chain
      }
      return query({ data: { id: 'user-1', phone: '+573001234567' }, error: null })
    })
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    const { verifyPasskeyLogin } = await import('../passkey-actions')

    await verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)

    expect(deviceQuery?.is).toHaveBeenCalledWith('sign_count', null)
  })

  it.each(['registro', 'acceso'])('aborta el %s antes de verificar si falla el consumo del desafío', async operation => {
    createClient.mockResolvedValue(clientWithUser({ id: 'user-1' }))
    redisConsume.mockRejectedValueOnce(new Error('almacenamiento no disponible'))
    const { verifyPasskeyLogin, verifyPasskeyRegistration } = await import('../passkey-actions')
    const result = operation === 'registro'
      ? await verifyPasskeyRegistration({ id: 'credential-1' } as never, 'device-1')
      : await verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never)
    expect(result).toEqual({ error: 'No se pudo verificar el challenge biométrico.' })
    expect(cookieDelete).toHaveBeenCalledWith('webauthn_challenge')
    expect(verifyRegistrationResponse).not.toHaveBeenCalled()
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled()
    expect(enforceSessionPolicy).not.toHaveBeenCalled()
  })

  it('rechaza un desafío truncado y elimina su referencia', async () => {
    redisConsume.mockResolvedValueOnce('{"purpose":')
    const { verifyPasskeyLogin } = await import('../passkey-actions')
    await expect(verifyPasskeyLogin('3001234567', { id: 'credential-1' } as never))
      .resolves.toEqual({ error: 'Challenge expirado. Intenta de nuevo.' })
    expect(cookieDelete).toHaveBeenCalledWith('webauthn_challenge')
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled()
  })

  it('no entrega opciones de acceso si el desafío no pudo guardarse', async () => {
    const from = jest.fn((table: string) => table === 'profiles'
      ? query({ data: { id: 'user-1' }, error: null })
      : query({ data: [{ credential_id: 'credential-1' }], error: null }))
    createAdminClient.mockResolvedValue(adminClientWithFrom(from))
    redisSetex.mockRejectedValueOnce(new Error('fallo de persistencia'))
    const { getPasskeyLoginOptions } = await import('../passkey-actions')
    await expect(getPasskeyLoginOptions('3001234567')).resolves.toEqual({ error: 'No se pudo preparar el acceso biométrico.' })
    expect(cookieSet).not.toHaveBeenCalled()
  })
})
