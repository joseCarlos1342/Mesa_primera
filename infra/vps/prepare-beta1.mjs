// Preparación exclusivamente local. No lee entornos, no contacta proveedores
// y no instala nada en el servidor. Los campos de terceros quedan vacíos.
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync,
  rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BETA_SUPABASE_ORIGIN } from '../../apps/web/src/lib/security/beta-target.ts'

const here = dirname(fileURLToPath(import.meta.url))
const secret = () => randomBytes(32).toString('hex')
const hash = value => createHash('sha256').update(value).digest('hex')
const properties = values => Object.entries(values).map(([k,v]) => k + '=' + v + '\n').join('')

export function prepare(zone, revision) {
  const labels = zone.split('.')
  if (zone.length > 241 || labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1))
      || labels.some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
      || !/^[a-f0-9]{40}$/.test(revision)) throw Error('Zona o revisión inválida')

  const web = 'https://' + zone
  const motor = 'motor-beta.' + zone
  const game = 'https://' + motor
  const enginePassword = secret()
  const bridgePassword = secret()
  const shared = {
    MESA_BETA_TARGET: 'beta1-demo', APP_URL: web, MESA_BETA_WEB_ORIGIN: web,
    INTERNAL_API_SECRET: secret(),
  }
  const coordination = {
    MESA_BETA_REDIS_ORIGIN: 'https://redis-beta1.' + zone,
    MESA_BETA_REDIS_KEY: secret(),
  }
  const owner = 'josecarlos1342'
  const acl = readFileSync(join(here,'redis-beta1.acl.template'),'utf8')
    .replace('@ENGINE@',hash(enginePassword)).replace('@BRIDGE@',hash(bridgePassword))
  const deploy = readFileSync(join(here,'deploy.env.example'),'utf8')
    .replace(/^GHCR_OWNER=$/m, 'GHCR_OWNER=' + owner)
    .replace(/^IMAGE_TAG=$/m,'IMAGE_TAG=beta1-demo-sha-' + revision)
  if (!deploy.includes('IMAGE_TAG=beta1-demo-sha-' + revision + '\n')
      || !acl.includes('#' + hash(enginePassword)) || !acl.includes('#' + hash(bridgePassword)))
    throw Error('Plantilla incompatible con Beta 1')

  return {
    'vercel.template': properties({
      ...shared, ...coordination, BETA_REGISTRATION_MODE: 'closed',
      MESA_BETA_VERCEL_PROJECT_ID: '', MESA_BETA_GAME_ORIGIN: game,
      GAME_SERVER_URL: game, SOCKET_URL: game, NEXT_PUBLIC_GAME_SERVER_URL: game, NEXT_PUBLIC_SOCKET_URL: game,
      NEXT_PUBLIC_SUPABASE_URL: BETA_SUPABASE_ORIGIN,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_SECRET_KEY: '',
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '',
      MESA_BETA_ACCESS_ID: '', MESA_BETA_ACCESS_SECRET: '',
    }),
    'runtime.template': properties({
      ...shared, SUPABASE_URL: BETA_SUPABASE_ORIGIN, SUPABASE_SERVICE_ROLE_KEY: '',
      REDIS_HOST: 'mesa-beta1-redis', REDIS_PORT: '6380', REDIS_PASSWORD: enginePassword,
      REDIS_URL: 'redis://default:' + enginePassword + '@mesa-beta1-redis:6380',
    }),
    'bridge.template': properties({
      MESA_BETA_TARGET: shared.MESA_BETA_TARGET, ...coordination, MESA_BETA_BRIDGE_PASSWORD: bridgePassword,
    }),
    'redis.acl': acl,
    'deploy.template': deploy,
    'images.template': properties({ GHCR_OWNER: owner, REDIS_DIGEST: '', BRIDGE_DIGEST: '', TUNNEL_DIGEST: '' }),
    'Caddyfile.beta1': [
      motor + ' {',
      // Sin route, Caddy ordena handle antes de respond y omite los bloqueos.
      '    header Cache-Control "private, no-store"',
      '    route {',
      '        @monitor path /colyseus*',
      '        respond @monitor 404',
      '        @sinClave {',
      '            path /api/internal /api/internal/* /api/replays /api/replays/*',
      '            not header X-Internal-Secret *',
      '        }',
      '        respond @sinClave 403',
      '        handle /socket.io/* {',
      '            reverse_proxy 127.0.0.1:2668',
      '        }',
      '        handle {',
      '            reverse_proxy 127.0.0.1:2667',
      '        }',
      '    }',
      '}', '',
    ].join('\n'),
  }
}

export function savePrivate(out, files) {
  const parent = dirname(out)
  const info = statSync(parent)
  if (realpathSync(parent) !== parent || info.uid !== process.getuid() || (info.mode & 0o022))
    throw Error('Directorio de destino no seguro')
  for (let path = parent; ; path = dirname(path)) {
    if (existsSync(join(path,'.git'))) throw Error('El destino pertenece a Git')
    if (path === dirname(path)) break
  }
  mkdirSync(out, { mode: 0o700 })
  const created = []
  try {
    for (const [name, body] of Object.entries(files)) {
      if (!/^[a-zA-Z][a-zA-Z0-9.]+$/.test(name)) throw Error('Nombre no válido')
      const path = join(out, name)
      const fd = openSync(path, 'wx', 0o600)
      created.push(path)
      try { writeFileSync(fd, body) } finally { closeSync(fd) }
    }
  } catch (error) {
    for (const path of created) unlinkSync(path)
    rmdirSync(out)
    throw error
  }
}

export function assertReleaseSource({ branch, status, zone }) {
  if (zone !== 'primerariveradalos4ases.com') throw Error('La zona no corresponde al dominio principal')
  if (branch !== 'beta1-demo' || status !== '')
    throw Error('Se necesita una revisión limpia de beta1-demo')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [zone, flag, ...extra] = process.argv.slice(2)
  if (!zone || extra.length || (flag && flag !== '--prepare')) {
    throw Error('Uso: prepare-beta1.mjs zona [--prepare]')
  }
  const git = (...args) => execFileSync('git',args,{cwd:here,encoding:'utf8'}).trim()
  const revision = git('rev-parse','HEAD')
  if (flag) {
    assertReleaseSource({
      branch: git('branch', '--show-current'),
      status: git('status', '--porcelain', '--untracked-files=normal'),
      zone,
    })
  }
  const files = prepare(zone, revision)
  if (flag) {
    const out = join(homedir(),'.mesa-beta1-' + revision)
    savePrivate(out,files)
    process.stdout.write('Directorio privado creado en ' + out + '\n')
  }
  process.stdout.write('Revisión ' + revision + ' · ' + Object.keys(files).length + ' archivos · registro cerrado\n')
  process.stdout.write('Pendientes: identidad de Vercel, Supabase, Turnstile, Access, túnel, GHCR e imágenes. Sin despliegue.\n')
}
