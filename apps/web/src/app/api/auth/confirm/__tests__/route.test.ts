/**
 * @jest-environment node
 */
import { createClient } from '@/utils/supabase/server'
import { GET } from '../route'

const verifyOtp = jest.fn()

jest.mock('@/utils/supabase/server', () => ({
  createClient: jest.fn(async () => ({
    auth: { verifyOtp },
  })),
}))

function makeRequest(url: string) {
  const nextUrl = new URL(url)
  return {
    nextUrl: Object.assign(nextUrl, {
      clone: () => new URL(nextUrl.toString()),
    }),
  } as any
}

describe('GET /api/auth/confirm', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    verifyOtp.mockResolvedValue({ error: null })
  })

  it('verifica el token y redirige al path next sanitizado', async () => {
    const response = await GET(
      makeRequest('https://mesa.test/api/auth/confirm?token_hash=abc&type=recovery&next=/admin/security')
    )

    expect(createClient).toHaveBeenCalled()
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'abc', type: 'recovery' })
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('/admin/security')
  })

  it('conserva el origen de la cookie aunque Next normalice la IP local', async () => {
    const response = await GET(makeRequest('http://localhost:3000/api/auth/confirm?token_hash=abc&type=recovery&next=/login/admin/password'))
    const destination = new URL(response.headers.get('location') ?? '', 'http://127.0.0.1:3000')
    expect(destination.href).toBe('http://127.0.0.1:3000/login/admin/password')
  })

  it('conserva el cambio de correo de admin sin propagar el token o parámetros ajenos', async () => {
    const response = await GET(makeRequest('https://mesa.test/api/auth/confirm?token_hash=abc&type=email_change&next=/admin/security&secret=foo'))
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'abc', type: 'email_change' })
    expect(response.headers.get('location')).toBe('/admin/security')
  })

  it('evita open redirects cuando next no es relativo', async () => {
    const response = await GET(
      makeRequest('https://mesa.test/api/auth/confirm?token_hash=abc&type=recovery&next=https://evil.test')
    )

    expect(response.headers.get('location')).toBe('/login/admin')
  })

  it('no permite usar la confirmación de administrador con otros tipos de enlace', async () => {
    const response = await GET(makeRequest('https://mesa.test/api/auth/confirm?token_hash=private&type=magiclink&next=/dashboard&phone=123'))
    expect(createClient).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe('/login/admin/recovery?error=invalid_or_expired_link')
  })

  it('redirige a recovery con error si faltan parametros', async () => {
    const response = await GET(makeRequest('https://mesa.test/api/auth/confirm?token_hash=abc'))

    expect(createClient).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toBe(
      '/login/admin/recovery?error=invalid_or_expired_link'
    )
  })

  it('redirige a recovery con error si Supabase rechaza el token', async () => {
    verifyOtp.mockResolvedValueOnce({ error: { message: 'expired' } })

    const response = await GET(
      makeRequest('https://mesa.test/api/auth/confirm?token_hash=abc&type=recovery&next=/admin')
    )

    expect(response.headers.get('location')).toBe(
      '/login/admin/recovery?error=invalid_or_expired_link'
    )
  })
})
