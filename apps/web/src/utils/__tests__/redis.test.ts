const redisInstances: MockRedis[] = []
let mockHeadersImpl: () => Promise<{ get: (name: string) => string | null }>

class MockRedis {
  status = 'ready'
  disconnect = jest.fn(() => { this.status = 'end' })
  connect = jest.fn<Promise<void>, []>()
  static publish = jest.fn()
  static setex = jest.fn()
  static get = jest.fn()
  static eval = jest.fn()
  static call = jest.fn()

  public on = jest.fn((event: string, handler: (error: Error) => void) => {
    if (event === 'error') this.errorHandler = handler
    return this
  })

  private errorHandler?: (error: Error) => void

  constructor(public url: string, public options: Record<string, unknown>) {
    redisInstances.push(this)
  }

  publish(channel: string, message: string) {
    return MockRedis.publish(channel, message)
  }

  setex(key: string, seconds: number, value: string) {
    return MockRedis.setex(key, seconds, value)
  }

  get(key: string) {
    return MockRedis.get(key)
  }

  eval(script: string, keyCount: number, key: string, windowSecs: number) {
    return MockRedis.eval(script, keyCount, key, windowSecs)
  }

  call(command: string, ...args: string[]) {
    return MockRedis.call(command, ...args)
  }

  triggerError(message: string) {
    this.errorHandler?.(new Error(message))
  }
}

jest.mock('ioredis', () => MockRedis)
jest.mock('next/headers', () => ({
  headers: () => mockHeadersImpl(),
}))

async function loadRedisModule(redisUrl?: string) {
  jest.resetModules()
  jest.clearAllMocks()
  redisInstances.length = 0
  delete (global as { redis?: unknown }).redis
  if (redisUrl) {
    process.env.REDIS_URL = redisUrl
  } else {
    delete process.env.REDIS_URL
  }
  mockHeadersImpl = async () => ({ get: () => null })
  return import('../redis')
}

