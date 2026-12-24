import { betaTargetError } from '@/lib/security/beta-target'

import { getPublicSupabaseEnv } from '@/utils/supabase/env'

describe('destino de Supabase inyectado en la página', () => {
  const original = process.env
  beforeEach(() => {
    process.env = { ...original }
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'publica-de-prueba'
  })
  afterEach(() => {
    process.env = original
    delete window.__MESA_PRIMERA_RUNTIME_ENV__
  })

  it('exige el mismo destino compilado incluso sin inyección de la página', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    expect(betaTargetError('http://localhost:54321')).toBe('Destino Supabase incompatible con Beta 1')
  })

  it('rechaza un proyecto distinto en el navegador', () => {
    window.__MESA_PRIMERA_RUNTIME_ENV__ = { NEXT_PUBLIC_SUPABASE_URL: 'https://otro.supabase.co' }
    expect(getPublicSupabaseEnv).toThrow('Destino Supabase incompatible con Beta 1')
  })

  it('rechaza el cambio entre la URL compilada y la página aunque ambas sean válidas', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
    window.__MESA_PRIMERA_RUNTIME_ENV__ = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://bhwchdzfvhhhuxovrqio.supabase.co',
    }
    expect(getPublicSupabaseEnv).toThrow('Destino Supabase incompatible con Beta 1')
  })

  it('permite el proyecto reservado sin exponer configuración privada', () => {
    const url = 'https://bhwchdzfvhhhuxovrqio.supabase.co'
    window.__MESA_PRIMERA_RUNTIME_ENV__ = { NEXT_PUBLIC_SUPABASE_URL: url }
    expect(getPublicSupabaseEnv().url).toBe(url)
  })
})
