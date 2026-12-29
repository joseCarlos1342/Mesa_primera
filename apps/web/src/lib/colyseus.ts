import { Client } from '@colyseus/sdk'
import { configuredGameServerUrl, selectGameServerUrl } from './game-server-url'

function getColyseusUrl() {
  if (typeof window === 'undefined') return configuredGameServerUrl() || 'http://127.0.0.1:2567'

  const configured = selectGameServerUrl(
    window.__MESA_PRIMERA_RUNTIME_ENV__?.NEXT_PUBLIC_GAME_SERVER_URL,
    process.env.NEXT_PUBLIC_GAME_SERVER_URL,
  )
  if (configured) return configured

  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:'
  const host = window.location.hostname === 'localhost' ? '127.0.0.1' : window.location.hostname
  return `${protocol}//${host}:2567`
}

export const client = new Client(getColyseusUrl())
