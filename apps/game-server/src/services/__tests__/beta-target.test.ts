import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const demo = 'https://bhwchdzfvhhhuxovrqio.supabase.co'
const local = 'http://127.0.0.1:54321'
const { cargaApp, cargaColas } = vi.hoisted(() => ({ cargaApp: vi.fn(), cargaColas: vi.fn() }))
vi.mock('@colyseus/tools', () => ({ listen: () => { throw new Error('Arranque simulado') } }))
vi.mock('../../app.config', () => {
  cargaApp()
  return { default: {} }
})
vi.mock('../../workers', () => {
  cargaColas()
  return {}
})
vi.mock('../../cron/integrityCheck', () => ({}))
vi.mock('../../cron/antiCollusion', () => ({}))
vi.mock('../socket', () => ({}))
vi.mock('../CrashRecoveryService', () => ({ CrashRecoveryService: class {} }))
vi.mock('../CrashProcessHandlers', () => ({}))
vi.mock('../notification-dispatcher', () => ({}))
vi.mock('../ReplayFileService', () => ({}))

describe('destino del motor de Beta 1', () => {
  beforeEach(() => {
    vi.stubEnv('APP_URL', 'https://primerariveradalos4ases.com')
    vi.stubEnv('MESA_BETA_WEB_ORIGIN', 'https://primerariveradalos4ases.com')
    vi.stubEnv('INTERNAL_API_SECRET', 'a'.repeat(64))
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'b'.repeat(64))
    vi.stubEnv('REDIS_HOST', 'mesa-beta1-redis')
    vi.stubEnv('REDIS_PORT', '6380')
    vi.stubEnv('REDIS_PASSWORD', 'ensayo:/@')
    vi.stubEnv('REDIS_URL', 'redis://default:ensayo%3A%2F%40@mesa-beta1-redis:6380')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    vi.resetModules()
  })

  it.each([
    ['beta1-demo', demo, demo],
    ['beta1-demo', demo, undefined],
    ['local', local, undefined],
    [undefined, 'http://localhost:54321', undefined],
  ])('alcanza el arranque simulado con destino válido %#', async (target, url, secundaria) => {
    if (url === local || target === undefined) {
      vi.stubEnv('REDIS_HOST', '127.0.0.1')
      vi.stubEnv('REDIS_URL', 'redis://localhost:6380')
    }
    vi.stubEnv('MESA_BETA_TARGET', target)
    vi.stubEnv('SUPABASE_URL', url)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', secundaria)
    await expect(import('../../index')).rejects.toThrow('Arranque simulado')
  })

  it.each([
    [undefined, demo, undefined],
    ['real', demo, undefined],
    ['beta1-demo', undefined, demo],
    ['beta1-demo', local, undefined],
    ['beta1-demo', demo, local],
    ['beta1-demo', 'https://otro.supabase.co', undefined],
    ['beta1-demo', demo + '/ruta', undefined],
    ['local', 'http://localhost:54322', undefined],
    ['local', demo, undefined],
    [undefined, undefined, undefined],
  ])('impide la configuración cruzada %# antes de cargar salas o colas', async (target, url, secundaria) => {
    vi.stubEnv('MESA_BETA_TARGET', target)
    vi.stubEnv('SUPABASE_URL', url)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', secundaria)
    await expect(import('../../index')).rejects.toThrow('Destino Supabase incompatible con Beta 1')
    expect(cargaApp).not.toHaveBeenCalled()
    expect(cargaColas).not.toHaveBeenCalled()
  })

  it.each([
    ['mesa-beta1-redis', 'redis://localhost:6380'], ['localhost', 'redis://mesa-beta1-redis:6380'],
    ['127.0.0.1', 'redis://localhost:6380?host=otra'], ['127.0.0.1', 'incorrecto'],
  ])('impide enviar operaciones locales a una instancia externa %#', async (host, value) => {
    vi.stubEnv('MESA_BETA_TARGET', 'local')
    vi.stubEnv('SUPABASE_URL', local)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined)
    vi.stubEnv('REDIS_HOST', host)
    vi.stubEnv('REDIS_URL', value)
    await expect(import('../../index')).rejects.toThrow('Destino Redis incompatible con Beta 1')
    expect(cargaApp).not.toHaveBeenCalled()
    expect(cargaColas).not.toHaveBeenCalled()
  })

  it.each([
    { APP_URL: undefined },
    { MESA_BETA_WEB_ORIGIN: 'https://otra.example.org' },
    { APP_URL: 'https://beta.primerariveradalos4ases.com', MESA_BETA_WEB_ORIGIN: 'https://beta.primerariveradalos4ases.com' },
    { SUPABASE_SERVICE_ROLE_KEY: ' ' },
    { INTERNAL_API_SECRET: undefined },
    { INTERNAL_API_SECRET: 'b'.repeat(64) },
    { INTERNAL_API_SECRET: 'ensayo:/@' },
  ])('frena una publicación incompleta antes de sustituir el motor, incluso sin push %#', async cambio => {
    vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo')
    vi.stubEnv('SUPABASE_URL', demo)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined)
    for (const [key, value] of Object.entries(cambio)) vi.stubEnv(key, value)
    await expect(import('../../index')).rejects.toThrow(/Configuración del motor incompatible con Beta 1/)
    expect(cargaApp).not.toHaveBeenCalled()
    expect(cargaColas).not.toHaveBeenCalled()
  })

  it('admite la configuración completa verificada antes de iniciar las salas', async () => {
    const alert = 'https://canal.example.org/ensayo'
    const id = '0c6b753e-61ba-47f5-9c9b-fa44272b45af'
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined)
    for (const [key, value] of Object.entries({
      MESA_BETA_TARGET: 'beta1-demo', SUPABASE_URL: demo,
      OPS_ALERT_WEBHOOK_URL: alert, MESA_BETA_ALERT_WEBHOOK_SHA256: createHash('sha256').update(alert).digest('hex'),
      APP_URL: 'https://primerariveradalos4ases.com', MESA_BETA_WEB_ORIGIN: 'https://primerariveradalos4ases.com',
      MESA_BETA_ONESIGNAL_APP_ID: id, ONESIGNAL_APP_ID: id, NEXT_PUBLIC_ONESIGNAL_APP_ID: id, ONESIGNAL_REST_API_KEY: 'test',
      MESA_BETA_LIVEKIT_URL: 'wss://voz.beta.example.org', LIVEKIT_URL: 'wss://voz.beta.example.org',
      LIVEKIT_API_KEY: 'test', LIVEKIT_API_SECRET: 'test',
    })) vi.stubEnv(key, value)
    await expect(import('../../index')).rejects.toThrow('Arranque simulado')
  })

  it.each([
    { OPS_ALERT_WEBHOOK_URL: 'https://ajeno.example.org/hook' },
    { ONESIGNAL_APP_ID: 'ajena' },
    { LIVEKIT_API_KEY: 'prueba' },
    ...['ws://voz.example.org', 'wss://voz.example.org/ruta', 'wss://mesaprimera-59x1pueh.livekit.cloud',
      'wss://localhost', 'wss://voz.example.org?test'].map(url => ({
      LIVEKIT_URL: url, MESA_BETA_LIVEKIT_URL: url, LIVEKIT_API_KEY: 'prueba', LIVEKIT_API_SECRET: 'prueba',
    })),
  ])('rechaza integraciones incompletas o compartidas en el ensayo sin red %#', async config => {
    vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo')
    vi.stubEnv('SUPABASE_URL', demo)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined)
    for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value)
    await expect(import('../../index')).rejects.toThrow(/incompatible con Beta 1/)
    expect(cargaApp).not.toHaveBeenCalled()
    expect(cargaColas).not.toHaveBeenCalled()
  })

  it.each([
    ['REDIS_HOST', 'mesa-redis'], ['REDIS_PORT', '6379'], ['REDIS_PASSWORD', ''],
    ['REDIS_URL', undefined], ['REDIS_URL', 'redis://default:ensayo%3A%2F%40@mesa-redis:6380'],
    ['REDIS_URL', 'redis://default:otra@mesa-beta1-redis:6380'],
    ['REDIS_URL', 'redis://default:ensayo%3A%2F%40@mesa-beta1-redis:6380/1'],
    ['REDIS_URL', 'redis://default:ensayo%3A%2F%40@mesa-beta1-redis:6380?db=1'],
  ])('rechaza un Redis distinto o ambiguo antes de conectar %#', async (name, value) => {
    vi.stubEnv('MESA_BETA_TARGET', 'beta1-demo')
    vi.stubEnv('SUPABASE_URL', demo)
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', undefined)
    vi.stubEnv(name, value)
    await expect(import('../../index')).rejects.toThrow(/^Destino Redis incompatible con Beta 1$/)
    expect(cargaApp).not.toHaveBeenCalled()
    expect(cargaColas).not.toHaveBeenCalled()
  })
})
