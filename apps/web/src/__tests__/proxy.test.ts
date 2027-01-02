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

  it.each([['/', true], ['/dashboard', false], ['/login/player', false], ['/admin', false]] as const)(
    'limita el reproductor de YouTube a la portada (%s)', async (path, allowed) => {
      const response = await proxy(new NextRequest('https://primerariveradalos4ases.com' + path))
      const policy = response.headers.get('Content-Security-Policy')!
      const frames = policy.split('; ').find(rule => rule.startsWith('frame-src '))!
      expect(frames.includes('https://www.youtube-nocookie.com')).toBe(allowed)
      expect(policy.replace(frames, '')).not.toContain('youtube')
    },
  )

  it.each([
    ['GET', 'https://primerariveradalos4ases.com/jugar', 'https://primerariveradalos4ases.com/'],
    ['HEAD', 'https://www.primerariveradalos4ases.com/jugar?next=https://example.org', 'https://primerariveradalos4ases.com/'],
    ['GET', 'https://mesa-primera-web.vercel.app/jugar', 'https://primerariveradalos4ases.com/'],
    ['GET', 'http://localhost:3000/jugar?code=ejemplo', 'http://localhost:3000/'],
  ])('abre la portada de campaña desde el QR sin tocar la sesión (%s %s)', async (method, url, target) => {
    const response = await proxy(new NextRequest(url, { method }))
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(target)
    expect(response.headers.get('Content-Security-Policy')).toContain('script-src')
    expect(mockUpdateSession).not.toHaveBeenCalled()
  })

  it.each([['POST', '/jugar'], ['GET', '/jugar/privado'], ['GET', '/jugador']])(
    'conserva los controles de sesión fuera del QR (%s %s)', async (method, path) => {
      const request = new NextRequest('https://primerariveradalos4ases.com' + path, { method })
      await proxy(request)
      expect(mockUpdateSession).toHaveBeenCalledWith(request, expect.any(Headers))
    },
  )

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
