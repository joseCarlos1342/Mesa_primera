// Desde la raíz: pnpm --filter game-server exec tsx ../web/scripts/check-beta-redis.mjs
// Usa el tsx del motor y clientes reales. No carga archivos de entorno ni reutiliza Redis.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rmdir, readFile, unlink } from 'node:fs/promises'
import { createServer as createHttpsServer, request } from 'node:https'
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
const useBridge = process.argv.includes('--bridge')
const bridgePassword = randomBytes(32).toString('hex')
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
  const hash = v => createHash('sha256').update(v).digest('hex')
  const users = useBridge ? (await readFile(new URL('../../../infra/vps/redis-beta1.acl.template', import.meta.url), 'utf8'))
    .replace('@ENGINE@',hash(password)).replace('@BRIDGE@',hash(bridgePassword)) : 'requirepass ' + password
  server.stdin.end([
    'bind ' + host, 'port ' + port, users,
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

// Adaptador de prueba para loopback. La CA efímera solo se admite en esta
// conexión. No se altera la confianza TLS del proceso ni se siguen redirecciones.
async function exerciseBridge() {
  const { createBridge } = await import('../../game-server/src/services/beta-bridge.ts')
  const { redis: game, createRedisSubscriber } = await import('../../game-server/src/services/redis.ts')
  const restricted = game.duplicate({ username: 'beta-web', password: bridgePassword, enableReadyCheck: false })
  const subscriber = createRedisSubscriber()
  const origin = 'https://redis-beta1.primerariveradalos4ases.com'
  const secret = randomBytes(32).toString('hex')
  const access = randomBytes(32).toString('hex')
  const gateway = createBridge(restricted, { origin, secret })
  const originalFetch = globalThis.fetch
  const certPath = join(dir, 'cert.pem')
  const keyPath = join(dir, 'key.pem')
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath], { stdio: 'ignore' })
  const cert = await readFile(certPath, 'utf8')
  const edge = createHttpsServer({ cert, key: await readFile(keyPath) }, (req, res) => {
    if (req.headers['cf-access-client-id'] !== 'prueba.access' || req.headers['cf-access-client-secret'] !== access) {
      res.writeHead(403).end()
      return
    }
    gateway.emit('request', req, res)
  })
  try {
    await restricted.connect()
    await assert.rejects(restricted.get('bull:privado'), /NOPERM/)
    await assert.rejects(restricted.publish('wallet_credit','nada'), /NOPERM/)
    await assert.rejects(restricted.get('supervision:privada'), /NOPERM/)
    edge.listen(0, host)
    await once(edge, 'listening')
    const local = 'https://127.0.0.1:' + edge.address().port + '/v1/coordination'
    let replay
    globalThis.fetch = (url, init) => {
      assert.equal(url, origin + '/v1/coordination')
      replay = () => new Promise((resolve, reject) => {
        const req = request(local, {
          ca: cert, method: init.method, headers: init.headers, signal: init.signal,
        }, res => {
          const chunks = []
          res.on('data', chunk => chunks.push(chunk))
          res.on('error', reject)
          res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
            status: res.statusCode, headers: res.headers,
          })))
        })
        req.on('error', reject)
        req.end(init.body)
      })
      return replay()
    }
    delete env.REDIS_URL
    delete env.REDIS_PASSWORD
    Object.assign(env, { APP_URL: 'https://primerariveradalos4ases.com', MESA_BETA_TARGET: 'beta1-demo', MESA_BETA_REDIS_ORIGIN: origin,
      MESA_BETA_REDIS_KEY: secret, MESA_BETA_ACCESS_ID: 'prueba.access', MESA_BETA_ACCESS_SECRET: access })
    const { redis: web, checkDistributedRateLimit, checkRateLimit } = await import('../src/utils/redis.ts')
    const id = randomUUID()
    const sms = 'beta_sms:register:' + id
    const pin = 'beta_pin:register:' + id
    const ticket = 'supervision:sala:' + randomUUID()
    const claim = JSON.stringify({ roomId: 'sala', adminId: id })
    const mute = 'voice-muted:sala:' + id
    assert.equal(await web.setex(ticket,60,claim), 'OK')
    assert.equal((await replay()).status,409)
    assert.ok(await game.ttl(ticket) > 0)
    const reads = await Promise.all([game.getdel(ticket), game.getdel(ticket)])
    assert.ok(reads.includes(claim) && reads.includes(null))
    await web.setex(sms,600,'+570000000000')
    assert.equal(await web.get(sms), '+570000000000')
    assert.equal(await web.expire(sms,600), true)
    assert.equal(await web.consume(sms), '+570000000000')
    assert.equal(await web.expire(sms,600), false)
    await web.setex(pin,600,id)
    const concurrent = await Promise.all([web.consume(pin), web.consume(pin)])
    assert.ok(concurrent.includes(id) && concurrent.includes(null))
    const attempts = await Promise.all(Array.from({length:6}, () => checkDistributedRateLimit('auth:ensayo',2,60)))
    assert.equal(attempts.filter(r => r.success).length,2)
    assert.ok(await game.ttl('auth:ensayo') > 0)
    await game.setex(mute,60,'1')
    assert.equal(await web.get(mute),'1')
    await game.del(mute)
    assert.equal(await web.get(mute),null)
    const message = JSON.stringify({userId:id,deviceId:randomUUID()})
    await subscriber.subscribe('session_kick')
    const received = once(subscriber,'message',{signal:AbortSignal.timeout(2000)})
    assert.equal(await web.publish('session_kick',message),1)
    assert.deepEqual(await received,['session_kick',message])
    await assert.rejects(web.get('bull:privado'),/Conexión privada/)
    env.MESA_BETA_ACCESS_SECRET = 'incorrecta'.repeat(5)
    await assert.rejects(web.get(sms),/Conexión privada/)
    env.MESA_BETA_ACCESS_SECRET = access
    restricted.disconnect()
    await assert.rejects(checkDistributedRateLimit('auth:ensayo',2,60),/Conexión privada/)
    assert.equal((await checkRateLimit('auth:ensayo',2,60)).success,false)
  } finally {
    globalThis.fetch = originalFetch
    edge.closeAllConnections()
    edge.close()
    subscriber.disconnect()
    restricted.disconnect()
    game.disconnect()
  }
}

try {
  await ready()
  if (useBridge) {
    env.REDIS_URL = 'redis://default:' + password + '@' + host + ':' + port
    await exerciseBridge()
  } else await exercise()
  process.stdout.write((useBridge ? 'HTTPS local con ACL' : 'Redis local') + ' OK: supervisión de un solo uso, voz y cambio de sesión.\n')
} finally {
  clearTimeout(timeout)
  stop()
  await closed
  if (useBridge) {
    for (const name of ['cert.pem','key.pem']) {
      await unlink(join(dir,name)).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
  }
  await rmdir(dir)
}
