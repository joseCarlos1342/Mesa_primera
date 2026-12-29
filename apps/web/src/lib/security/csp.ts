import { BETA_SUPABASE_ORIGIN, isLocalSupabase } from './beta-target'
import { configuredGameServerUrl } from '../game-server-url'

type BuildContentSecurityPolicyOptions = {
  nonce: string
  isDevelopment: boolean
  allowTutorial?: boolean
}

export const defaultGameServerOrigin = 'https://vps24726.cubepath.net'
const defaultSocketOrigin = defaultGameServerOrigin
const stableVoice = 'mesaprimera-59x1pueh.livekit.cloud'

export function betaVoiceOrigin(): string | null {
  const value = process.env.LIVEKIT_URL
  if (process.env.MESA_BETA_TARGET !== 'beta1-demo' || !value
      || value !== process.env.MESA_BETA_LIVEKIT_URL || !URL.canParse(value)) return null
  const url = new URL(value)
  return url.origin === value && url.protocol === 'wss:' && url.hostname !== stableVoice
    && url.hostname.includes('.') && !url.hostname.endsWith('.') && !url.hostname.endsWith('.localhost')
    && !/^[\d.]+$/.test(url.hostname) ? value : null
}

function normalizeOrigin(value: string | undefined, fallback: string): string {
  try {
    return new URL(value || fallback).origin
  } catch {
    return fallback
  }
}

export function toWebSocketOrigin(origin: string): string {
  if (origin.startsWith('https://')) return `wss://${origin.slice('https://'.length)}`
  if (origin.startsWith('http://')) return `ws://${origin.slice('http://'.length)}`
  return origin
}

export function buildContentSecurityPolicy({
  nonce,
  isDevelopment,
  allowTutorial = false,
}: BuildContentSecurityPolicyOptions) {
  // Colyseus negocia por HTTP antes de abrir el WebSocket.
  const gameServerOrigin = normalizeOrigin(configuredGameServerUrl(), defaultGameServerOrigin).replace(/^ws/, 'http')
  const socketOrigin = normalizeOrigin(process.env.SOCKET_URL, defaultSocketOrigin)
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const allowLocal = isDevelopment || process.env.MESA_BETA_TARGET === 'local'
  const resolvedSupabaseOrigin = allowLocal && url && isLocalSupabase(url)
    ? url
    : BETA_SUPABASE_ORIGIN
  const voice = betaVoiceOrigin()
  const connectSrc = [
    `'self'`,
    resolvedSupabaseOrigin,
    toWebSocketOrigin(resolvedSupabaseOrigin),
    gameServerOrigin,
    toWebSocketOrigin(gameServerOrigin),
    socketOrigin,
    toWebSocketOrigin(socketOrigin),
    ...(voice ? [voice, voice.replace(/^wss:/, 'https:')] : []),
    'https://api.twilio.com',
    'https://verify.twilio.com',
    'https://api.onesignal.com',
    'https://va.vercel-scripts.com',
    'https://basemaps.cartocdn.com',
    'https://*.basemaps.cartocdn.com',
  ]

  const scriptSrc = [
    `'self'`,
    `'nonce-${nonce}'`,
    `'strict-dynamic'`,
    // Backward compatibility: browsers that support strict-dynamic ignore
    // 'unsafe-inline'. Older browsers that don't support strict-dynamic will
    // use 'unsafe-inline' as a fallback. (Lighthouse csp-xss audit)
    `'unsafe-inline'`,
    'https://static.cloudflareinsights.com',
    'https://challenges.cloudflare.com',
    'https://cdn.onesignal.com',
  ]

  if (isDevelopment) {
    scriptSrc.push(`'unsafe-eval'`)
  }

  const styleSrc = [
    `'self'`,
    `'unsafe-inline'`,
  ]

  // Separate script-src-elem without strict-dynamic so Cloudflare cdn-cgi
  // scripts (email-decode, challenge-platform) are allowed by URL.
  // Browsers that support script-src-elem will use it over script-src
  // for <script> elements. nonce ensures only trusted inline scripts run.
  const scriptSrcElem = [
    `'self'`,
    `'nonce-${nonce}'`,
    `'unsafe-inline'`,
    'https://static.cloudflareinsights.com',
    'https://challenges.cloudflare.com',
    'https://cdn.onesignal.com',
    'https://va.vercel-scripts.com',
  ]

  return [
    `default-src 'self'`,
    `script-src ${scriptSrc.join(' ')}`,
    `script-src-elem ${scriptSrcElem.join(' ')}`,
    `style-src ${styleSrc.join(' ')}`,
    `font-src 'self'`,
    `img-src 'self' ${resolvedSupabaseOrigin} https://www.transparenttextures.com https://basemaps.cartocdn.com https://*.basemaps.cartocdn.com data: blob:`,
    `connect-src ${Array.from(new Set(connectSrc)).join(' ')}`,
    `media-src 'self' blob:`,
    `worker-src 'self' blob:`,
    `manifest-src 'self'`,
    `frame-src 'self' https://challenges.cloudflare.com${allowTutorial ? ' https://www.youtube-nocookie.com' : ''}`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `object-src 'none'`,
  ].join('; ')
}
