import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type Redis from 'ioredis'

type Store = Pick<Redis, 'set' | 'get' | 'getdel' | 'setex' | 'expire' | 'publish' | 'eval'>
type Config = { origin: string; secret: string }

export function bridgeConfig(env: Record<string, string | undefined>) {
  const { MESA_BETA_REDIS_ORIGIN: origin, MESA_BETA_REDIS_KEY: secret, MESA_BETA_BRIDGE_PASSWORD: password } = env
  if (env.MESA_BETA_TARGET !== 'beta1-demo' || env.REDIS_URL || env.REDIS_PASSWORD ||
      !origin || !/^https:\/\/redis-beta1\.[a-z0-9.-]+$/.test(origin) || !URL.canParse(origin) ||
      origin.endsWith('.') || !secret || !/^[0-9a-f]{64}$/.test(secret) ||
      !password || !/^[0-9a-f]{64}$/.test(password) || password === secret) {
    throw new Error('Configuración de coordinación incompatible con Beta 1')
  }
  return { origin, secret, password }
}

const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
const identity = new RegExp('^' + uuid + '$')
const sms = new RegExp('^beta_sms:(register|login-set-pin|device-verify|recovery):' + uuid + '$')
const pin = new RegExp('^beta_pin:(register|recovery):' + uuid + '$')
const mute = new RegExp('^voice-muted:[a-zA-Z0-9_-]{1,80}:' + uuid + '$')
const supervision = new RegExp('^supervision:([a-zA-Z0-9_-]{1,80}):' + uuid + '$')
const counter = /^(?:auth|rate_limit|voice|beta1:(?:support|transfer|recharge)):[a-zA-Z0-9_:.%-]{1,250}$/
const increment = 'local n = redis.call("INCR", KEYS[1]); if n == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]); end; return n'

function pair(raw: string, field: 'adminId' | 'userId', other: 'roomId' | 'deviceId', room?: string) {
  try {
    const data = JSON.parse(raw)
    return Object.keys(data).length === 2 && typeof data[field] === 'string' && identity.test(data[field])
      && typeof data[other] === 'string' && (room ? data[other] === room : identity.test(data[other]))
  } catch { return false }
}

// Validar antes de reservar el nonce. Nunca se recibe un comando Redis,
// un nombre de canal libre ni código Lua de la red.
function operation(db: Store, packet: unknown[]) {
  const [, , op, key, arg, value] = packet
  if (typeof key !== 'string') return
  if (packet.length === 4) {
    if (op === 'get' && (sms.test(key) || mute.test(key))) return () => db.get(key)
    if (op === 'consume' && (sms.test(key) || pin.test(key))) return () => db.getdel(key)
  }
  if (packet.length === 5) {
    if (op === 'renew' && sms.test(key) && arg === 600) return () => db.expire(key, arg)
    if (op === 'publish' && key === 'session_kick' && typeof arg === 'string' && pair(arg, 'userId', 'deviceId'))
      return () => db.publish(key, arg)
    if (op === 'count' && counter.test(key) && typeof arg === 'number' && Number.isInteger(arg) && arg > 0 && arg <= 3600)
      return () => db.eval(increment, 1, key, arg)
  }
  if (packet.length === 6 && op === 'put' && typeof value === 'string') {
    const room = supervision.exec(key)?.[1]
    if (room && arg === 60 && pair(value, 'adminId', 'roomId', room)) return () => db.setex(key, arg, value)
    if (arg === 600 && ((sms.test(key) && /^\+57\d{10}$/.test(value)) || (pin.test(key) && identity.test(value))))
      return () => db.setex(key, arg, value)
  }
}

export function createBridge(db: Store, { origin, secret }: Config) {
  const key = Buffer.from(secret, 'hex')
  const sign = (s: string) => createHmac('sha256', key).update(s).digest('hex')
  let second = 0
  let requests = 0
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reject = (status: number) => { res.writeHead(status, { Connection: 'close' }).end() }
    if (req.method !== 'POST' || req.url !== '/v1/coordination') return reject(404)
    if (req.headers['content-type'] !== 'application/json') return reject(415)
    const now = Math.floor(Date.now() / 1000)
    if (now !== second) { second = now; requests = 0 }
    if (++requests > 200) return reject(429)
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 4096) return reject(413)
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      const mac = req.headers['x-mesa-signature']
      if (typeof mac !== 'string' || !/^[a-f0-9]{64}$/.test(mac)
        || !timingSafeEqual(Buffer.from(mac), Buffer.from(sign('request:' + origin + ':' + raw)))) return reject(401)
      let packet: unknown
      try { packet = JSON.parse(raw) } catch { return reject(400) }
      if (!Array.isArray(packet) || !Number.isSafeInteger(packet[0]) || Math.abs(Date.now() - packet[0]) > 15000 ||
          typeof packet[1] !== 'string' || !identity.test(packet[1])) return reject(400)
      const run = operation(db, packet)
      if (!run) return reject(400)
      // Cubre la ventana completa de aceptación, incluido el desfase hacia el futuro.
      if (await db.set('bridge:nonce:' + packet[1], '1', 'EX', 35, 'NX') !== 'OK') return reject(409)
      const result = JSON.stringify(await run())
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Mesa-Signature': sign('response:' + mac + ':' + result) })
      res.end(result)
    } catch { reject(503) }
  })
  server.maxConnections = 128
  server.setTimeout(5000)
  return server
}
