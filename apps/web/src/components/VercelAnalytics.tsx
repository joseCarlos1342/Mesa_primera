'use client'

import { usePathname } from 'next/navigation'
import { SpeedInsights } from '@vercel/speed-insights/next'
import { Analytics, type BeforeSendEvent } from '@vercel/analytics/next'

const adminPath = /^\/(?:login\/|register\/)?admin(?:\/|$)/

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
  if (adminPath.test(url.pathname)) return null
  return { ...event, url: `${url.origin}${url.pathname}` }
}

export function VercelAnalytics() {
  const pathname = usePathname()
  if (!pathname || adminPath.test(pathname)) return null
  return (
    <>
      <SpeedInsights />
      <Analytics beforeSend={sanitizeAnalyticsEvent} />
    </>
  )
}