describe('redis utils', () => {
  const originalNodeEnv = process.env.NODE_ENV

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    ;(process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv
    delete process.env.REDIS_URL
    delete (global as { redis?: unknown }).redis
  })

  it.each([null, false, true, 0, -1, 0.5, 'inválido', Number.MAX_SAFE_INTEGER + 1])(
    'rechaza el contador distribuido inválido %j sin conceder intentos',
    async counter => {
      MockRedis.eval.mockResolvedValueOnce(counter)
      const { checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')
      await expect(checkDistributedRateLimit('voz:acceso', 2, 60)).rejects.toThrow('Distributed rate limiter unavailable')
      expect(MockRedis.eval).toHaveBeenCalledTimes(1)
    },
  )

  it('sin servidor no devuelve valores de sesión previos', async () => {
    const { redis } = await loadRedisModule()
    await expect(redis.get('voz:sesion')).resolves.toBeNull()
    expect(MockRedis.get).not.toHaveBeenCalled()
  })

  it('usa fallback en memoria cuando Redis no esta configurado', async () => {
    const { checkRateLimit, redis } = await loadRedisModule()

    await expect(redis.publish('canal', 'mensaje')).resolves.toBe(0)
    await expect(redis.setex('clave', 60, 'valor')).resolves.toBeNull()
    await expect(checkRateLimit('ip:1', 2, 60)).resolves.toEqual({ success: true, limit: 2, remaining: 1, reset: 60 })
    await expect(checkRateLimit('ip:1', 2, 60)).resolves.toEqual({ success: true, limit: 2, remaining: 0, reset: 60 })
    await expect(checkRateLimit('ip:1', 2, 60)).resolves.toEqual({ success: false, limit: 2, remaining: 0, reset: 60 })
  })

  it('libera intentos en el instante de vencimiento, sin ampliar la ventana con cada solicitud', async () => {
    const { checkRateLimit } = await loadRedisModule()
    expect((await checkRateLimit('cuenta', 1, 2)).success).toBe(true)
    jest.mocked(Date.now).mockReturnValue(2999)
    expect((await checkRateLimit('cuenta', 1, 2)).success).toBe(false)
    jest.mocked(Date.now).mockReturnValue(3000)
    expect((await checkRateLimit('cuenta', 1, 2)).success).toBe(true)
  })

  it('acota la memoria sin expulsar contadores vigentes y reutiliza los que caducan', async () => {
    const { checkRateLimit } = await loadRedisModule()
    for (let n = 0; n < 10_000; n++) await checkRateLimit('cuenta:' + n, 1, n === 0 ? 300 : 60)
    expect((await checkRateLimit('nueva', 2, 60)).success).toBe(false)
    expect((await checkRateLimit('cuenta:0', 1, 300)).success).toBe(false)
    jest.mocked(Date.now).mockReturnValue(61_000)
    expect((await checkRateLimit('nueva', 2, 60)).success).toBe(true)
    expect((await checkRateLimit('cuenta:0', 1, 300)).success).toBe(false)
  })

  it('publica, setea expiracion y limita usando Redis configurado', async () => {
    MockRedis.publish.mockResolvedValue(1)
    MockRedis.setex.mockResolvedValue('OK')
    MockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(3)

    const { checkRateLimit, redis } = await loadRedisModule('redis://localhost:6380')

    expect(redisInstances[0]).toMatchObject({
      url: 'redis://localhost:6380',
      options: {
        lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1,
        commandTimeout: 3000, autoResendUnfulfilledCommands: false,
      },
    })
    await expect(redis.publish('support', 'hola')).resolves.toBe(1)
    await expect(redis.setex('session', 30, '1')).resolves.toBe('OK')
    MockRedis.get.mockResolvedValue('1')
    await expect(redis.get('session')).resolves.toBe('1')
    await expect(checkRateLimit('ip:2', 2, 60)).resolves.toEqual({ success: true, limit: 2, remaining: 1, reset: 60 })
    expect(MockRedis.eval).toHaveBeenCalledWith(expect.stringMatching(/INCR[\s\S]*TTL[\s\S]*EXPIRE/), 1, 'ip:2', 60)
    await expect(checkRateLimit('ip:2', 2, 60)).resolves.toEqual({ success: false, limit: 2, remaining: 0, reset: 60 })
  })

  it('cae a memoria si Redis falla durante rate limit', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    MockRedis.eval.mockRejectedValueOnce(new Error('ECONNREFUSED'))

    const { checkRateLimit } = await loadRedisModule('redis://localhost:6380')

    await expect(checkRateLimit('ip:fallback', 1, 10)).resolves.toEqual({ success: true, limit: 1, remaining: 0, reset: 10 })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[REDIS_FALLBACK]'))
    expect(JSON.stringify(warn.mock.calls)).not.toContain('ECONNREFUSED')
  })

  it('falla cerrado cuando el rate limit distribuido no tiene Redis', async () => {
    const { checkDistributedRateLimit } = await loadRedisModule()

    await expect(checkDistributedRateLimit('livekit:user:1', 10, 60)).rejects.toThrow(
      'Redis is required for this rate limit',
    )
  })

  it('espera una única conexión en frío antes de aplicar los límites de usuario e IP', async () => {
    const { checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')
    const client = redisInstances[0]
    client.status = 'wait'
    let ready!: () => void
    client.connect.mockImplementation(() => {
      client.status = 'connecting'
      return new Promise(resolve => { ready = resolve })
    })
    MockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(1)
    const results = Promise.all([
      checkDistributedRateLimit('voice:write:user:1', 9, 600),
      checkDistributedRateLimit('voice:write:ip:test', 60, 600),
    ])
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(MockRedis.eval).not.toHaveBeenCalled()
    client.status = 'ready'
    ready()
    expect((await results).every(limit => limit.success)).toBe(true)
    expect(MockRedis.eval).toHaveBeenCalledTimes(2)
  })

  it('corta una apertura sin respuesta, recupera la siguiente y no reenvía GETDEL', async () => {
    const { redis, checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')
    jest.useFakeTimers()
    try {
      const client = redisInstances[0]
      client.status = 'wait'
      const pending = Promise.withResolvers<void>()
      client.connect.mockImplementationOnce(() => {
        client.status = 'connecting'
        return pending.promise
      })
      const aborted = Promise.all([
        expect(redis.consume('once')).rejects.toThrow('One-time value store unavailable'),
        expect(checkDistributedRateLimit('sms', 1, 60)).rejects.toThrow('Distributed rate limiter unavailable'),
      ])
      await jest.advanceTimersByTimeAsync(3000)
      expect(client.disconnect).toHaveBeenCalledTimes(1)
      await aborted
      expect(MockRedis.call).not.toHaveBeenCalled()
      expect(MockRedis.eval).not.toHaveBeenCalled()
      client.connect.mockResolvedValueOnce(undefined)
      MockRedis.get.mockResolvedValueOnce('ready')
      await expect(redis.get('ping')).resolves.toBe('ready')
      expect(client.connect).toHaveBeenCalledTimes(2)
      pending.resolve()
      await Promise.resolve()
      expect(MockRedis.call).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('rechaza el envío si la conexión inicial de Redis falla', async () => {
    const { checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')
    const client = redisInstances[0]
    client.status = 'wait'
    client.connect.mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(checkDistributedRateLimit('voice:write:user:1', 9, 600)).rejects.toThrow('Distributed rate limiter unavailable')
    expect(MockRedis.eval).not.toHaveBeenCalled()
  })

  it('espera la misma apertura en frío para supervisión, voz, sesión y límites', async () => {
    const { redis, checkRateLimit, checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')
    const client = redisInstances[0]
    client.status = 'wait'
    let ready!: () => void
    client.connect.mockImplementation(() => {
      client.status = 'connecting'
      return new Promise(resolve => { ready = resolve })
    })
    MockRedis.eval.mockResolvedValue(1)
    const results = Promise.all([
      redis.setex('supervision:sala:token', 60, 'valor'),
      redis.get('voice-muted:sala:jugador'),
      redis.publish('session_kick', 'mensaje'),
      redis.consume('challenge'),
      checkRateLimit('ip:uno', 1, 10),
      checkDistributedRateLimit('ip:dos', 1, 10),
    ])
    await Promise.resolve()
    const commands = [MockRedis.setex, MockRedis.get, MockRedis.publish, MockRedis.call]
    expect(MockRedis.eval).not.toHaveBeenCalled()
    for (const command of commands) expect(command).not.toHaveBeenCalled()
    expect(client.connect).toHaveBeenCalledTimes(1)
    client.status = 'ready'
    ready()
    await results
    for (const command of commands) expect(command).toHaveBeenCalledTimes(1)
    expect(MockRedis.eval).toHaveBeenCalledTimes(2)
  })

  it('si falla la apertura no ejecuta ni reenvía las operaciones pendientes', async () => {
    const { redis } = await loadRedisModule('redis://localhost:6380')
    const client = redisInstances[0]
    client.status = 'wait'
    client.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await expect(redis.consume('challenge')).rejects.toThrow('One-time value store unavailable')
    expect(MockRedis.call).not.toHaveBeenCalled()
    client.status = 'ready'
    MockRedis.get.mockResolvedValueOnce('1')
    await expect(redis.get('voice-muted:sala:jugador')).resolves.toBe('1')
    expect(MockRedis.call).not.toHaveBeenCalled()
  })

  it('usa Redis para el rate limit distribuido sin fallback en memoria', async () => {
    MockRedis.eval.mockResolvedValueOnce(1)
    const { checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')

    await expect(checkDistributedRateLimit('livekit:user:1', 10, 60)).resolves.toEqual({
      success: true,
      limit: 10,
      remaining: 9,
      reset: 60,
    })
    expect(MockRedis.eval).toHaveBeenCalledWith(expect.stringContaining('EXPIRE'), 1, 'livekit:user:1', 60)
  })

  it('propaga indisponibilidad de Redis en el rate limit distribuido', async () => {
    MockRedis.eval.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    const { checkDistributedRateLimit } = await loadRedisModule('redis://localhost:6380')

    await expect(checkDistributedRateLimit('livekit:user:1', 10, 60)).rejects.toThrow(
      'Distributed rate limiter unavailable',
    )
  })

  it('consume valores de un solo uso con GETDEL en Redis', async () => {
    MockRedis.call.mockResolvedValueOnce('{"purpose":"authentication","challenge":"challenge-1"}')
    const { redis } = await loadRedisModule('redis://localhost:6380')

    await expect(redis.consume('webauthn:challenge:opaque-1')).resolves.toBe(
      '{"purpose":"authentication","challenge":"challenge-1"}',
    )
    expect(MockRedis.call).toHaveBeenCalledWith('GETDEL', 'webauthn:challenge:opaque-1')
  })

  it('propaga indisponibilidad de GETDEL', async () => {
    MockRedis.call.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    const { redis } = await loadRedisModule('redis://localhost:6380')

    await expect(redis.consume('webauthn:challenge:opaque-1')).rejects.toThrow(
      'One-time value store unavailable',
    )
  })

  it('falla cerrado al consumir un valor de un solo uso sin Redis', async () => {
    const { redis } = await loadRedisModule()

    await expect(redis.consume('webauthn:challenge:opaque-1')).rejects.toThrow(
      'Redis is required for one-time values',
    )
  })

  it('silencia errores repetidos de cliente Redis solo en desarrollo', async () => {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'development'
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    await loadRedisModule('redis://localhost:6380')
    redisInstances[0].triggerError('socket closed')
    redisInstances[0].triggerError('socket closed')
    redisInstances[0].triggerError('timeout')

    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenNthCalledWith(1, '[REDIS_SILENCED_ERROR]:', 'socket closed')
    expect(warn).toHaveBeenNthCalledWith(2, '[REDIS_SILENCED_ERROR]:', 'timeout')
  })

  it('obtiene IP por headers de proxy y aplica fallback seguro', async () => {
    const { getClientIp } = await loadRedisModule()

    mockHeadersImpl = async () => ({ get: (name) => name === 'x-forwarded-for' ? '10.0.0.1, 10.0.0.2' : null })
    await expect(getClientIp()).resolves.toBe('10.0.0.1')

    mockHeadersImpl = async () => ({ get: (name) => name === 'x-real-ip' ? '192.168.0.10' : null })
    await expect(getClientIp()).resolves.toBe('192.168.0.10')

    mockHeadersImpl = async () => ({ get: () => null })
    await expect(getClientIp()).resolves.toBe('127.0.0.1')

    mockHeadersImpl = async () => { throw new Error('headers unavailable') }
    await expect(getClientIp()).resolves.toBe('127.0.0.1')
  })
})
