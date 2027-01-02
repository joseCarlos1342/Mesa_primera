/**
 * @jest-environment node
 */
import { randomBytes } from 'node:crypto'
import { AccessToken, TrackSource } from 'livekit-server-sdk'
import { POST } from '../route'
import { createClient } from '@/utils/supabase/server'
import { checkDistributedRateLimit, getClientIp, redis } from '@/utils/redis'

const addGrant = jest.fn()
const toJwt = jest.fn(async () => 'livekit-jwt')

jest.mock('livekit-server-sdk', () => ({
  TrackSource: jest.requireActual<typeof import('livekit-server-sdk')>('livekit-server-sdk').TrackSource,
  AccessToken: jest.fn(() => ({ addGrant, toJwt })),
}))

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(),
}))

jest.mock('@/utils/redis', () => ({
  redis: { get: jest.fn().mockResolvedValue(null) },
  checkDistributedRateLimit: jest.fn().mockResolvedValue({ success: true, reset: 60 }),
  getClientIp: jest.fn().mockResolvedValue('127.0.0.1'),
}))

const mockCreateClient = createClient as jest.Mock
const mockRedisGet = redis.get as jest.Mock
const mockCheckDistributedRateLimit = checkDistributedRateLimit as jest.Mock
const mockGetClientIp = getClientIp as jest.Mock
const mockFetch = jest.fn()

