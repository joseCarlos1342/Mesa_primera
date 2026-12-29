/**
 * @jest-environment node
 */
import { NextRequest, NextResponse } from 'next/server'

import { updateSession } from '@/utils/supabase/middleware'
import { proxy } from '../proxy'

jest.mock('@/utils/supabase/middleware', () => ({
  updateSession: jest.fn(),
}))

const mockUpdateSession = updateSession as jest.MockedFunction<typeof updateSession>
const originalNodeEnv = process.env.NODE_ENV

function setNodeEnv(value: string | undefined) {
  Object.defineProperty(process.env, 'NODE_ENV', {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  })
}

describe('proxy', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    setNodeEnv('test')
    mockUpdateSession.mockResolvedValue(NextResponse.next())
  })

  afterAll(() => {
    setNodeEnv(originalNodeEnv)
  })

  it('redirects GET requests from redirect hosts while preserving path and query', async () => {
    const request = new NextRequest('http://www.primerariveradalos4ases.com/mesa/7?tab=chat')

    const response = await proxy(request)

    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(
      'https://primerariveradalos4ases.com/mesa/7?tab=chat',
    )
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src")
    expect(mockUpdateSession).not.toHaveBeenCalled()
  })

  it('redirects HEAD requests from redirect hosts without invoking session middleware', async () => {
    const response = await proxy(
      new NextRequest('https://mesa-primera-web.vercel.app/health', { method: 'HEAD' }),
    )

    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(
      'https://primerariveradalos4ases.com/health',
    )
    expect(mockUpdateSession).not.toHaveBeenCalled()
  })

  it('passes POST requests from redirect hosts to the session middleware', async () => {
    const request = new NextRequest('https://www.primerariveradalos4ases.com/api/livekit', {
      method: 'POST',
    })

    const response = await proxy(request)

    expect(response.status).toBe(200)
    expect(mockUpdateSession).toHaveBeenCalledTimes(1)
    expect(mockUpdateSession.mock.calls[0]?.[0]).toBe(request)
    const requestHeaders = mockUpdateSession.mock.calls[0]?.[1]
    expect(requestHeaders?.get('x-nonce')).toEqual(expect.any(String))
    expect(requestHeaders?.get('Content-Security-Policy')).toContain("script-src")
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src")
  })

  it('adds the generated nonce to the request headers and resulting CSP', async () => {
    const request = new NextRequest('https://primerariveradalos4ases.com/dashboard')

    const response = await proxy(request)

    const requestHeaders = mockUpdateSession.mock.calls[0]?.[1]
    const nonce = requestHeaders?.get('x-nonce')

    expect(nonce).toEqual(expect.any(String))
    expect(response.headers.get('Content-Security-Policy')).toContain(`'nonce-${nonce}'`)
  })

  it('passes unknown hosts to session middleware instead of redirecting them', async () => {
    const request = new NextRequest('https://staging.example.test/private')

    await proxy(request)

    expect(mockUpdateSession).toHaveBeenCalledWith(request, expect.any(Headers))
  })

  it('includes development CSP directives when running in development', async () => {
    setNodeEnv('development')

    const response = await proxy(
      new NextRequest('http://localhost:3000/dashboard'),
    )

    expect(response.headers.get('Content-Security-Policy')).toContain("'unsafe-eval'")
  })

  it('applies CSP to a response returned by session middleware', async () => {
    const sessionResponse = NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    mockUpdateSession.mockResolvedValueOnce(sessionResponse)

    const response = await proxy(
      new NextRequest('https://primerariveradalos4ases.com/private'),
    )

    expect(response.status).toBe(401)
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src")
  })
})

describe('QR permanente del club', () => {
  const env = process.env
  beforeEach(() => {
    process.env = { ...env }
    delete process.env.MESA_QR_DESTINO
    delete process.env.MESA_BETA_WEB_ORIGIN
    jest.clearAllMocks()
  })
  afterEach(() => { process.env = env })

  const abrir = (method = 'GET') => proxy(new NextRequest(
    'https://primerariveradalos4ases.com/jugar?next=https://otro.example', { method },
  ))

  it.each([undefined, 'espera', 'incorrecto', 'beta'])('muestra la invitación pública sin destino válido (%s)', async modo => {
    if (modo) process.env.MESA_QR_DESTINO = modo
    const res = await abrir()
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-next')).toBe('1')
    expect(res.headers.get('Content-Security-Policy')).toContain('script-src')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(mockUpdateSession).not.toHaveBeenCalled()
  })

  it.each(['http://beta.primerariveradalos4ases.com', 'https://beta.primerariveradalos4ases.com.otro.example',
    'https://otro.example@beta.primerariveradalos4ases.com', 'https://beta.primerariveradalos4ases.com/ruta',
    'https://primerariveradalos4ases.com', 'https://www.primerariveradalos4ases.com',
    'https://beta.primerariveradalos4ases.com:8443', 'https://beta.primerariveradalos4ases.com?next=/',
    'https://beta.primerariveradalos4ases.com#registro',
  ])('descarta un origen no dedicado o inseguro %s', async origin => {
    process.env.MESA_QR_DESTINO = 'beta'
    process.env.MESA_BETA_WEB_ORIGIN = origin
    expect((await abrir()).headers.get('location')).toBeNull()
  })

  it.each(['GET', 'HEAD'])('envía %s al registro de la beta sin copiar parámetros', async method => {
    process.env.MESA_QR_DESTINO = 'beta'
    process.env.MESA_BETA_WEB_ORIGIN = 'https://beta.primerariveradalos4ases.com'
    const res = await abrir(method)
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://beta.primerariveradalos4ases.com/register/player')
    expect(res.headers.get('cache-control')).toContain('no-store')
  })

  it('admite el subdominio numerado y descarta los parámetros del visitante', async () => {
    process.env.MESA_QR_DESTINO = 'beta'
    process.env.MESA_BETA_WEB_ORIGIN = 'https://beta1.primerariveradalos4ases.com'
    const res = await abrir()
    expect(res.headers.get('location')).toBe('https://beta1.primerariveradalos4ases.com/register/player')
    expect(mockUpdateSession).not.toHaveBeenCalled()
  })

  it('permite volver a la web oficial sin cambiar el video', async () => {
    process.env.MESA_QR_DESTINO = 'oficial'
    const res = await abrir()
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://primerariveradalos4ases.com/')
  })

  it('conserva la protección de las demás rutas y métodos', async () => {
    await abrir('POST')
    await proxy(new NextRequest('https://primerariveradalos4ases.com/jugar/privada'))
    expect(mockUpdateSession).toHaveBeenCalledTimes(2)
  })
})
