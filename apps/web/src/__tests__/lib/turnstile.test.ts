describe('verifyTurnstile', () => {
  const originalSecret = process.env.TURNSTILE_SECRET_KEY

  afterEach(() => {
    process.env.TURNSTILE_SECRET_KEY = originalSecret
    jest.restoreAllMocks()
    Reflect.deleteProperty(globalThis, 'fetch')
    jest.resetModules()
  })

  it('deniega la verificación de producción sin secreto ni petición saliente', async () => {
    const env = process.env
    try {
      process.env = { ...env, NODE_ENV: 'production' }
      delete process.env.TURNSTILE_SECRET_KEY
      jest.spyOn(console, 'error').mockImplementation(() => {})
      globalThis.fetch = jest.fn()
      const { verifyTurnstile } = await import('@/lib/security/turnstile')
      await expect(verifyTurnstile(new FormData())).resolves.toEqual({
        success: false,
        error: 'Verificación de seguridad no disponible temporalmente. Inténtalo más tarde.',
      })
      expect(globalThis.fetch).not.toHaveBeenCalled()
    } finally {
      process.env = env
    }
  })

  it('rejects whitespace-only token when secret key is configured', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key'

    const fetchSpy = jest.fn()
    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch
    const { verifyTurnstile } = await import('@/lib/security/turnstile')

    const formData = new FormData()
    formData.append('cf-turnstile-response', '   ')

    const result = await verifyTurnstile(formData)

    expect(result).toEqual({
      success: false,
      error: 'Verificación de seguridad requerida. Recarga la página e intenta de nuevo.',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects non-string token values as missing verification', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key'

    const fetchSpy = jest.fn()
    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch
    const { verifyTurnstile } = await import('@/lib/security/turnstile')

    const formData = new FormData()
    formData.append('cf-turnstile-response', new File(['token'], 'token.txt'))

    await expect(verifyTurnstile(formData)).resolves.toEqual({
      success: false,
      error: 'Verificación de seguridad requerida. Recarga la página e intenta de nuevo.',
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('skips verification when secret key is not configured', async () => {
    process.env.TURNSTILE_SECRET_KEY = '   '

    const fetchSpy = jest.fn()
    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = fetchSpy as unknown as typeof fetch
    const { verifyTurnstile } = await import('@/lib/security/turnstile')

    const formData = new FormData()
    formData.append('cf-turnstile-response', 'valid-token')

    await expect(verifyTurnstile(formData)).resolves.toEqual({ success: true })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('trims secret key before calling siteverify', async () => {
    process.env.TURNSTILE_SECRET_KEY = ' secret-with-space\n'

    const fetchMock = jest.fn().mockResolvedValue({
        json: async () => ({ success: true }),
      } as Response)
    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch

    const { verifyTurnstile } = await import('@/lib/security/turnstile')

    const formData = new FormData()
    formData.append('cf-turnstile-response', 'valid-token')

    const result = await verifyTurnstile(formData)

    expect(result).toEqual({ success: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [, requestInit] = fetchMock.mock.calls[0]
    const body = requestInit?.body as URLSearchParams

    expect(body.get('secret')).toBe('secret-with-space')
  })

  it('returns a safe error when Cloudflare rejects the token', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key'
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
    } as Response)
    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch
    const { verifyTurnstile } = await import('@/lib/security/turnstile')

    const formData = new FormData()
    formData.append('cf-turnstile-response', 'invalid-token')

    await expect(verifyTurnstile(formData)).resolves.toEqual({
      success: false,
      error: 'Verificación de seguridad fallida. Recarga la página e intenta de nuevo.',
    })
    expect(warnSpy).toHaveBeenCalledWith('[TURNSTILE] Verification failed:', ['invalid-input-response'])
  })

  it('fails closed in production when TURNSTILE_SECRET_KEY is missing (AUTH-04)', async () => {
    const prevNodeEnv = process.env.NODE_ENV
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    Object.defineProperty(process.env, 'NODE_ENV', { value: 'production', configurable: true })
    process.env.TURNSTILE_SECRET_KEY = ''
    try {
      const { verifyTurnstile } = await import('@/lib/security/turnstile')
      const formData = new FormData()
      formData.append('cf-turnstile-response', 'any-token')

      await expect(verifyTurnstile(formData)).resolves.toEqual({
        success: false,
        error: 'Verificación de seguridad no disponible temporalmente. Inténtalo más tarde.',
      })
      expect(errorSpy).toHaveBeenCalledWith('[TURNSTILE] Missing TURNSTILE_SECRET_KEY in production')
    } finally {
      Object.defineProperty(process.env, 'NODE_ENV', { value: prevNodeEnv, configurable: true })
    }
  })

  it('fails closed when siteverify returns HTTP error or network failure', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret-key'
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    jest.spyOn(console, 'error').mockImplementation(() => undefined)

    const { verifyTurnstile } = await import('@/lib/security/turnstile')
    const formData = new FormData()
    formData.append('cf-turnstile-response', 'valid-token')

    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({}),
    } as Response) as unknown as typeof fetch
    await expect(verifyTurnstile(formData)).resolves.toEqual({
      success: false,
      error: 'No se pudo completar la verificación de seguridad. Intenta de nuevo.',
    })

    ;(globalThis as typeof globalThis & { fetch: typeof fetch }).fetch = jest.fn().mockRejectedValue(
      new Error('network timeout')
    ) as unknown as typeof fetch
    await expect(verifyTurnstile(formData)).resolves.toEqual({
      success: false,
      error: 'No se pudo completar la verificación de seguridad. Intenta de nuevo.',
    })
  })
})
