'use client'

import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next'

/**
 * Solo rutas públicas y de jugador, sin query ni fragmento: los parámetros
 * pueden llevar tokens o identificadores y el panel admin no se mide.
 */
export function sanitizeAnalyticsEvent(event: BeforeSendEvent): BeforeSendEvent | null {
  let url: URL
  try {
    url = new URL(event.url)
  } catch {
    return null
  }
  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return null
  return { ...event, url: `${url.origin}${url.pathname}` }
}

export function VercelAnalytics() {
  return <Analytics beforeSend={sanitizeAnalyticsEvent} />
}
