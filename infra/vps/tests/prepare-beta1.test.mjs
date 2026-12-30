import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync, mkdtempSync, readdirSync, statSync, unlinkSync, rmdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseEnv } from 'node:util'
import { prepare, savePrivate, assertReleaseSource } from '../prepare-beta1.mjs'
import { assertBetaPublication } from '../../../apps/web/src/lib/security/beta-publication.ts'
import { bridgeConfig } from '../../../apps/game-server/src/services/beta-bridge.ts'

const sha = 'a'.repeat(40)
const build = () => prepare('example.org', sha)
const hash = value => createHash('sha256').update(value).digest('hex')

test('solo genera nombres de la beta, revisión íntegra y alta cerrada', () => {
  const kit = build()
  const web = parseEnv(kit['vercel.template'])
  const motor = parseEnv(kit['runtime.template'])
  assert.equal(web.APP_URL, 'https://example.org')
  assert.equal(web.BETA_REGISTRATION_MODE, 'closed')
  assert.equal(web.APP_URL, motor.APP_URL)
  assert.equal(motor.MESA_BETA_WEB_ORIGIN, web.MESA_BETA_WEB_ORIGIN)
  for (const name of ['GAME_SERVER_URL','SOCKET_URL','NEXT_PUBLIC_GAME_SERVER_URL','NEXT_PUBLIC_SOCKET_URL']) {
    assert.equal(web[name], 'https://motor-beta.example.org')
  }
  assert.equal(web.MESA_BETA_REDIS_ORIGIN, 'https://redis-beta1.example.org')
  assert.equal(parseEnv(kit['deploy.template']).IMAGE_TAG, 'beta1-demo-sha-' + sha)
  assert.equal(parseEnv(kit['deploy.template']).IMAGE_SOURCE, 'local')
  assert.match(kit['Caddyfile.beta1'], /^motor-beta\.example\.org \{/)
  assert.match(kit['Caddyfile.beta1'], /socket\.io.*\n\s*reverse_proxy 127\.0\.0\.1:2668/)
  assert.match(kit['Caddyfile.beta1'], /127\.0\.0\.1:2667/)
  assert.doesNotMatch(kit['Caddyfile.beta1'], /:(2567|2568|6380|8080)\b/)
  assert.equal(web.MESA_BETA_ACCESS_SECRET, '')
  assert.equal(motor.SUPABASE_SERVICE_ROLE_KEY,'')
  assert.equal(parseEnv(kit['images.template']).BRIDGE_DIGEST, '')
})

test('Caddy bloquea el monitor y las rutas privadas antes de reenviar al motor', () => {
  const site = build()['Caddyfile.beta1']
  const route = site.match(/^    route \{\n([\s\S]*?)^    \}$/m)?.[1]
  assert.ok(route, 'route conserva el orden de los bloqueos frente a handle')
  assert.match(route, /@monitor path \/colyseus\*/)
  assert.match(route, /@sinClave \{\s+path \/api\/internal \/api\/internal\/\* \/api\/replays \/api\/replays\/\*\s+not header X-Internal-Secret \*\s+\}/)
  assert.match(route, /handle \/socket\.io\/\* \{\s+reverse_proxy 127\.0\.0\.1:2668\s+\}\s+handle \{\s+reverse_proxy 127\.0\.0\.1:2667\s+\}/)
  for (const rule of ['respond @monitor 404', 'respond @sinClave 403']) {
    assert.ok(route.includes(rule) && route.indexOf(rule) < route.indexOf('handle '))
  }
})

test('los cuatro secretos internos son nuevos y quedan en su ámbito', () => {
  const kit = build()
  const web = parseEnv(kit['vercel.template'])
  const motor = parseEnv(kit['runtime.template'])
  const bridge = parseEnv(kit['bridge.template'])
  const all = [motor.REDIS_PASSWORD, bridge.MESA_BETA_BRIDGE_PASSWORD, web.INTERNAL_API_SECRET, web.MESA_BETA_REDIS_KEY]
  assert.equal(new Set(all).size, 4)
  for (const key of all) {
    assert.match(key, /^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(build()).includes(key))
    assert.ok(!kit['redis.acl'].includes(key))
    assert.ok(!kit['Caddyfile.beta1'].includes(key))
  }
  assert.equal(motor.INTERNAL_API_SECRET, web.INTERNAL_API_SECRET)
  assert.equal(bridge.MESA_BETA_REDIS_KEY, web.MESA_BETA_REDIS_KEY)
  assert.equal(bridge.MESA_BETA_REDIS_ORIGIN, web.MESA_BETA_REDIS_ORIGIN)
  assert.ok(kit['redis.acl'].includes('#' + hash(motor.REDIS_PASSWORD)))
  assert.ok(kit['redis.acl'].includes('#' + hash(bridge.MESA_BETA_BRIDGE_PASSWORD)))
  assert.doesNotMatch(kit['redis.acl'], /@(ENGINE|BRIDGE)@/)
  assert.ok(!web.REDIS_URL && !web.REDIS_PASSWORD && !web.MESA_BETA_BRIDGE_PASSWORD)
  assert.ok(!motor.MESA_BETA_REDIS_KEY && !bridge.INTERNAL_API_SECRET && !bridge.SUPABASE_SERVICE_ROLE_KEY)
  assert.ok(!Object.entries(web).some(([k,v]) => k.startsWith('NEXT_PUBLIC_') && all.includes(v)))
})

test('comprueba con los validadores reales las tres configuraciones en memoria, sin red', async () => {
  const kit = prepare('primerariveradalos4ases.com', sha)
  const original = process.env
  try {
    process.env = { ...parseEnv(kit['vercel.template']), VERCEL:'1', VERCEL_ENV:'production', VERCEL_GIT_COMMIT_REF:'beta1-demo',
      VERCEL_PROJECT_ID:'prj_simulado', MESA_BETA_VERCEL_PROJECT_ID:'prj_simulado',
      MESA_BETA_ACCESS_ID:'ensayo.access', MESA_BETA_ACCESS_SECRET:'s'.repeat(64) }
    assert.doesNotThrow(assertBetaPublication)
    process.env.VERCEL_GIT_COMMIT_REF = 'main'
    assert.throws(assertBetaPublication)
    assert.doesNotThrow(() => bridgeConfig(parseEnv(kit['bridge.template'])))
    process.env = { ...parseEnv(kit['runtime.template']), SUPABASE_SERVICE_ROLE_KEY:'ensayo' }
    await import('../../../apps/game-server/src/services/beta-target.ts')
  } finally { process.env = original }
})

test('solo permite escribir para una revisión limpia de la rama y la zona aprobadas', () => {
  const source = { branch: 'beta1-demo', zone: 'primerariveradalos4ases.com', status: '' }
  assert.doesNotThrow(() => assertReleaseSource(source))
  for (const change of [
    { branch: 'dev' }, { branch: 'main' }, { branch: '' },
    { status: ' M README.md' }, { status: '?? temporal' }, { status: 'M  turbo.json' },
    { zone: 'example.org' }, { zone: 'beta.' + source.zone }, { zone: source.zone + '.example.org' },
  ]) assert.throws(() => assertReleaseSource({ ...source, ...change }), /revisión|zona/)
})

test('rechaza entradas ambiguas o que inyectarían directivas', () => {
  for (const zone of ['localhost','example.org:443','site.org\nadmin off','*.org','127.0.0.1','https://example.org','-x.test','x..org','example.org.','ex ample.org']) {
    assert.throws(() => prepare(zone, sha))
  }
  for (const ref of ['main','abcde',sha+'\n','x'.repeat(40)]) assert.throws(() => prepare('example.org',ref))
})

test('el directorio privado no se comparte, reemplaza ni escribe mediante enlace', () => {
  const parent = mkdtempSync(join(tmpdir(),'mp-kit-'))
  const out = join(parent,'kit')
  const link = join(parent,'enlace')
  try {
    symlinkSync(parent,link)
    assert.throws(() => savePrivate(join(link,'kit'),build()))
    savePrivate(out,build())
    assert.equal(statSync(out).mode & 0o777,0o700)
    for (const f of readdirSync(out)) assert.equal(statSync(join(out,f)).mode & 0o777,0o600)
    assert.throws(() => savePrivate(out,build()))
  } finally {
    unlinkSync(link)
    for (const f of readdirSync(out)) unlinkSync(join(out,f))
    rmdirSync(out)
    rmdirSync(parent)
  }
})

test('no deja claves parciales si falla la escritura y rechaza repositorios', () => {
  const parent = mkdtempSync(join(tmpdir(),'mp-fallo-'))
  const out = join(parent,'kit')
  const git = join(parent,'.git')
  try {
    assert.throws(() => savePrivate(out, { primero:'simulado', segundo:null }))
    assert.deepEqual(readdirSync(parent), [])
    symlinkSync(parent,git)
    assert.throws(() => savePrivate(out,build()), /Git/)
  } finally {
    if (readdirSync(parent).includes('.git')) unlinkSync(git)
    if (readdirSync(parent).includes('kit')) {
      for (const f of readdirSync(out)) unlinkSync(join(out,f))
      rmdirSync(out)
    }
    rmdirSync(parent)
  }
})

test('la CLI solo escribe con destino, opción y revisión válidos y nunca sobrescribe un kit', () => {
  const home = mkdtempSync(join(tmpdir(),'mp-cli-'))
  const git = join(home,'git')
  const out = join(home,'.mesa-beta1-' + sha)
  const zone = 'primerariveradalos4ases.com'
  const script = fileURLToPath(new URL('../prepare-beta1.mjs',import.meta.url))
  // Solo se simulan las tres lecturas de Git. La CLI y el sistema de archivos son reales.
  function run(...args) {
    return spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:10000,
      env:{HOME:home, PATH:home, NODE_V8_COVERAGE:process.env.NODE_V8_COVERAGE}})
  }
  try {
    writeFileSync(git, '#!/bin/sh\ncase "$1" in\nrev-parse) echo ' + sha +
      ';;\nbranch) echo beta1-demo;;\nstatus) exit 0;;\n*) exit 2;;\nesac\n', {mode:0o700})
    for (const args of [[],[zone,'--otra'],[zone,'--prepare','extra']]) {
      const result = run(...args)
      assert.equal(result.status,1)
      assert.match(result.stderr,/Uso: prepare-beta1/)
    }
    assert.match(run('example.org','--prepare').stderr,/La zona no corresponde/)
    const dry = run(zone)
    assert.equal(dry.status,0)
    assert.match(dry.stdout,/7 archivos · registro cerrado/)
    assert.deepEqual(readdirSync(home),['git'])
    const prepared = run(zone,'--prepare')
    assert.equal(prepared.status,0)
    assert.match(prepared.stdout,/Directorio privado creado/)
    assert.doesNotMatch(prepared.stdout,/[0-9a-f]{64}/)
    assert.deepEqual(readdirSync(out).sort(),Object.keys(build()).sort())
    assert.match(run(zone,'--prepare').stderr,/EEXIST/)
  } finally {
    unlinkSync(git)
    if (readdirSync(home).includes('.mesa-beta1-' + sha)) {
      for (const f of readdirSync(out)) unlinkSync(join(out,f))
      rmdirSync(out)
    }
    rmdirSync(home)
  }
})

test('una plantilla incompatible impide emitir el kit', async t => {
  const {default:fs} = await import('node:fs')
  const {syncBuiltinESMExports} = await import('node:module')
  const read = fs.readFileSync
  for (const name of ['deploy.env.example','redis-beta1.acl.template']) {
    const mock = t.mock.method(fs,'readFileSync',(path,...args) =>
      path.endsWith(name) ? 'plantilla incompleta' : read(path,...args))
    try {
      syncBuiltinESMExports()
      assert.throws(build,/Plantilla incompatible/)
    } finally {
      mock.mock.restore()
      syncBuiltinESMExports()
    }
  }
})

test('una ruta fuera del kit interrumpe la escritura y retira los archivos parciales', () => {
  const parent = mkdtempSync(join(tmpdir(),'mp-nombre-'))
  try {
    assert.throws(() => savePrivate(join(parent,'kit'),{ primero:'dato', '../fuera':'dato' }),/Nombre no válido/)
    assert.deepEqual(readdirSync(parent),[])
  } finally {
    rmdirSync(parent)
  }
})
