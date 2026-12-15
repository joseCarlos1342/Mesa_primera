import { BETA_SUPABASE_ORIGIN, betaTargetError } from './beta-target'
import { betaVoiceOrigin, defaultGameServerOrigin } from './csp'

const stableHosts = new Set([
  'game.primerariveradalos4ases.com', new URL(defaultGameServerOrigin).hostname,
  'primerariveradalos4ases.com', 'www.primerariveradalos4ases.com', 'mesa-primera-web.vercel.app',
])
const stablePush = 'c5e160be-6676-421a-9424-7a6943a55db7'

function isDedicatedOrigin(origin: string | undefined): boolean {
  if (!origin || !URL.canParse(origin)) return false
  const url = new URL(origin)
  return url.protocol === 'https:' && url.origin === origin
    && url.hostname.includes('.') && !url.hostname.endsWith('.')
    && !url.hostname.endsWith('.localhost') && !/^[\d.]+$/.test(url.hostname)
    && !stableHosts.has(url.hostname)
}

// En Vercel el puerto y la contraseña de Redis nunca salen del VPS.
// El origen del túnel tiene un nombre reservado y no comparte la web ni el juego.
export function validRedisDestination(local: boolean): boolean {
  const value = process.env.REDIS_URL
  const origin = process.env.MESA_BETA_REDIS_ORIGIN
  const key = process.env.MESA_BETA_REDIS_KEY
  const id = process.env.MESA_BETA_ACCESS_ID
  const secret = process.env.MESA_BETA_ACCESS_SECRET
  if (!local) {
    const app = process.env.APP_URL
    if (!app || !isDedicatedOrigin(app)) return false
    const zone = new URL(app).hostname.split('.').slice(1).join('.')
    return zone.includes('.') && !value && !process.env.REDIS_PASSWORD && !!origin && isDedicatedOrigin(origin)
      && origin === 'https://redis-beta1.' + zone && origin !== app
      && origin !== process.env.MESA_BETA_GAME_ORIGIN
      && !!key && /^[0-9a-f]{64}$/.test(key) && key !== secret
      && !!id && /^[a-zA-Z0-9_-]+[.]access$/.test(id)
      && !!secret && /^[!-~]{32,}$/.test(secret)
  }
  if (origin || key || id || secret) return false
  if (!value) return true
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'redis:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && !url.search && !url.hash
}

function assertIntegrations() {
  const appId = process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID || ''
  const expected = process.env.MESA_BETA_ONESIGNAL_APP_ID || ''
  if (appId !== expected || appId !== (Reflect.get(process.env, 'NEXT_PUBLIC_ONESIGNAL_APP_ID') || '')
      || appId === stablePush || (appId && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(appId))) {
    throw new Error('Configuración de notificaciones incompatible con Beta 1')
  }
  if ((process.env.LIVEKIT_URL || process.env.MESA_BETA_LIVEKIT_URL || process.env.LIVEKIT_API_KEY || process.env.LIVEKIT_API_SECRET)
      && (!betaVoiceOrigin() || !process.env.LIVEKIT_API_KEY?.trim() || !process.env.LIVEKIT_API_SECRET?.trim())) {
    throw new Error('Configuración de voz incompatible con Beta 1')
  }
}

// Solo se importa en la configuración de Next y en el arranque del servidor.
// Comprobar también el destino evita pasar por local al omitir las variables de Vercel.
export function assertBetaPublication() {
  const cloud = process.env.VERCEL === '1' || process.env.MESA_BETA_TARGET === 'beta1-demo'
    || process.env.NEXT_PUBLIC_SUPABASE_URL === BETA_SUPABASE_ORIGIN
  if (!cloud) {
    if (!validRedisDestination(true)) throw new Error('Destino Redis incompatible con Beta 1')
    if (process.env.NEXT_PUBLIC_ONESIGNAL_APP_ID || Reflect.get(process.env, 'NEXT_PUBLIC_ONESIGNAL_APP_ID')) {
      throw new Error('Configuración de notificaciones incompatible con Beta 1')
    }
    return
  }

  const project = process.env.MESA_BETA_VERCEL_PROJECT_ID
  if (process.env.VERCEL !== '1' || process.env.VERCEL_GIT_COMMIT_REF !== 'beta1-demo'
      || !project || project !== project.trim() || project !== process.env.VERCEL_PROJECT_ID
      || process.env.MESA_BETA_TARGET !== 'beta1-demo') {
    throw new Error('Publicación web incompatible con Beta 1')
  }
  const error = betaTargetError(process.env.NEXT_PUBLIC_SUPABASE_URL)
  if (error) throw new Error(error)

  if (!isDedicatedOrigin(process.env.APP_URL) || process.env.APP_URL !== process.env.MESA_BETA_WEB_ORIGIN) {
    throw new Error('Origen web incompatible con Beta 1')
  }
  if (!validRedisDestination(false)) throw new Error('Destino Redis incompatible con Beta 1')
  assertIntegrations()

  const origin = process.env.MESA_BETA_GAME_ORIGIN
  // Comparar las URLs públicas compiladas y las que Next recibe al arrancar.
  if (!isDedicatedOrigin(origin) || origin !== process.env.GAME_SERVER_URL || origin !== process.env.SOCKET_URL
      || origin !== process.env.NEXT_PUBLIC_GAME_SERVER_URL || origin !== process.env.NEXT_PUBLIC_SOCKET_URL
      || origin !== Reflect.get(process.env, 'NEXT_PUBLIC_GAME_SERVER_URL')
      || origin !== Reflect.get(process.env, 'NEXT_PUBLIC_SOCKET_URL')) {
    throw new Error('Destino del motor incompatible con Beta 1')
  }
}
