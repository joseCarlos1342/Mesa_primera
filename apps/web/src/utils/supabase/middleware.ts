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
              maxAge: 604800, // 7 days – match Supabase inactivity_timeout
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
  const isBiometricSetupPage = pathname === '/register/player/biometric'
  const isGoogleCompletionPage = pathname === '/register/player/complete'
  const isVerifyPage = pathname === '/register/player/verify'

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
    return NextResponse.redirect(url)
  }

  // --- Caso 2: Autenticado ---
  if (user) {
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role, last_device_id, phone, username, full_name, avatar_url, has_pin')
      .eq('id', user.id)
      .single()

    let role: string
    let lastDeviceId: string | null = null
    // Profile data for completeness + PIN checks (available regardless of fallback path)
    let playerProfile: { phone: string | null; username: string | null; full_name: string | null; avatar_url: string | null; has_pin: boolean | null } | null = null

    if (profileError || !profile) {
      // Fallback: last_device_id column might not exist yet (migration pending)
      const { data: fallback } = await supabase
        .from('profiles')
        .select('role, phone, username, full_name, avatar_url, has_pin')
        .eq('id', user.id)
        .single()
      role = fallback?.role || 'player'
      playerProfile = fallback
    } else {
      role = profile.role || 'player'
      lastDeviceId = profile.last_device_id ?? null
      playerProfile = profile
    }

    // ── Single-session policy: compare device cookie vs DB ──
    // Exempt admin MFA pages — device cookie isn't set until MFA completes
    const sessionDeviceCookie = request.cookies.get('session_device_id')?.value
    if (
      lastDeviceId &&
      sessionDeviceCookie &&
      sessionDeviceCookie !== lastDeviceId &&
      !isMfaPage &&
      !isMfaSetupPage
    ) {
      // This session is stale — another device logged in
      await supabase.auth.signOut({ scope: 'local' })
      const url = request.nextUrl.clone()
      url.pathname = '/login/player'
      url.searchParams.set('kicked', 'true')
      const redirectResponse = NextResponse.redirect(url)
      for (const cookie of supabaseResponse.cookies.getAll()) redirectResponse.cookies.set(cookie)
      redirectResponse.cookies.delete('session_device_id')
      return redirectResponse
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

    // 3. Perfil incompleto (jugadores): forzar completar registro
    if (role !== 'admin' && playerProfile) {
      const isProfileComplete = playerProfile.username && playerProfile.full_name && playerProfile.avatar_url && playerProfile.phone

      if (!isProfileComplete && !isGoogleCompletionPage && !isVerifyPage) {
        const url = request.nextUrl.clone()
        url.pathname = '/register/player/complete'
        return NextResponse.redirect(url)
      }

      if (isProfileComplete && !playerProfile.has_pin && !isPinSetupPage && !isBiometricSetupPage) {
        const url = request.nextUrl.clone()
        url.pathname = '/register/player/pin'
        return NextResponse.redirect(url)
      }
    }

    // Force players without profile data to complete registration (profile query failed entirely)
    if (role !== 'admin' && !playerProfile && !isGoogleCompletionPage && !isVerifyPage) {
      const url = request.nextUrl.clone()
      url.pathname = '/register/player/complete'
      return NextResponse.redirect(url)
    }

    // 4. Redirección si está en páginas de Auth (Login/Register) o en la raíz
    const isRootPage = pathname === '/'
    
    if (isAuthPage || isRootPage) {
      if (role === 'admin') {
        // Permitir que admins permanezcan en páginas MFA sin redirigir
        if (isMfaPage || isMfaSetupPage || isAdminPasswordPage) {
          return supabaseResponse
        }
        // Un admin logueado NO debe estar en páginas de auth genéricas o en el lobby del player
        // Si no está ya en /admin, lo mandamos para allá
        if (!isAdminPath || isAuthPage) {
          const url = request.nextUrl.clone()
          url.pathname = '/admin'
          return NextResponse.redirect(url)
        }
      } else {
        // Jugador autenticado en la raíz → redirigir al dashboard
        if (isRootPage) {
          const url = request.nextUrl.clone()
          url.pathname = '/dashboard'
          return NextResponse.redirect(url)
        }
        // Un jugador logueado NO debe estar en páginas de auth
        // EXCEPTO: páginas de configuración de PIN y biometría (requieren sesión activa)
        if (isAuthPage && !isPinSetupPage && !isBiometricSetupPage && !isGoogleCompletionPage && !isVerifyPage) {
          const url = request.nextUrl.clone()
          url.pathname = '/dashboard'
          return NextResponse.redirect(url)
        }
      }
    }
  }

  return supabaseResponse
}
