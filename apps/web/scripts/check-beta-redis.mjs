// Desde la raíz: pnpm --filter game-server exec tsx ../web/scripts/check-beta-redis.mjs
// Usa el tsx del motor y clientes reales. No carga archivos de entorno ni reutiliza Redis.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process, { env } from 'node:process'
import { createInterface } from 'node:readline'

const host = '127.0.0.1'
const probe = createServer().listen(0, host)
await once(probe, 'listening')
const { port } = probe.address()
await new Promise(resolve => probe.close(resolve))

// Directorio vacío para que tampoco pueda leer una copia RDB preexistente.
const dir = await mkdtemp(join(tmpdir(), 'mesa-beta-redis-'))
const password = randomBytes(32).toString('hex')
const server = spawn('redis-server', ['-'], {
  cwd: dir,
  env: { PATH: env.PATH },
  stdio: ['pipe', 'pipe', 'ignore'],
})
const started = once(server, 'spawn')
const closed = new Promise(resolve => server.once('close', resolve))
const stop = () => server.kill('SIGTERM')
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
process.once('exit', stop)
const timeout = setTimeout(stop, 15_000)

async function ready() {
  await started
  const lines = createInterface({ input: server.stdout })
  server.stdin.end([
    'bind ' + host, 'port ' + port, 'requirepass ' + password,
    'save ""', 'appendonly no', '',
  ].join('\n'))
  for await (const line of lines) {
    if (line.includes('Ready to accept connections')) return
  }
  throw new Error('Redis de prueba no pudo iniciarse')
}

async function exercise() {
  process.env.NODE_ENV = 'test'
  process.env.REDIS_URL = 'redis://default:' + password + '@' + host + ':' + port
  const { redis: web } = await import('../src/utils/redis.ts')
  const { redis: game, createRedisSubscriber } = await import('../../game-server/src/services/redis.ts')
  const subscriber = createRedisSubscriber()
  try {
    const key = 'supervision:sala:prueba'
    const ticket = JSON.stringify({ roomId: 'sala', adminId: 'prueba' })
    assert.equal(await web.setex(key, 60, ticket), 'OK')
    const ttl = await game.ttl(key)
    assert.ok(ttl > 0 && ttl <= 60)
    const reads = await Promise.all([game.getdel(key), game.getdel(key)])
    assert.equal(reads.filter(value => value === ticket).length, 1)
    assert.equal(reads.filter(value => value === null).length, 1)

    const mute = 'voice-muted:sala:jugador'
    await game.setex(mute, 7200, '1')
    assert.equal(await web.get(mute), '1')
    assert.equal(await web.get('voice-muted:otra:jugador'), null)
    await game.del(mute)
    assert.equal(await web.get(mute), null)
    await game.setex(mute, 7200, '1')
    await game.expireat(mute, 1)
    assert.equal(await web.get(mute), null)

    const channel = 'session_kick'
    const message = JSON.stringify({ userId: 'jugador', deviceId: 'prueba' })
    await subscriber.subscribe(channel)
    const received = once(subscriber, 'message', { signal: AbortSignal.timeout(2000) })
    assert.equal(await web.publish(channel, message), 1)
    assert.deepEqual(await received, [channel, message])
    await subscriber.unsubscribe(channel)
    assert.equal(await web.publish(channel, message), 0)
  } finally {
    subscriber.disconnect()
    game.disconnect()
    globalThis.redis?.disconnect()
  }
}

try {
  await ready()
  await exercise()
  process.stdout.write('Redis local OK: supervisión de un solo uso, voz y cambio de sesión.\n')
} finally {
  clearTimeout(timeout)
  stop()
  await closed
  await rmdir(dir)
}
