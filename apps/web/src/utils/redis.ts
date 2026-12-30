import Redis from 'ioredis'
import { headers } from 'next/headers'

// Usar una variable global en desarrollo para prevenir múltiples conexiones por HMR de Next.js
const globalForRedis = global as unknown as { redis?: Redis }
const redisUrl = process.env.REDIS_URL?.trim()

function createRedisClient() {
  if (!redisUrl) {
    return null
  }

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    // Una conexión abierta también puede dejar de responder. No repetir
    // automáticamente un incremento o consumo cuyo resultado se perdió.
    commandTimeout: 3000,
    autoResendUnfulfilledCommands: false,
  })

  let lastRedisError = ''
  client.on('error', (err) => {
    if (err.message === lastRedisError) return
    lastRedisError = err.message

    if (process.env.NODE_ENV === 'development') {
      console.warn('[REDIS_SILENCED_ERROR]:', err.message)
    }
  })

  return client
}

const redisClient = globalForRedis.redis ?? createRedisClient()

if (redisClient && process.env.NODE_ENV !== 'production') {
  globalForRedis.redis = redisClient
}

// Con lazyConnect y la cola desactivada, todos los comandos simultáneos
// deben esperar la misma apertura. No se reenvían si falla la conexión.
let firstConnection: Promise<void> | undefined

function waitForRedis(client: Redis) {
  if (!firstConnection && (client.status === 'wait' || client.status === 'end')) {
    // El plazo incluye la negociación posterior a TCP. Al vencer, solo otra
    // petición podrá abrir una conexión nueva, sin repetir operaciones previas.
    let timer: ReturnType<typeof setTimeout>
    firstConnection = Promise.race([
      client.connect(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Redis connection timed out'))
          client.disconnect()
        }, 3000)
      }),
    ]).finally(() => {
      clearTimeout(timer)
      firstConnection = undefined
    })
  }
  return firstConnection
}

// Respaldo por proceso para controles que admiten operar sin Redis.
// Al llenarse, denegar claves nuevas en lugar de expulsar contadores activos.
const localLimits = new Map<string, { count: number; resetAt: number }>()
const maxLocalLimits = 10_000
let nextSweep = 0

function rateResult(count: number, limit: number, windowSecs: number) {
  return { success: count <= limit, limit, remaining: Math.max(0, limit - count), reset: windowSecs }
}

function localRateLimit(key: string, limit: number, windowSecs: number) {
  const now = Date.now()
  if (now >= nextSweep) {
    for (const [id, entry] of localLimits) {
      if (entry.resetAt <= now) localLimits.delete(id)
    }
    nextSweep = now + 1000
  }
  let entry = localLimits.get(key)
  if (!entry && localLimits.size >= maxLocalLimits) return rateResult(limit + 1, limit, windowSecs)
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowSecs * 1000 }
    localLimits.set(key, entry)
  }
  return rateResult(++entry.count, limit, windowSecs)
}

export const redis = {
  async publish(channel: string, message: string) {
    if (!redisClient) {
      return 0
    }

    await waitForRedis(redisClient)
    return redisClient.publish(channel, message)
  },

  async setex(key: string, seconds: number, value: string) {
    if (!redisClient) {
      return null
    }

    await waitForRedis(redisClient)
    return redisClient.setex(key, seconds, value)
  },

  async get(key: string) {
    if (!redisClient) return null
    await waitForRedis(redisClient)
    return redisClient.get(key)
  },

  async consume(key: string) {
    if (!redisClient) {
      throw new Error('Redis is required for one-time values')
    }

    try {
      await waitForRedis(redisClient)
      return await redisClient.call('GETDEL', key) as string | null
    } catch (error) {
      throw new Error('One-time value store unavailable', { cause: error })
    }
  },
}

/** Ventana fija con respaldo local. Los límites estrictos llaman a checkDistributedRateLimit. */
export async function checkRateLimit(key: string, limit: number, windowSecs: number) {
  if (redisClient) {
    try {
      return await checkDistributedRateLimit(key, limit, windowSecs)
    } catch {
      console.warn('[REDIS_FALLBACK] Se aplicará el límite de intentos local.')
    }
  }
  return localRateLimit(key, limit, windowSecs)
}

// TTL = -1 cubre tanto las claves nuevas como los contadores anteriores sin
// caducidad. Una clave con plazo vigente conserva su vencimiento original.
const incrementWindow = `
  local current = redis.call("INCR", KEYS[1])
  if redis.call("TTL", KEYS[1]) == -1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
  end
  return current
`

export async function checkDistributedRateLimit(key: string, limit: number, windowSecs: number) {
  if (!redisClient) {
    throw new Error('Redis is required for this rate limit');
  }

  try {
    await waitForRedis(redisClient)
    const current = await redisClient.eval(incrementWindow, 1, key, windowSecs)
    // El script devuelve el entero de INCR. Una respuesta ausente no acredita un intento.
    if (typeof current !== 'number' || !Number.isSafeInteger(current) || current < 1) {
      throw new Error('Invalid Redis rate limit result');
    }
    return rateResult(current, limit, windowSecs)
  } catch (error) {
    throw new Error('Distributed rate limiter unavailable', { cause: error });
  }
}

/**
 * Obtiene la IP con headers de Vercel/proxies
 */
export async function getClientIp() {
  try {
    const headersList = await headers()
    // Intenta diferentes headers estándar donde puede venir la real IP
    const forwardedFor = headersList.get('x-forwarded-for')
    const realIp = headersList.get('x-real-ip')
    
    if (forwardedFor) {
      return forwardedFor.split(',')[0].trim()
    }
    
    if (realIp) return realIp
    return '127.0.0.1' // Fallback
  } catch {
    return '127.0.0.1'
  }
}
