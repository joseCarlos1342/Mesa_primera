import { NextResponse, type NextRequest } from 'next/server'
import { buildContentSecurityPolicy } from '@/lib/security/csp'
import { updateSession } from '@/utils/supabase/middleware'

const CANONICAL_HOST = 'primerariveradalos4ases.com'
const REDIRECT_HOSTS = new Set([
  'www.primerariveradalos4ases.com',
  'mesa-primera-web.vercel.app',
])

export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const requestHeaders = new Headers(request.headers)
  const isDevelopment = process.env.NODE_ENV === 'development'
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    isDevelopment,
    allowTutorial: request.nextUrl.pathname === '/',
  })

  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', contentSecurityPolicy)

  const { hostname, pathname } = request.nextUrl
  const isRead = request.method === 'GET' || request.method === 'HEAD'
  const isClubQr = pathname === '/jugar'
  const needsCanonicalHost = REDIRECT_HOSTS.has(hostname)

  if (isRead && (isClubQr || needsCanonicalHost)) {
    const destination = request.nextUrl.clone()
    if (needsCanonicalHost) {
      destination.protocol = 'https'
      destination.hostname = CANONICAL_HOST
    }
    if (isClubQr) {
      // El QR impreso siempre va a la portada, que ya aplica el calendario y la sesión.
      destination.pathname = '/'
      destination.search = ''
    }
    const response = NextResponse.redirect(destination, isClubQr ? 307 : 308)
    response.headers.set('Content-Security-Policy', contentSecurityPolicy)
    return response
  }

  const response = await updateSession(request, requestHeaders)
  response.headers.set('Content-Security-Policy', contentSecurityPolicy)
  return response
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - og-image (social preview image)
      * - favicon.ico (favicon file)
      * - static media files (including tutorial videos)
     * Feel free to modify this pattern to include more paths.
     */
      '/((?!_next/static|_next/image|og-image|favicon.ico|manifest.json|robots.txt|sitemap.xml|sw\\.js|worker-[^/]+\\.js|workbox-[^/]+\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|mp4|webm|mov|vtt|json|xml|txt|mjs)$).*)',
  ],
}
