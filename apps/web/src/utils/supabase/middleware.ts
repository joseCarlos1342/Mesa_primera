import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { getPublicSupabaseEnv, getSupabaseEnvErrorMessage } from './env'

export async function updateSession(
  request: NextRequest,
  requestHeaders: Headers = request.headers,
) {
  const isDevelopmentTablePreview =
    process.env.NODE_ENV === 'development' && request.nextUrl.pathname === '/play/demo'

  if (isDevelopmentTablePreview) {
    return NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    })
  }

  const envErrorMessage = getSupabaseEnvErrorMessage()

  if (envErrorMessage) {
    return new NextResponse(envErrorMessage, {
      status: 500,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
      },
    })
  }

  const { url, anonKey } = getPublicSupabaseEnv()
  let supabaseResponse = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  })

  const supabase = createServerClient(
    url,
    anonKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({
            request: {
              headers: requestHeaders,
            },
          })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, {
              ...options,
              maxAge: options.maxAge === 0 ? 0 : 604800,
            })
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  const pathname = request.nextUrl.pathname
  const isAuthCallback = pathname === '/api/auth/callback'
  const isAuthConfirmApi = pathname === '/api/auth/confirm'
  const isAuthPage = pathname.startsWith('/login') || pathname.startsWith('/register') || pathname.startsWith('/recovery')
  const PUBLIC_PATHS = new Set([
    '/',
    '/login/player',
    '/register/player',
    '/privacy',
    '/terms',
    '/rules',
    '/security-policy',
  ])
  const isPublicPage = PUBLIC_PATHS.has(pathname)
  const isPublicSeoPage = pathname === '/primera-riverada-los-4-ases'
  const isAdminApi = pathname === '/api/admin/recovery/export'
  const isVoiceApi = pathname === '/api/livekit'
  const isAdminPath = pathname.startsWith('/admin') || isAdminApi
  const isMfaPage = pathname === '/login/admin/mfa'
  const isMfaSetupPage = pathname === '/login/admin/mfa/setup'
  const isAdminPasswordPage = pathname === '/login/admin/password'
  const isPinSetupPage = pathname === '/register/player/pin' || pathname === '/recovery/pin'
  // PREVENT REDIRECT FOR STATIC FILES
  const isStaticFile = pathname.match(/\.(json|xml|txt|png|jpg|jpeg|gif|webp|svg|ico|mjs)$/)
    || /^\/(?:sw\.js|worker-[^/]+\.js|workbox-[^/]+\.js)$/.test(pathname)
  if (isStaticFile || isAuthCallback || isAuthConfirmApi) {
    return supabaseResponse
  }

  // --- Caso 1: No Autenticado ---
  if (!user && !isAuthPage && !isPublicPage && !isPublicSeoPage) {
    const url = request.nextUrl.clone()
    url.pathname = '/login/player'
    url.search = ''
    return NextResponse.redirect(url)
  }

  // --- Caso 2: Autenticado ---
  if (user) {
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role, last_device_id, phone, username, full_name, avatar_url, has_pin')
      .eq('id', user.id)
      .single()

    // La sesión única requiere last_device_id. Si falla la consulta, no
    // admitir al usuario sin verificar el dispositivo ni invalidar su sesión.
    if (profileError) {
      const unavailable = new NextResponse('No pudimos comprobar tu sesión. Inténtalo de nuevo.', {
        status: 503,
        headers: { 'cache-control': 'no-store' },
      })
      for (const cookie of supabaseResponse.cookies.getAll()) unavailable.cookies.set(cookie)
      return unavailable
    }
    const role = profile?.role ?? 'player'
    const lastDeviceId = profile?.last_device_id
    const playerProfile = profile

    // Auth ya creó una sesión tras verificar el SMS. La acción de clave
    // consume el permiso ligado al usuario en Redis.
    const isPlayer = role !== 'admin'
    // La precarga de «Volver al inicio» puede llegar mientras se escribe la clave.
    // Leer la portada pública no debe revocar la sesión que acaba de verificar el SMS.
    const readsLanding = pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')
    if (isPlayer && (isPinSetupPage || readsLanding) && request.cookies.get('beta_pin')?.value) {
      return supabaseResponse
    }
    const sessionDevice = request.cookies.get('session_device_id')?.value
    const sessionDisplaced = lastDeviceId && sessionDevice && sessionDevice !== lastDeviceId
    const invalidPlayer = isPlayer && (
      !lastDeviceId || !sessionDevice || !playerProfile?.phone || !playerProfile.username
      || !playerProfile.full_name || !playerProfile.avatar_url || !playerProfile.has_pin
    )
    if (invalidPlayer || (sessionDisplaced && (isPlayer || (!isMfaPage && !isMfaSetupPage)))) {
      await supabase.auth.signOut({ scope: 'local' })
      const url = request.nextUrl.clone()
      url.pathname = '/login/player'
      url.search = ''
      if (sessionDisplaced) url.searchParams.set('kicked', 'true')
      const response = NextResponse.redirect(url)
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie)
      response.cookies.delete('session_device_id')
      response.cookies.delete('beta_pin')
      return response
    }

    // 1. Protección de rutas administrativas
    if (isAdminPath && role !== 'admin') {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url)
    }

    // TEMPORAL (QA visual del rediseño admin): omite solo la redirección de MFA
    // del middleware en desarrollo local. Server actions y RPC siguen exigiendo aal2.
    const isLocalMfaBypass =
      process.env.NODE_ENV === 'development'
      && process.env.ADMIN_MFA_DEV_BYPASS === '1'
      // nextUrl.hostname es 0.0.0.0 cuando `next dev` escucha en todas las interfaces.
      && ['localhost', '127.0.0.1'].includes((request.headers.get('host') ?? '').replace(/:\d+$/, ''))

    // 1.5 Enforce MFA for admin users accessing admin routes
    const requiresMfa = isAdminApi || isVoiceApi || ((isAdminPath || pathname === '/') && !isLocalMfaBypass)
    if (role === 'admin' && requiresMfa) {
      let aalData: { currentLevel?: string | null; nextLevel?: string | null } | null = null
      try {
        const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
        if (
          error
          || !data
          || !['aal1', 'aal2'].includes(data.currentLevel ?? '')
          || !['aal1', 'aal2'].includes(data.nextLevel ?? '')
        ) throw error ?? new Error('AAL unavailable')
        aalData = data
      } catch {
        const url = request.nextUrl.clone()
        url.pathname = '/login/admin/mfa'
        url.searchParams.set('error', 'mfa_unavailable')
        return NextResponse.redirect(url)
      }

      if (aalData) {
        const { currentLevel, nextLevel } = aalData

        // Admin has NO TOTP factor enrolled → force setup
        if (nextLevel === 'aal1' && !isMfaSetupPage) {
          const url = request.nextUrl.clone()
          url.pathname = '/login/admin/mfa/setup'
          return NextResponse.redirect(url)
        }

        // Admin has TOTP enrolled but hasn't verified this session → force verify
        if (nextLevel === 'aal2' && currentLevel !== 'aal2' && !isMfaPage) {
          const url = request.nextUrl.clone()
          url.pathname = '/login/admin/mfa'
          return NextResponse.redirect(url)
        }
      }
    }

    // 2. Admin no debe acceder a rutas de jugador
    if (role === 'admin' && !isAdminPath && !isVoiceApi && !isAuthPage && !isMfaPage && !isMfaSetupPage && pathname !== '/') {
      const url = request.nextUrl.clone()
      url.pathname = '/admin'
      return NextResponse.redirect(url)
    }

    // Salida del panel de error. Solo lectura de la portada pública, tras verificar el dispositivo.
    if (isPlayer && readsLanding && request.nextUrl.searchParams.get('portada') === '1') {
      return supabaseResponse
    }

    // 3. Una sesión completa ya no necesita las páginas de acceso.
    if (isAuthPage || pathname === '/') {
      if (!isPlayer && (isMfaPage || isMfaSetupPage || isAdminPasswordPage)) return supabaseResponse
      const url = request.nextUrl.clone()
      url.pathname = isPlayer ? '/dashboard' : '/admin'
      url.search = ''
      return NextResponse.redirect(url)
    }
  }

  return supabaseResponse
}
