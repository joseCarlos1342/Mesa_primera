import { render } from '@testing-library/react'
import { DocumentScripts } from '../document-scripts'
import { headers } from 'next/headers'
import { renderToStaticMarkup } from 'react-dom/server'
import RootLayout from '../layout'
import { buildContentSecurityPolicy } from '@/lib/security/csp'

jest.mock('next/headers', () => ({ headers: jest.fn() }))
jest.mock('@/components/VercelAnalytics', () => ({ VercelAnalytics: () => null }))
jest.mock('@/components/ClientErrorSuppressor', () => ({ ClientErrorSuppressor: () => null }))
jest.mock('@/components/PWAIconUpdateNotice', () => ({ PWAIconUpdateNotice: () => null }))

const publicConfig = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://public.example',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publicable',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anónima',
  NEXT_PUBLIC_GAME_SERVER_URL: 'https://mesa.example',
  NEXT_PUBLIC_SOCKET_URL: 'https://chat.example',
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'sitio',
  NEXT_PUBLIC_ONESIGNAL_APP_ID: 'aplicación',
}
const fallbackConfig = {
  SUPABASE_URL: 'https://fallback.example',
  SUPABASE_PUBLISHABLE_KEY: 'publicable anterior',
  SUPABASE_ANON_KEY: 'anónima anterior',
  GAME_SERVER_URL: 'https://fallback-mesa.example',
  SOCKET_URL: 'https://fallback-chat.example',
}

async function renderDocument(env: Record<string, string>, nonce?: string) {
  jest.replaceProperty(process, 'env', { NODE_ENV: 'test', ...env })
  jest.mocked(headers).mockResolvedValue(new Headers(nonce ? { 'x-nonce': nonce } : {}))
  const markup = renderToStaticMarkup(await RootLayout({ children: <main>Inicio</main> }))
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const script = doc.head.querySelector('script:not([type])')?.textContent ?? ''
  const assignment = /^window\.__MESA_PRIMERA_RUNTIME_ENV__=(.*);$/.exec(script)
  if (!assignment) throw new Error('Falta la configuración pública en la respuesta')
  return { doc, runtime: JSON.parse(assignment[1]) as Record<string, string>, markup }
}

