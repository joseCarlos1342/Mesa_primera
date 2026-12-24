/**
 * @jest-environment node
 */
import { register } from '@/instrumentation'
import {
  getPublicSupabaseEnv,
  getAdminSupabaseEnv,
  getSupabaseEnvErrorMessage,
} from '../env'

const PUBLIC_ENV_NAMES = [
  'SUPABASE_URL',
  'MESA_BETA_TARGET',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
] as const

const SECRET_ENV_NAMES = ['SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY'] as const

function clearEnv() {
  for (const name of [...PUBLIC_ENV_NAMES, ...SECRET_ENV_NAMES]) {
    delete process.env[name]
  }
}

describe('supabase env resolver', () => {
  beforeEach(() => {
    clearEnv()
  })

  afterAll(() => {
    clearEnv()
  })

  it('detecta una hidratación sin script y solo considera completa la configuración presente', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
    try {
      expect(getSupabaseEnvErrorMessage()).toContain('NEXT_PUBLIC_SUPABASE_URL')
      expect(getSupabaseEnvErrorMessage()).toContain('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'cliente-local'
      expect(getSupabaseEnvErrorMessage()).toBeNull()
      expect(getSupabaseEnvErrorMessage(true)).toContain('SUPABASE_SECRET_KEY')
      process.env.SUPABASE_SECRET_KEY = 'servidor-local'
      expect(getSupabaseEnvErrorMessage(true)).toBeNull()
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  it('solo acepta configuración pública del navegador y conserva la recibida del servidor', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const runtime = {
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'publica-del-panel',
      SUPABASE_SERVICE_ROLE_KEY: 'valor-ignorado',
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true, value: { __MESA_PRIMERA_RUNTIME_ENV__: runtime },
    })
    try {
      expect(getPublicSupabaseEnv()).toEqual({ url: runtime.NEXT_PUBLIC_SUPABASE_URL, anonKey: 'publica-del-panel' })
      expect(() => getAdminSupabaseEnv()).toThrow()
      runtime.NEXT_PUBLIC_SUPABASE_ANON_KEY = ''
      expect(() => getPublicSupabaseEnv()).toThrow()
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  it('resuelve las claves nuevas (publishable/secret) cuando estan presentes', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_new'
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_new'

    expect(getPublicSupabaseEnv()).toEqual({
      url: 'http://127.0.0.1:54321',
      anonKey: 'sb_publishable_new',
    })

    expect(getAdminSupabaseEnv()).toEqual({
      url: 'http://127.0.0.1:54321',
      anonKey: 'sb_publishable_new',
      serviceRoleKey: 'sb_secret_new',
    })
  })

  it('cae a los nombres legacy si la clave nueva no existe', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'legacy_anon'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'legacy_service'

    expect(getPublicSupabaseEnv().anonKey).toBe('legacy_anon')
    expect(getAdminSupabaseEnv().serviceRoleKey).toBe('legacy_service')
  })

  it('prefiere la clave nueva cuando ambas conviven', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321'
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'new_key'
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'legacy_key'
    process.env.SUPABASE_SECRET_KEY = 'new_secret'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'legacy_secret'

    expect(getPublicSupabaseEnv().anonKey).toBe('new_key')
    expect(getAdminSupabaseEnv().serviceRoleKey).toBe('new_secret')
  })

  it('reporta las variables faltantes con el nombre preferido nuevo', () => {
    const msg = getSupabaseEnvErrorMessage(true)
    expect(msg).toContain('NEXT_PUBLIC_SUPABASE_URL')
    expect(msg).toContain('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY')
    expect(msg).toContain('SUPABASE_SECRET_KEY')
  })

  it('lanza si falta la URL o la clave publica', () => {
    expect(() => getPublicSupabaseEnv()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/)
  })
})

describe('destino Supabase de Beta 1', () => {
  const demo = 'https://bhwchdzfvhhhuxovrqio.supabase.co'
  beforeEach(() => {
    clearEnv()
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'publica-de-prueba'
    process.env.SUPABASE_SECRET_KEY = 'privada-de-prueba'
    process.env.MESA_BETA_TARGET = 'beta1-demo'
    process.env.NEXT_PUBLIC_SUPABASE_URL = demo
  })
  afterEach(clearEnv)

  it('acepta el proyecto reservado pero exige confirmar la publicación al arrancar', () => {
    process.env.SUPABASE_URL = demo
    expect(register).toThrow('Publicación web incompatible con Beta 1')
    expect(getAdminSupabaseEnv().url).toBe(demo)
    expect(getSupabaseEnvErrorMessage(true)).toBeNull()
  })

  it('exige la URL pública al arrancar aunque se configure la privada', () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL
    process.env.SUPABASE_URL = demo
    expect(register).toThrow('Destino Supabase incompatible con Beta 1')
  })

  it('admite el destino local explícito del ensayo', () => {
    process.env.MESA_BETA_TARGET = 'local'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
    expect(register).not.toThrow()
  })

  it.each([
    ['sin activar', undefined, demo, undefined],
    ['modo desconocido', 'real', demo, undefined],
    ['proyecto diferente', 'beta1-demo', 'https://otro.supabase.co', undefined],
    ['URL privada distinta', 'beta1-demo', demo, 'https://otro.supabase.co'],
    ['mezcla con local', 'beta1-demo', 'http://localhost:54321', undefined],
    ['dominio parecido', 'beta1-demo', demo + '.example.org', undefined],
    ['parámetros', 'beta1-demo', demo + '?dato=privado', undefined],
    ['local en puerto incorrecto', 'local', 'http://localhost:54322', undefined],
  ])('bloquea %s antes de crear clientes', (_, target, url, server) => {
    if (target === undefined) delete process.env.MESA_BETA_TARGET
    else process.env.MESA_BETA_TARGET = target
    process.env.NEXT_PUBLIC_SUPABASE_URL = url
    if (server) process.env.SUPABASE_URL = server
    expect(register).toThrow('Destino Supabase incompatible con Beta 1')
    expect(getPublicSupabaseEnv).toThrow('Destino Supabase incompatible con Beta 1')
    expect(getAdminSupabaseEnv).toThrow('Destino Supabase incompatible con Beta 1')
    expect(getSupabaseEnvErrorMessage()).toBe('Destino Supabase incompatible con Beta 1')
  })
})
