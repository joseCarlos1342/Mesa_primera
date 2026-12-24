/** @jest-environment node */
import { createHmac } from 'node:crypto'

jest.mock('next/headers', () => ({}))

describe('conexión privada de la web de Beta 1', () => {
  const env = process.env
  const original = global.fetch
  const key = 'd'.repeat(64)
  const origin = 'https://redis-beta1.primerariveradalos4ases.com'
  const request = jest.fn()

  beforeEach(() => {
    jest.resetModules()
    request.mockReset()
    global.fetch = request
    process.env = {
      NODE_ENV: 'production', MESA_BETA_TARGET: 'beta1-demo', APP_URL: 'https://primerariveradalos4ases.com',
      MESA_BETA_REDIS_ORIGIN: origin, MESA_BETA_REDIS_KEY: key,
      MESA_BETA_ACCESS_ID: 'cliente.access', MESA_BETA_ACCESS_SECRET: 'x'.repeat(64),
    }
  })
  afterEach(() => { process.env = env; global.fetch = original })

  function respond(value: unknown) {
    request.mockImplementationOnce(async (url: string, options: RequestInit) => {
      expect(url).toBe(origin + '/v1/coordination')
      expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' })
      const headers = new Headers(options.headers)
      expect(headers.get('CF-Access-Client-Id')).toBe('cliente.access')
      expect(headers.get('CF-Access-Client-Secret')).toBe('x'.repeat(64))
      const sign = (s: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(s).digest('hex')
      const signature = sign('request:' + origin + ':' + options.body)
      expect(headers.get('X-Mesa-Signature')).toBe(signature)
      const body = JSON.stringify(value)
      return new Response(body, { headers: { 'X-Mesa-Signature': sign('response:' + signature + ':' + body) } })
    })
  }

  it('firma cada operación, incluidas las dos clases de límites', async () => {
    const { redis, checkDistributedRateLimit, checkRateLimit } = await import('../redis')
    for (const result of ['OK', '1', 1, null, 3, 2, 1]) respond(result)
    expect(await redis.setex('k', 600, 'v')).toBe('OK')
    expect(await redis.get('k')).toBe('1')
    expect(await redis.expire('k', 600)).toBe(true)
    expect(await redis.consume('k')).toBeNull()
    expect(await redis.publish('session_kick', '{}')).toBe(3)
    expect(await checkDistributedRateLimit('a', 1, 10)).toMatchObject({ success: false, remaining: 0 })
    expect(await checkRateLimit('b', 2, 30)).toMatchObject({ success: true, remaining: 1 })
    expect(request.mock.calls.map(([, init]) => JSON.parse(init.body).slice(2))).toEqual([
      ['put','k',600,'v'], ['get','k'], ['renew','k',600], ['consume','k'],
      ['publish','session_kick','{}'], ['count','a',10], ['count','b',30],
    ])
  })

  it('sin servicio no reintenta ni usa el contador local', async () => {
    const { redis, checkDistributedRateLimit, checkRateLimit } = await import('../redis')
    request.mockRejectedValueOnce(new Error('dato privado'))
    await expect(redis.consume('k')).rejects.toThrow('Conexión privada no disponible')
    request.mockResolvedValueOnce(new Response('1'))
    await expect(checkDistributedRateLimit('a', 5, 60)).rejects.toThrow('Conexión privada no disponible')
    request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    expect(await checkRateLimit('b', 10, 60)).toMatchObject({ success: false, remaining: 0 })
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('no envía credenciales a un origen externo ni acepta una respuesta reutilizada', async () => {
    const { redis } = await import('../redis')
    process.env.MESA_BETA_REDIS_ORIGIN = 'https://redis-beta1.ajeno.example.org'
    await expect(redis.get('k')).rejects.toThrow('Conexión privada no disponible')
    expect(request).not.toHaveBeenCalled()
    process.env.MESA_BETA_REDIS_ORIGIN = origin
    request.mockResolvedValueOnce(new Response('null', { headers: { 'X-Mesa-Signature': '0'.repeat(64) } }))
    await expect(redis.get('k')).rejects.toThrow('Conexión privada no disponible')
  })

  it('rechaza respuestas incompatibles y contadores inválidos', async () => {
    const { redis, checkDistributedRateLimit } = await import('../redis')
    respond(null)
    await expect(redis.setex('k', 60, 'v')).rejects.toThrow('Conexión privada no disponible')

    respond({ data: 'secreto' })
    await expect(redis.get('k')).rejects.toThrow('Conexión privada no disponible')
    respond(0)
    await expect(checkDistributedRateLimit('a', 1, 60)).rejects.toThrow('Conexión privada no disponible')
    expect(request.mock.calls[0][1].body).not.toContain(key)
  })
})