describe('POST /api/livekit', () => {
  const originalEnv = process.env
  const originalFetch = global.fetch

  beforeEach(() => {
    jest.clearAllMocks()
    mockRedisGet.mockResolvedValue(null)
    mockCheckDistributedRateLimit.mockResolvedValue({ success: true, reset: 60 })
    mockGetClientIp.mockResolvedValue('127.0.0.1')
    global.fetch = mockFetch
    mockFetch.mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      authorized: true,
      role: 'player',
      identity: 'seat-12345678-1234-4234-8234-123456789abc',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    mockCreateClient.mockResolvedValue({
      auth: {
        getUser: jest.fn().mockResolvedValue({
          data: {
            user: {
              id: 'user-auth-1',
              user_metadata: { username: 'Ana Mesa', full_name: 'Ana Mesa' },
              email: 'ana@example.test',
            },
          },
          error: null,
        }),
      },
    })
    process.env = {
      ...originalEnv,
      MESA_BETA_TARGET: 'beta1-demo',
      MESA_BETA_LIVEKIT_URL: 'wss://voice.example.test',
      LIVEKIT_API_KEY: 'api-key',
      LIVEKIT_API_SECRET: 'api-secret',
      LIVEKIT_URL: 'wss://voice.example.test',
      APP_URL: 'https://primerariveradalos4ases.com',
      MESA_BETA_REDIS_ORIGIN: 'https://redis-beta1.primerariveradalos4ases.com',
      MESA_BETA_REDIS_KEY: 'a'.repeat(64),
      MESA_BETA_ACCESS_ID: 'prueba.access',
      MESA_BETA_ACCESS_SECRET: 'b'.repeat(32),
      GAME_SERVER_URL: 'https://game.example.test',
      MESA_BETA_GAME_ORIGIN: 'https://game.example.test',
      INTERNAL_API_SECRET: 'internal-secret',
    }
    delete process.env.REDIS_URL
    delete process.env.REDIS_PASSWORD
  })

  afterAll(() => {
    process.env = originalEnv
    global.fetch = originalFetch
  })

  it.each(['', 'wss://otra.example.test'])('sin el destino verificado no emite tokens ni contacta al motor %#', async expected => {
    process.env.MESA_BETA_LIVEKIT_URL = expected
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST', body: JSON.stringify({ room: 'mesa-1' }),
    }) as Parameters<typeof POST>[0])
    expect(response.status).toBe(503)
    expect(AccessToken).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  const requestVoice = (body = JSON.stringify({ room: 'mesa-1' })) =>
    POST(new Request('https://mesa.test/api/livekit', { method: 'POST', body }) as Parameters<typeof POST>[0])

  it('en el clon sin voz responde indisponible sin pedir acceso ni revelar la configuración', async () => {
    process.env.MESA_BETA_TARGET = 'local'
    delete process.env.LIVEKIT_URL
    delete process.env.LIVEKIT_API_KEY
    delete process.env.LIVEKIT_API_SECRET
    const response = await requestVoice()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'El servicio de voz no está disponible.' })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(AccessToken).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each(['{', 'null', '1', '[]'])('rechaza un cuerpo inválido antes de leer la sesión %#', async raw => {
    const response = await requestVoice(raw)
    expect(response.status).toBe(400)
    expect(mockCreateClient).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it.each([
    [{ full_name: '  Lu\u0000z\u007f  ' }, 'cuenta@example.test', 'Luz'],
    [{ username: '\t\n' }, 'cuenta@example.test', 'cuenta'],
    [{ username: 45 }, undefined, 'user-auth-1'],
    [{ username: 'A'.repeat(79) + '🙂x' }, undefined, 'A'.repeat(79) + '🙂'],
  ] as const)('normaliza nombres sin cortar caracteres ni aceptar el asiento del espectador %#', async (user_metadata, email, name) => {
    mockCreateClient.mockResolvedValueOnce({ auth: { getUser: async () => ({
      data: { user: { id: 'user-auth-1', user_metadata, email } }, error: null,
    }) } })
    mockFetch.mockResolvedValueOnce(Response.json({
      ok: true, authorized: true, role: 'admin_spectator', identity: 'asiento-ajeno',
    }))
    mockRedisGet.mockResolvedValueOnce('1')
    const response = await requestVoice()
    expect(response.status).toBe(200)
    expect(AccessToken).toHaveBeenCalledWith('api-key', 'api-secret', {
      identity: 'user-auth-1', name, ttl: '5m',
    })
    expect(addGrant).toHaveBeenCalledWith(expect.objectContaining({
      roomJoin: true, room: 'mesa-1', canPublish: false, canSubscribe: true,
      canPublishSources: [], canPublishData: false, canUpdateOwnMetadata: false,
    }))
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it.each(['GAME_SERVER_URL', 'INTERNAL_API_SECRET'])('no consulta al motor sin %s', async name => {
    process.env[name] = '  '
    expect((await requestVoice()).status).toBe(500)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('aplica el segundo límite aunque el usuario todavía tenga cupo', async () => {
    mockCheckDistributedRateLimit.mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, reset: 27 })
    const response = await requestVoice()
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('27')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mockCheckDistributedRateLimit).toHaveBeenLastCalledWith('rate_limit:livekit:ip:127.0.0.1', 30, 60)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it.each([
    ['sala ausente', 404, '{}', 403], ['motor sin conexión', 502, '{}', 503],
    ['JSON truncado', 200, '{', 503], ['JSON nulo', 200, 'null', 503],
  ] as const)('no firma ni lee moderación cuando llega %s', async (_, status, body, expected) => {
    mockFetch.mockResolvedValueOnce(new Response(body, { status }))
    const response = await requestVoice()
    expect(response.status).toBe(expected)
    expect(await response.json()).not.toHaveProperty('token')
    expect(mockRedisGet).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it.each([
    ['límite', mockGetClientIp], ['motor', mockFetch], ['moderación', mockRedisGet],
  ] as const)('descarta fallos sin tipo al verificar %s y no registra su contenido', async (_, fail) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      fail.mockRejectedValueOnce('detalle privado')
      const response = await requestVoice()
      expect(response.status).toBe(503)
      expect(JSON.stringify(await response.json())).not.toContain('detalle privado')
      expect(log).toHaveBeenCalledWith(expect.any(String), 'unknown')
      expect(AccessToken).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  it('no filtra errores de firma opacos ni errores de tiempo de espera del motor', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mockFetch.mockRejectedValueOnce(Object.assign(Error('detalle privado'), { name: 'TimeoutError' }))
      expect((await requestVoice()).status).toBe(503)
      expect(log).toHaveBeenCalledWith(expect.any(String), 'TimeoutError')
      expect(AccessToken).not.toHaveBeenCalled()
      toJwt.mockRejectedValueOnce('detalle privado')
      expect((await requestVoice()).status).toBe(500)
      expect(log).toHaveBeenLastCalledWith('Error generating LiveKit token:', 'unknown')
      expect(JSON.stringify(log.mock.calls)).not.toContain('detalle privado')
    } finally {
      log.mockRestore()
    }
  })

  it('descarta una firma demorada cuando ya caducó la autorización del asiento', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0)
    try {
      toJwt.mockImplementationOnce(async () => {
        clock.mockReturnValue(10_001)
        return 'livekit-jwt'
      })
      const response = await POST(new Request('https://mesa.test/api/livekit', {
        method: 'POST', body: JSON.stringify({ room: 'mesa-1' }),
      }) as Parameters<typeof POST>[0])
      expect(response.status).toBe(503)
      expect(await response.json()).not.toHaveProperty('token')
    } finally {
      clock.mockRestore()
    }
  })

  it('bloquea el envío del secreto interno si el motor cambió', async () => {
    process.env.GAME_SERVER_URL = 'https://otra.example.test'
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST', body: JSON.stringify({ room: 'mesa-1' }),
    }) as Parameters<typeof POST>[0])
    expect(response.status).toBe(503)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([false, true])('el SDK comprueba escucha, vigencia y permiso exclusivo de micrófono con silencio %s', async muted => {
    // Solo se sustituye el constructor en esta petición. La firma y la verificación son locales.
    const sdk = jest.requireActual<typeof import('livekit-server-sdk')>('livekit-server-sdk')
    const key = randomBytes(16).toString('hex')
    const secret = randomBytes(32).toString('hex')
    process.env.LIVEKIT_API_KEY = key
    process.env.LIVEKIT_API_SECRET = secret
    jest.mocked(AccessToken).mockImplementationOnce((...args) => new sdk.AccessToken(...args))
    mockRedisGet.mockResolvedValueOnce(muted ? '1' : null)

    const start = Math.floor(Date.now() / 1000)
    const response = await requestVoice()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const { token } = await response.json()
    const claims = await new sdk.TokenVerifier(key, secret).verify(token)
    expect(claims.sub).toBe('seat-12345678-1234-4234-8234-123456789abc')
    expect(claims.video).toEqual({
      room: 'mesa-1', roomJoin: true, canPublish: !muted, canSubscribe: true,
      canPublishSources: muted ? [] : ['microphone'], canPublishData: false, canUpdateOwnMetadata: false,
    })
    expect(claims.exp).toBeGreaterThanOrEqual(start + 300)
    expect(claims.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 300)
  })

  it('retorna token y url derivando identidad desde la sesión autenticada', async () => {
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1', username: 'Atacante', userId: 'otro-user' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({ token: 'livekit-jwt', url: 'wss://voice.example.test' })
    expect(AccessToken).toHaveBeenCalledWith('api-key', 'api-secret', {
      identity: 'seat-12345678-1234-4234-8234-123456789abc',
      name: 'Ana Mesa',
      ttl: '5m',
    })
    expect(addGrant).toHaveBeenCalledWith({
      roomJoin: true, room: 'mesa-1', canPublish: true, canSubscribe: true,
      canPublishSources: [TrackSource.MICROPHONE], canPublishData: false, canUpdateOwnMetadata: false,
    })
  })

  it('rechaza requests no autenticados antes de generar tokens', async () => {
    mockCreateClient.mockResolvedValueOnce({
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    })
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body).toEqual({ error: 'No autenticado' })
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('emite un token sin permiso de publicación para jugadores silenciados', async () => {
    mockRedisGet.mockResolvedValueOnce('1')
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    await POST(request as any)

    expect(addGrant).toHaveBeenCalledWith({
      roomJoin: true, room: 'mesa-1', canPublish: false, canSubscribe: true,
      canPublishSources: [], canPublishData: false, canUpdateOwnMetadata: false,
    })
  })

  it('rechaza a un usuario autenticado que no pertenece a la sala', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: false,
      authorized: false,
    }), { status: 403, headers: { 'Content-Type': 'application/json' } }))
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-ajena', userId: 'attacker' }),
    })

    const response = await POST(request as any)

    expect(response.status).toBe(403)
    expect(AccessToken).not.toHaveBeenCalled()
    expect(mockRedisGet).not.toHaveBeenCalled()
    expect(mockFetch).toHaveBeenCalledWith('https://game.example.test/api/internal/livekit/authorize', expect.objectContaining({
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-secret': 'internal-secret',
      },
      body: JSON.stringify({ roomId: 'mesa-ajena', userId: 'user-auth-1' }),
    }))
  })

  it('falla cerrado ante una respuesta interna malformada', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    }) as any)

    expect(response.status).toBe(503)
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('rechaza la voz de un jugador sin identidad de asiento', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: true, authorized: true, role: 'player',
    }), { status: 200 }))
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST', body: JSON.stringify({ room: 'mesa-1' }),
    }) as any)
    expect(response.status).toBe(503)
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('falla cerrado ante un rol interno desconocido', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: true,
      authorized: true,
      role: 'admin',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    }) as any)

    expect(response.status).toBe(503)
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('devuelve 429 y no consulta la room cuando se agota el rate limit', async () => {
    mockCheckDistributedRateLimit.mockResolvedValueOnce({ success: false, reset: 42 })
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    }) as any)

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('42')
    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockRedisGet).not.toHaveBeenCalled()
  })

  it('devuelve 503 si el rate limiter distribuido no está disponible', async () => {
    mockCheckDistributedRateLimit.mockRejectedValueOnce(new Error('Redis unavailable'))
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    }) as any)

    expect(response.status).toBe(503)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('rechaza un body sin sala en lugar de usar una sala fallback', async () => {
    const response = await POST(new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({}),
    }) as any)

    expect(response.status).toBe(400)
    expect(mockCheckDistributedRateLimit).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it.each([
    { MESA_BETA_ACCESS_SECRET: '' },
    { MESA_BETA_REDIS_ORIGIN: '' },
    { REDIS_URL: 'redis://voice.example.test' },
  ])('rechaza la voz antes de contactar al motor si el puente es incompatible %#', async config => {
    Object.assign(process.env, config)
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toEqual({ error: 'No se pudo verificar el estado de moderación.' })
    expect(mockCheckDistributedRateLimit).not.toHaveBeenCalled()
    expect(mockFetch).not.toHaveBeenCalled()
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('falla cerrado si Redis rechaza la consulta de moderación', async () => {
    mockRedisGet.mockRejectedValueOnce(new Error('Redis unavailable'))
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toEqual({ error: 'No se pudo verificar el estado de moderación.' })
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('rechaza nombres de sala invalidos sin usar fallback permisivo', async () => {
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'https://evil.test/room' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body).toEqual({ error: 'Sala inválida' })
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('no emite secretos cuando faltan credenciales de LiveKit', async () => {
    delete process.env.LIVEKIT_API_SECRET
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body).toEqual({ error: 'Server misconfigured. LiveKit credentials are required.' })
    expect(AccessToken).not.toHaveBeenCalled()
  })

  it('traduce errores del proveedor a un mensaje seguro', async () => {
    toJwt.mockRejectedValueOnce(new Error('private signing failure'))
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const request = new Request('https://mesa.test/api/livekit', {
      method: 'POST',
      body: JSON.stringify({ room: 'mesa-1' }),
    })

    const response = await POST(request as any)
    const body = await response.json()

    expect(response.status).toBe(500)
    expect(body).toEqual({ error: 'Failed to generate token' })
    expect(consoleSpy).toHaveBeenCalledWith('Error generating LiveKit token:', 'Error')
    expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain('private signing failure')
    consoleSpy.mockRestore()
  })
})
