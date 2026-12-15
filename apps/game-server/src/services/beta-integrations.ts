import { createHash } from 'node:crypto'

// Identificadores públicos anteriores. Un error al copiar ambas variables
// no debe volver a habilitar la aplicación o el proyecto de voz estable.
const stableWeb = new Set(['primerariveradalos4ases.com', 'www.primerariveradalos4ases.com', 'mesa-primera-web.vercel.app'])
const stablePush = 'c5e160be-6676-421a-9424-7a6943a55db7'
const stableVoice = 'mesaprimera-59x1pueh.livekit.cloud'

function dedicatedHost(value: string | undefined, protocol: 'https:' | 'wss:'): string | null {
  if (!value || !URL.canParse(value)) return null
  const { hostname, origin, protocol: actual } = new URL(value)
  if (actual !== protocol || origin !== value || !hostname.includes('.') || hostname.endsWith('.')
      || hostname.endsWith('.localhost') || /^[\d.]+$/.test(hostname)) return null
  return hostname
}

export function betaWebOrigin(): string | null {
  const url = process.env.APP_URL
  const host = dedicatedHost(url, 'https:')
  return url && host && !stableWeb.has(host) && url === process.env.MESA_BETA_WEB_ORIGIN ? url : null
}

export function validPushId(id: string | undefined): boolean {
  return !!id && id === process.env.MESA_BETA_ONESIGNAL_APP_ID && id !== stablePush
    && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
}

export function betaVoiceOrigin(): string | null {
  const url = process.env.LIVEKIT_URL
  const host = dedicatedHost(url, 'wss:')
  return process.env.MESA_BETA_TARGET === 'beta1-demo' && url && host && host !== stableVoice
    && url === process.env.MESA_BETA_LIVEKIT_URL ? url : null
}

export function betaAlertEndpoint(): string | null {
  const endpoint = process.env.OPS_ALERT_WEBHOOK_URL
  if (process.env.MESA_BETA_TARGET !== 'beta1-demo' || !endpoint || !URL.canParse(endpoint)) return null
  const url = new URL(endpoint)
  // Un mismo proveedor puede hospedar varios canales en rutas distintas.
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.href !== endpoint) return null
  const digest = createHash('sha256').update(endpoint).digest('hex')
  return digest === process.env.MESA_BETA_ALERT_WEBHOOK_SHA256 ? endpoint : null
}

export function assertBetaIntegrations() {
  const env = process.env
  if ((env.LIVEKIT_URL || env.MESA_BETA_LIVEKIT_URL || env.LIVEKIT_API_KEY || env.LIVEKIT_API_SECRET)
      && (!betaVoiceOrigin() || !env.LIVEKIT_API_KEY?.trim() || !env.LIVEKIT_API_SECRET?.trim())) {
    throw new Error('Configuración de voz incompatible con Beta 1')
  }
  if ((env.ONESIGNAL_APP_ID || env.NEXT_PUBLIC_ONESIGNAL_APP_ID || env.ONESIGNAL_REST_API_KEY || env.MESA_BETA_ONESIGNAL_APP_ID)
      && (!betaWebOrigin() || !validPushId(env.ONESIGNAL_APP_ID) || !env.ONESIGNAL_REST_API_KEY?.trim()
        || (env.NEXT_PUBLIC_ONESIGNAL_APP_ID && env.NEXT_PUBLIC_ONESIGNAL_APP_ID !== env.ONESIGNAL_APP_ID))) {
    throw new Error('Configuración de notificaciones incompatible con Beta 1')
  }
  if ((env.OPS_ALERT_WEBHOOK_URL || env.MESA_BETA_ALERT_WEBHOOK_SHA256) && !betaAlertEndpoint()) {
    throw new Error('Destino de alertas incompatible con Beta 1')
  }
}