describe('Documento HTML inicial', () => {
  afterEach(() => jest.restoreAllMocks())

  it('prioriza las claves públicas de Supabase, mantiene el nonce y no incluye datos privados ni rompe el script', async () => {
    const config = { ...publicConfig, NEXT_PUBLIC_ONESIGNAL_APP_ID: 'antes</script>después' }
    const { doc, markup, runtime } = await renderDocument({
      ...config, ...fallbackConfig,
      SUPABASE_SERVICE_ROLE_KEY: 'privado-solo-servidor',
      TURNSTILE_SECRET_KEY: 'privado-solo-servidor',
    }, 'nonce-de-la-peticion')
    expect(doc.documentElement.lang).toBe('es')
    expect(doc.querySelector('main')?.textContent).toBe('Inicio')
    expect(markup).not.toContain('privado-solo-servidor')
    expect(runtime).toEqual({ ...config, NEXT_PUBLIC_GAME_SERVER_URL: fallbackConfig.GAME_SERVER_URL })
    for (const script of doc.scripts) expect(script.nonce).toBe('nonce-de-la-peticion')
    const schemas = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'), script =>
      JSON.parse(script.textContent ?? '')['@type'])
    expect(schemas).toEqual(expect.arrayContaining(['WebSite', 'Organization', 'WebApplication', 'FAQPage']))
  })

  it.each([
    ['https://actual.example/mesa', 'https://actual.example/mesa'],
    ['   ', 'https://compilado.example'],
  ])('entrega el mismo motor que autoriza la CSP con GAME_SERVER_URL=%j', async (server, expected) => {
    const { runtime } = await renderDocument({
      GAME_SERVER_URL: server,
      NEXT_PUBLIC_GAME_SERVER_URL: 'https://compilado.example',
      SOCKET_URL: 'https://avisos.example',
    })
    const policy = buildContentSecurityPolicy({ nonce: 'prueba', isDevelopment: false })
    const connections = policy.split(';').find(rule => rule.trim().startsWith('connect-src '))?.trim().split(/\s+/)
    const origin = new URL(expected).origin
    expect(runtime.NEXT_PUBLIC_GAME_SERVER_URL).toBe(expected)
    expect(connections).toEqual(expect.arrayContaining([origin, origin.replace('https:', 'wss:'), 'wss://avisos.example']))
    if (server.trim()) {
      expect(connections).not.toContain('https://compilado.example')
      expect(connections).not.toContain('wss://compilado.example')
    }
  })

  it.each(['https://interno@motor.example/mesa', 'https://motor.example/mesa?dato=solo-servidor'])(
    'omite la dirección del motor si contiene datos privados (%s)',
    async server => {
      const { markup, runtime } = await renderDocument({
        GAME_SERVER_URL: server,
        NEXT_PUBLIC_GAME_SERVER_URL: 'https://publico.example',
      })
      expect(runtime.NEXT_PUBLIC_GAME_SERVER_URL).toBe('https://publico.example')
      expect(markup).not.toContain('motor.example')
      expect(markup).not.toContain('solo-servidor')
    },
  )

  it('omite la dirección privada si tampoco existe un destino público de respaldo', async () => {
    const { markup, runtime } = await renderDocument({
      GAME_SERVER_URL: 'https://motor.example/mesa?dato=solo-servidor',
    })
    expect(runtime.NEXT_PUBLIC_GAME_SERVER_URL).toBe('')
    expect(markup).not.toContain('solo-servidor')
  })

  it('acepta los nombres anteriores si faltan los públicos y omite un nonce ausente', async () => {
    const { doc, runtime } = await renderDocument(fallbackConfig)
    expect(doc.querySelector('script[nonce]')).toBeNull()
    expect(runtime).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: fallbackConfig.SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: fallbackConfig.SUPABASE_PUBLISHABLE_KEY,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: fallbackConfig.SUPABASE_ANON_KEY,
      NEXT_PUBLIC_GAME_SERVER_URL: fallbackConfig.GAME_SERVER_URL,
      NEXT_PUBLIC_SOCKET_URL: fallbackConfig.SOCKET_URL,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '',
      NEXT_PUBLIC_ONESIGNAL_APP_ID: '',
    })
  })

  it('sin configuración entrega todas las claves públicas vacías', async () => {
    const { runtime } = await renderDocument({})
    expect(runtime).toEqual(Object.fromEntries(Object.keys(publicConfig).map(key => [key, ''])))
  })
})

describe('Configuración pública ante el montaje de un documento', () => {
  const previous = window.__MESA_PRIMERA_RUNTIME_ENV__
  afterEach(() => {
    if (previous) window.__MESA_PRIMERA_RUNTIME_ENV__ = previous
    else delete window.__MESA_PRIMERA_RUNTIME_ENV__
  })

  it('en un 404 sin HTML inicial instala la configuración sin insertar scripts inertes', () => {
    delete window.__MESA_PRIMERA_RUNTIME_ENV__
    const { container } = render(
      <DocumentScripts config={publicConfig}><script nonce="prueba" /></DocumentScripts>,
    )
    expect(window.__MESA_PRIMERA_RUNTIME_ENV__).toEqual(publicConfig)
    expect(container.querySelector('script')).toBeNull()
  })

  it('al hidratar conserva los scripts del servidor sin sustituir la configuración ya instalada', () => {
    window.__MESA_PRIMERA_RUNTIME_ENV__ = publicConfig
    const scripts = (
      <DocumentScripts config={{ ...publicConfig }}>
        <script nonce="peticion" type="application/ld+json">{'{"@type":"WebSite"}'}</script>
      </DocumentScripts>
    )
    const container = document.createElement('div')
    container.innerHTML = renderToStaticMarkup(scripts)
    const initial = container.querySelector('script')
    expect(initial?.nonce).toBe('peticion')
    const view = render(scripts, { container, hydrate: true })
    view.rerender(scripts)
    expect(container.querySelector('script')).toBe(initial)
    expect(window.__MESA_PRIMERA_RUNTIME_ENV__).toBe(publicConfig)
  })
})
