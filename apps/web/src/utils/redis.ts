import Redis from 'ioredis'
import { bridge } from './beta-bridge'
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

const remote = process.env.MESA_BETA_TARGET === 'beta1-demo' || process.env.VERCEL === '1'
const redisClient = remote ? null : globalForRedis.redis ?? createRedisClient()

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

// In-memory fallback rate limiter (per-process; used when Redis is unavailable)
const _memFallback = new Map<string, { count: number; resetAt: number }>()

function _checkMemFallback(key: string, limit: number, windowSecs: number) {
  const now = Date.now()
  const entry = _memFallback.get(key)
  const count = (!entry || entry.resetAt < now) ? 1 : entry.count + 1
  _memFallback.set(key, { count, resetAt: (!entry || entry.resetAt < now) ? now + windowSecs * 1000 : entry.resetAt })
  return {
    success: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    reset: windowSecs,
  }
}

export const redis = {
  async publish(channel: string, message: string) {
    if (remote) return bridge('publish', channel, message)
    if (!redisClient) {
      return 0
    }

    await waitForRedis(redisClient)
    return redisClient.publish(channel, message)
  },

  async setex(key: string, seconds: number, value: string) {
    if (remote) return bridge('put', key, seconds, value)
    if (!redisClient) {
      return null
    }

    await waitForRedis(redisClient)
    return redisClient.setex(key, seconds, value)
  },

  async get(key: string) {
    if (remote) return bridge('get', key)
    if (!redisClient) return null
    await waitForRedis(redisClient)
    return redisClient.get(key)
  },

  // EXPIRE no crea la clave si ya venció o fue consumida por GETDEL.
  async expire(key: string, seconds: number) {
    if (remote) return await bridge('renew', key, seconds) === 1
    if (!redisClient) return false
    await waitForRedis(redisClient)
    return await redisClient.expire(key, seconds) === 1
  },

  async consume(key: string) {
    if (remote) return bridge('consume', key)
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

/**
 * Ticker Token Bucket Rate Limiter
 * @param key Identificador (IP o User ID)
 * @param limit Máximo número de requests
 * @param window Tiempo en segundos
 */
export async function checkRateLimit(key: string, limit: number, windowSecs: number) {
  if (remote) {
    try {
      return await checkDistributedRateLimit(key, limit, windowSecs)
    } catch {
      return { success: false, limit, remaining: 0, reset: windowSecs }
    }
  }
  if (!redisClient) {
    // No Redis configured — use in-memory fallback (per-process, not distributed)
    return _checkMemFallback(key, limit, windowSecs)
  }

  try {
    await waitForRedis(redisClient)
    const current = await redisClient.incr(key)
    if (current === 1) {
      await redisClient.expire(key, windowSecs)
    }
    
    return {
      success: current <= limit,
      limit,
      remaining: Math.max(0, limit - current),
      reset: windowSecs
    }
  } catch (e: any) {
    console.warn('[REDIS_FALLBACK] Redis error in rate limit — using memory fallback:', e.message)
    return _checkMemFallback(key, limit, windowSecs)
  }
}

export async function checkDistributedRateLimit(key: string, limit: number, windowSecs: number) {
  if (remote) {
    const count = await bridge('count', key, windowSecs)
    return { success: count <= limit, limit, remaining: Math.max(0, limit - count), reset: windowSecs }
  }
  if (!redisClient) {
    throw new Error('Redis is required for this rate limit');
  }

  try {
    await waitForRedis(redisClient)
    const current = await redisClient.eval(
      'local current = redis.call("INCR", KEYS[1]); if current == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]); end; return current',
      1,
      key,
      windowSecs,
    );
    // El script devuelve el entero de INCR. Una respuesta ausente no acredita un intento.
    if (typeof current !== 'number' || !Number.isSafeInteger(current) || current < 1) {
      throw new Error('Invalid Redis rate limit result');
    }
    return {
      success: current <= limit,
      limit,
      remaining: Math.max(0, limit - current),
      reset: windowSecs,
    };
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
