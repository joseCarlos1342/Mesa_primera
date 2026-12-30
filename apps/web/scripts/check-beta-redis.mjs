// Desde la raíz: pnpm --filter game-server exec tsx ../web/scripts/check-beta-redis.mjs
// Usa el tsx del motor y clientes reales. No carga archivos de entorno ni reutiliza Redis.
// --bridge añade HTTPS y ACL. --load incluye el puente y simula 21 jugadores.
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
import { performance } from 'node:perf_hooks'
import process, { env } from 'node:process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const host = '127.0.0.1'
const probe = createServer().listen(0, host)
await once(probe, 'listening')
const { port } = probe.address()
await new Promise(resolve => probe.close(resolve))

// Directorio vacío para que tampoco pueda leer una copia RDB preexistente.
const dir = await mkdtemp(join(tmpdir(), 'mesa-beta-redis-'))
const load = process.argv.includes('--load')
const useBridge = load || process.argv.includes('--bridge')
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
const timeout = setTimeout(stop, load ? 45_000 : 15_000)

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

// Se mide el viaje HTTPS completo hasta recibir el cuerpo en loopback. No se
// guardan identificadores, cabeceras, valores de Redis ni cuerpos de petición.
async function measure(fase, jugadores, solicitudes, exercise) {
  const localFetch = globalThis.fetch
  const elapsed = []
  const http = { 200: 0, 429: 0, 503: 0 }
  globalThis.fetch = async (...args) => {
    const start = performance.now()
    const response = await localFetch(...args)
    elapsed.push(performance.now() - start)
    http[response.status] = (http[response.status] ?? 0) + 1
    return response
  }
  try {
    await exercise()
    assert.equal(elapsed.length, solicitudes, 'Cantidad inesperada de llamadas al puente')
    assert.equal(http[200] + http[429] + http[503], solicitudes, 'Respuesta HTTP inesperada')
    elapsed.sort((a, b) => a - b)
    const percentile = p => Number(elapsed[Math.ceil(p * solicitudes) - 1].toFixed(2))
    process.stdout.write(JSON.stringify({
      fase, jugadores, solicitudes, http, p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1),
    }) + '\n')
    return http
  } finally {
    globalThis.fetch = localFetch
  }
}

async function exerciseLoad(web, game, restricted, checkRateLimit) {
  // Tres mesas de siete. El puente tiene una ventana fija de 200 solicitudes
  // por segundo. Separar las fases para no mezclar sus cuotas.
  const players = Array.from({ length: 21 }, (_, i) => {
    const id = randomUUID()
    const room = Math.floor(i / 7)
    return {
      id, phone: '+570' + String(i).padStart(9, '0'),
      sms: 'beta_sms:register:' + id, pin: 'beta_pin:register:' + id,
      mute: 'voice-muted:mesa-' + room + ':' + id,
      other: 'voice-muted:mesa-' + ((room + 1) % 3) + ':' + id,
      counter: 'auth:carga:' + id, confirmed: 0,
    }
  })
  const nextWindow = () => delay(1010 - Date.now() % 1000)
  const n = players.length
  await nextWindow()
  const normal = await measure('flujo', n, n * 10, async () => {
    await Promise.all(players.map(async p => {
      assert.equal(await web.setex(p.sms, 600, p.phone), 'OK')
      assert.equal(await web.get(p.sms), p.phone)
      assert.equal(await web.expire(p.sms, 600), true)
      assert.equal(await web.consume(p.sms), p.phone)
      assert.equal(await web.setex(p.pin, 600, p.id), 'OK')
      await game.setex(p.mute, 60, '1')
    }))
    await nextWindow()
    await Promise.all(players.map(async p => {
      assert.equal(await web.consume(p.pin), p.id)
      assert.equal(await web.consume(p.pin), null)
      assert.equal(await web.get(p.mute), '1')
      assert.equal(await web.get(p.other), null)
      await game.del(p.mute)
      assert.equal(await web.get(p.mute), null)
    }))
  })
  assert.equal(normal[200], n * 10)

  // Cada confirmación debe corresponder a un incremento, incluso al perder
  // la conexión del puente. El cliente del motor sigue conectado al mismo Redis.
  async function counters(phase, attempts) {
    await nextWindow()
    const second = Math.floor(Date.now() / 1000)
    let accepted = 0
    const http = await measure(phase, n, n * attempts, async () => {
      await Promise.all(players.map(async p => {
        for (let i = 0; i < attempts; i++) {
          if ((await checkRateLimit(p.counter, 20, 60)).success) {
            p.confirmed++
            accepted++
          }
        }
        assert.equal(Number(await game.get(p.counter)), p.confirmed, 'El contador difiere de las confirmaciones')
      }))
    })
    assert.equal(http[200], accepted)
    // Si la ráfaga cruza de segundo la cuota se renueva en mitad del ensayo.
    if (phase === 'rafaga' && Math.floor(Date.now() / 1000) === second) {
      assert.equal(http[429], n * attempts - 200)
    }
    return http
  }
  const peak = await counters('rafaga', 10)
  assert.equal(peak[503], 0)
  const disconnected = once(restricted, 'end', { signal: AbortSignal.timeout(3000) })
  restricted.disconnect()
  await disconnected
  assert.equal((await counters('desconexion', 1))[503], n)
  await restricted.connect()
  assert.equal((await counters('vuelta', 1))[200], n)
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
    if (load) await exerciseLoad(web, game, restricted, checkRateLimit)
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
