import { configuredGameServerUrl } from '../game-server-url'

type BuildContentSecurityPolicyOptions = {
  nonce: string
  isDevelopment: boolean
}

const supabaseOrigin = 'https://bhwchdzfvhhhuxovrqio.supabase.co'
const defaultGameServerOrigin = 'https://vps24726.cubepath.net'
const defaultSocketOrigin = 'https://vps24726.cubepath.net'
const livekitWss = 'wss://mesaprimera-59x1pueh.livekit.cloud'
const livekitHttps = 'https://mesaprimera-59x1pueh.livekit.cloud'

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
}: BuildContentSecurityPolicyOptions) {
  // Colyseus negocia por HTTP antes de abrir el WebSocket.
  const gameServerOrigin = normalizeOrigin(configuredGameServerUrl(), defaultGameServerOrigin).replace(/^ws/, 'http')
  const socketOrigin = normalizeOrigin(process.env.SOCKET_URL, defaultSocketOrigin)
  const resolvedSupabaseOrigin = isDevelopment
    ? normalizeOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL, supabaseOrigin)
    : supabaseOrigin
  const connectSrc = [
    `'self'`,
    resolvedSupabaseOrigin,
    toWebSocketOrigin(resolvedSupabaseOrigin),
    gameServerOrigin,
    toWebSocketOrigin(gameServerOrigin),
    socketOrigin,
    toWebSocketOrigin(socketOrigin),
    livekitWss,
    livekitHttps,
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
    'https://primerariveradalos4ases.com/cdn-cgi/scripts/',
    'https://primerariveradalos4ases.com/cdn-cgi/challenge-platform/',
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
    `media-src 'self'`,
    `worker-src 'self' blob:`,
    `manifest-src 'self'`,
    `frame-src 'self' ${livekitWss} https://challenges.cloudflare.com`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `object-src 'none'`,
  ].join('; ')
}
