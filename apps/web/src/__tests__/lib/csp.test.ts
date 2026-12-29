import { buildContentSecurityPolicy, toWebSocketOrigin } from '@/lib/security/csp'

describe('buildContentSecurityPolicy', () => {
  const original = process.env

  beforeEach(() => {
    process.env = { ...original }
    delete process.env.MESA_BETA_TARGET
    process.env.GAME_SERVER_URL = 'https://vps24726.cubepath.net'
    process.env.SOCKET_URL = 'https://vps24726.cubepath.net'
  })

  afterEach(() => {
    process.env = original
  })

  it('solo habilita el marco de tutorial a petición expresa', () => {
    const opts = { nonce: 'test', isDevelopment: false }
    const tutorial = 'https://www.youtube-nocookie.com'
    expect(buildContentSecurityPolicy(opts)).not.toContain(tutorial)
    expect(buildContentSecurityPolicy({ ...opts, allowTutorial: true })).toContain(tutorial)
  })

  it('conserva los orígenes seguros por defecto sin configuración del servidor', () => {
    delete process.env.GAME_SERVER_URL
    delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    delete process.env.SOCKET_URL
    const policy = buildContentSecurityPolicy({ nonce: 'test', isDevelopment: false })
    const connect = policy.split(';').find(item => item.trim().startsWith('connect-src'))
    expect(connect).toContain('https://vps24726.cubepath.net')
    expect(connect).toContain('wss://vps24726.cubepath.net')
    expect(connect).not.toContain('undefined')
  })

  it.each([
    ['wss://motor.example', 'https://motor.example'],
    ['ws://127.0.0.1:2567', 'http://127.0.0.1:2567'],
  ])('autoriza la sesión HTTP y el WebSocket del motor %s sin exponer su ruta', (ws, http) => {
    process.env.GAME_SERVER_URL = ws + '/mesa'
    process.env.SOCKET_URL = 'https://avisos.example'
    const policy = buildContentSecurityPolicy({ nonce: 'prueba', isDevelopment: false })
    const connect = policy.split(';').find(rule => rule.trim().startsWith('connect-src '))?.trim().split(/\s+/)
    expect(connect).toEqual(expect.arrayContaining([ws, http, 'https://avisos.example', 'wss://avisos.example']))
  })

  it('uses a nonce in production instead of unsafe script directives', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })

    expect(csp).toContain(
      "script-src 'self' 'nonce-test-nonce' 'strict-dynamic' 'unsafe-inline' https://static.cloudflareinsights.com"
    )
    expect(csp).toContain(
      "script-src-elem 'self' 'nonce-test-nonce' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com"
    )
    expect(csp).not.toContain("https://primerariveradalos4ases.com/cdn-cgi/")
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
    expect(csp).toContain("media-src 'self' blob:;")
    expect(csp).toContain("font-src 'self'")
    expect(csp).not.toContain('fonts.googleapis.com')
    expect(csp).not.toContain('fonts.gstatic.com')
    expect(csp).toContain('https://vps24726.cubepath.net')
    expect(csp).toContain('wss://vps24726.cubepath.net')
    expect(csp).not.toContain('vps23830.cubepath.net')
    expect(csp).toContain('https://*.basemaps.cartocdn.com')
  })

  it('solo autoriza los orígenes de voz de la beta con el destino verificado', () => {
    process.env.MESA_BETA_TARGET = 'beta1-demo'
    process.env.LIVEKIT_URL = 'wss://voz.beta.example.org'
    process.env.MESA_BETA_LIVEKIT_URL = 'wss://voz.beta.example.org'
    const policy = () => buildContentSecurityPolicy({ nonce: 'test', isDevelopment: false })
    expect(policy()).toContain('wss://voz.beta.example.org')
    expect(policy()).toContain('https://voz.beta.example.org')
    expect(policy()).not.toContain('livekit.cloud')
    delete process.env.MESA_BETA_LIVEKIT_URL
    expect(policy()).not.toContain('voz.beta.example.org')
    expect(policy()).not.toContain('livekit.cloud')
  })

  it('allows Carto tile domain in img-src for MapLibre map tiles', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })
    expect(csp).toMatch(/img-src.*https:\/\/\*\.basemaps\.cartocdn\.com/)
  })

  it('allows Carto tile domain in connect-src for MapLibre tile requests', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })
    expect(csp).toMatch(/connect-src.*https:\/\/\*\.basemaps\.cartocdn\.com/)
  })

  it('allows Carto root domain for style.json fetches', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })
    expect(csp).toMatch(/connect-src.*https:\/\/basemaps\.cartocdn\.com/)
  })

  it('allows Vercel Speed Insights script and telemetry', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })

    expect(csp).toMatch(/script-src-elem.*https:\/\/va\.vercel-scripts\.com/)
    expect(csp).toMatch(/connect-src.*https:\/\/va\.vercel-scripts\.com/)
  })

  it('allows unsafe-eval only in development', () => {
    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: true,
    })

    expect(csp).toContain("'unsafe-eval'")
    expect(csp).not.toContain("https://primerariveradalos4ases.com/cdn-cgi/")
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
  })

  it('una compilación para el ensayo local solo autoriza el Supabase local', () => {
    process.env.MESA_BETA_TARGET = 'local'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    const csp = buildContentSecurityPolicy({ nonce: 'test-nonce', isDevelopment: false })
    expect(csp).toContain('http://127.0.0.1:54321')
    expect(csp).toContain('ws://127.0.0.1:54321')
    expect(csp).not.toContain('supabase.co')
  })

  it('allows local game, socket, and supabase origins only in development', () => {
    const prevSupabase = process.env.NEXT_PUBLIC_SUPABASE_URL
    process.env.GAME_SERVER_URL = 'http://127.0.0.1:2567'
    process.env.SOCKET_URL = 'http://127.0.0.1:2568'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'

    try {
      const devCsp = buildContentSecurityPolicy({
        nonce: 'test-nonce',
        isDevelopment: true,
      })
      expect(devCsp).toContain('http://127.0.0.1:2567')
      expect(devCsp).toContain('ws://127.0.0.1:2567')
      expect(devCsp).toContain('http://127.0.0.1:2568')
      expect(devCsp).toContain('ws://127.0.0.1:2568')
      expect(devCsp).toContain('http://127.0.0.1:54321')
      expect(devCsp).toContain('ws://127.0.0.1:54321')

      const prodCsp = buildContentSecurityPolicy({
        nonce: 'test-nonce',
        isDevelopment: false,
      })
      expect(prodCsp).not.toContain('http://127.0.0.1:54321')
      expect(prodCsp).toContain('https://bhwchdzfvhhhuxovrqio.supabase.co')
    } finally {
      if (prevSupabase === undefined) {
        delete process.env.NEXT_PUBLIC_SUPABASE_URL
      } else {
        process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabase
      }
    }
  })

  it('falls back to the default production origins when env URLs are invalid', () => {
    process.env.GAME_SERVER_URL = 'not-a-valid-url'
    process.env.SOCKET_URL = 'http://'

    const csp = buildContentSecurityPolicy({
      nonce: 'test-nonce',
      isDevelopment: false,
    })

    expect(csp).toContain('https://vps24726.cubepath.net')
    expect(csp).toContain('wss://vps24726.cubepath.net')
    expect(csp).not.toContain('not-a-valid-url')
  })

  it('keeps non-http websocket origins unchanged', () => {
    expect(toWebSocketOrigin('wss://socket.example.test')).toBe('wss://socket.example.test')
    expect(toWebSocketOrigin('ws://localhost:2568')).toBe('ws://localhost:2568')
  })
})
