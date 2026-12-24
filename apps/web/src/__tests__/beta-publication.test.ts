/** @jest-environment node */
import fs from 'node:fs'
import path from 'node:path'
import { register } from '@/instrumentation'
import { BETA_SUPABASE_ORIGIN } from '@/lib/security/beta-target'
import { defaultGameServerOrigin } from '@/lib/security/csp'

jest.mock('@ducanh2912/next-pwa', () => () => (config: unknown) => config)

const motor = 'https://motor-beta.primerariveradalos4ases.com'
const endpoints = ['GAME_SERVER_URL', 'SOCKET_URL', 'NEXT_PUBLIC_GAME_SERVER_URL', 'NEXT_PUBLIC_SOCKET_URL']
const web = path.resolve(__dirname, '../..')

function cargarConfiguracion() {
  jest.isolateModules(() => {
    jest.requireActual('../../next.config')
  })
}

describe('publicación web exclusiva de Beta 1', () => {
  const original = process.env
  beforeEach(() => {
    process.env = {
      NODE_ENV: 'production',
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_GIT_COMMIT_REF: 'beta1-demo',
      VERCEL_PROJECT_ID: 'prj_demo',
      MESA_BETA_VERCEL_PROJECT_ID: 'prj_demo',
      MESA_BETA_TARGET: 'beta1-demo',
      NEXT_PUBLIC_SUPABASE_URL: BETA_SUPABASE_ORIGIN,
      MESA_BETA_GAME_ORIGIN: motor,
      APP_URL: 'https://primerariveradalos4ases.com',
      MESA_BETA_WEB_ORIGIN: 'https://primerariveradalos4ases.com',
      MESA_BETA_REDIS_ORIGIN: 'https://redis-beta1.primerariveradalos4ases.com',
      MESA_BETA_REDIS_KEY: 'a'.repeat(64),
      MESA_BETA_ACCESS_ID: 'cliente.access',
      MESA_BETA_ACCESS_SECRET: 's'.repeat(64),
    }
    for (const key of endpoints) process.env[key] = motor
  })
  afterEach(() => { process.env = original })

  it('rehúsa una compilación con destino diferente al de ejecución', () => {
    let reads = 0
    Object.defineProperty(process.env, 'NEXT_PUBLIC_SUPABASE_URL', {
      configurable: true,
      get: () => ++reads === 1 ? BETA_SUPABASE_ORIGIN : 'http://localhost:54321',
    })
    expect(register).toThrow('El destino Supabase cambió desde la compilación de Beta 1')
  })

  it('no mezcla la configuración local con un origen Redis externo', () => {
    process.env = {
      NODE_ENV: 'production', MESA_BETA_TARGET: 'local', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
      MESA_BETA_REDIS_ORIGIN: 'https://redis.test',
    }
    expect(register).toThrow('Destino Redis incompatible con Beta 1')
  })

  it('desactiva la publicación Git automática y separa la caché de compilación por destino', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(web, 'vercel.json'), 'utf8'))
    expect(vercel.git.deploymentEnabled).toBe(false)
    const turbo = JSON.parse(fs.readFileSync(path.resolve(web, '../../turbo.json'), 'utf8'))
    expect(turbo.tasks.build.env).toEqual(expect.arrayContaining(Object.keys(process.env)))
  })

  it('mantiene los mapas del código fuente fuera de los archivos públicos', () => {
    expect(jest.requireActual('../../next.config').default.productionBrowserSourceMaps).toBe(false)
  })

  it('la cabecera de origen de la web corresponde a la demo', async () => {
    const config = jest.requireActual('../../next.config').default
    const [general] = await config.headers()
    expect(general.headers).toContainEqual({ key: 'Access-Control-Allow-Origin', value: 'https://primerariveradalos4ases.com' })
  })

  it('permite la beta con rama, proyecto, Supabase y motor verificados', () => {
    expect(cargarConfiguracion).not.toThrow()
    expect(register).not.toThrow()
  })

  const integraciones = {
    MESA_BETA_ONESIGNAL_APP_ID: 'c5e160be-6676-421a-9424-7a6943a55db7',
    NEXT_PUBLIC_ONESIGNAL_APP_ID: 'c5e160be-6676-421a-9424-7a6943a55db7',
    MESA_BETA_LIVEKIT_URL: 'wss://voz.beta.example.org',
    LIVEKIT_URL: 'wss://voz.beta.example.org',
    LIVEKIT_API_KEY: 'test', LIVEKIT_API_SECRET: 'test',
  }

  it('admite integraciones exclusivas de la demo y las incluye en la clave de caché', () => {
    Object.assign(process.env, integraciones)
    const turbo = JSON.parse(fs.readFileSync(path.resolve(web, '../../turbo.json'), 'utf8'))
    expect(turbo.tasks.build.env).toEqual(expect.arrayContaining(Object.keys(integraciones)))
    expect(cargarConfiguracion).not.toThrow()
    expect(register).not.toThrow()
  })

  it.each([
    ['APP_URL', 'https://otra.example.org'], ['MESA_BETA_WEB_ORIGIN', ''],
    ['MESA_BETA_REDIS_ORIGIN', ''], ['MESA_BETA_REDIS_KEY', 'corta'],
    ['MESA_BETA_ACCESS_ID', ''], ['MESA_BETA_ACCESS_SECRET', ''],
    ['MESA_BETA_REDIS_ORIGIN', 'http://redis-beta1.example.org'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://redis-beta1.primerariveradalos4ases.com/otra'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://primerariveradalos4ases.com'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://redis-beta1.otra.example.com'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://redis-beta1.primerariveradalos4ases.com:1234'],
    ['REDIS_PASSWORD', 'incompatible'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://game.primerariveradalos4ases.com'],
    ['MESA_BETA_REDIS_ORIGIN', 'https://redis-beta1.primerariveradalos4ases.com@ajeno.example.org'],
    ['REDIS_URL', 'rediss://default:prueba@redis.beta.example.org:6380'],
    ['REDIS_URL', 'redis://default:prueba@redis.beta.example.org:6380'],
    ['REDIS_URL', 'rediss://default:prueba@redis.estable.example.org:6380'],
    ['REDIS_URL', 'rediss://default:prueba@redis.beta.example.org:6380/1'],
    ['REDIS_URL', 'rediss://default:prueba@redis.beta.example.org:6380?db=1'],
    ['REDIS_URL', 'rediss://redis.beta.example.org:6380'],
    ['MESA_BETA_ONESIGNAL_APP_ID', ''], ['NEXT_PUBLIC_ONESIGNAL_APP_ID', 'otra'],
    ['MESA_BETA_LIVEKIT_URL', ''], ['LIVEKIT_API_SECRET', ''], ['LIVEKIT_URL', 'wss://otra.example.org'],
  ])('impide mezclar servicios al cambiar %s, caso %#', (key, value) => {
    Object.assign(process.env, integraciones, { [key]: value })
    expect(cargarConfiguracion).toThrow(/incompatible con Beta 1/)
    expect(register).toThrow(/incompatible con Beta 1/)
  })

  it.each([
    ['APP_URL', 'MESA_BETA_WEB_ORIGIN', 'https://beta.primerariveradalos4ases.com'],
    ['APP_URL', 'MESA_BETA_WEB_ORIGIN', 'https://www.primerariveradalos4ases.com'],
    ['APP_URL', 'MESA_BETA_WEB_ORIGIN', 'https://mesa-primera-web.vercel.app'],
    ['NEXT_PUBLIC_ONESIGNAL_APP_ID', 'MESA_BETA_ONESIGNAL_APP_ID', '0c6b753e-61ba-47f5-9c9b-fa44272b45af'],
    ['LIVEKIT_URL', 'MESA_BETA_LIVEKIT_URL', 'wss://mesaprimera-59x1pueh.livekit.cloud'],
    ['LIVEKIT_URL', 'MESA_BETA_LIVEKIT_URL', 'wss://voz.example.org/path'],
    ['LIVEKIT_URL', 'MESA_BETA_LIVEKIT_URL', 'ws://voz.example.org'],
  ])('rechaza incluso dos copias del destino incorrecto %#', (key, expected, value) => {
    Object.assign(process.env, integraciones, { [key]: value, [expected]: value })
    expect(cargarConfiguracion).toThrow(/incompatible con Beta 1/)
    expect(register).toThrow(/incompatible con Beta 1/)
  })

  it('impide compilar con una app de push en local', () => {
    process.env = { NODE_ENV: 'production', MESA_BETA_TARGET: 'local', NEXT_PUBLIC_ONESIGNAL_APP_ID: integraciones.NEXT_PUBLIC_ONESIGNAL_APP_ID }
    expect(cargarConfiguracion).toThrow(/incompatible con Beta 1/)
  })

  it.each(['redis://ajeno.example.org:6380', 'redis://localhost:6380?host=otra', 'inválido'])(
    'impide mezclar una web local con un Redis externo %#', url => {
      process.env = { NODE_ENV: 'production', MESA_BETA_TARGET: 'local',
        NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321', REDIS_URL: url }
      expect(cargarConfiguracion).toThrow('Destino Redis incompatible con Beta 1')
      expect(register).toThrow('Destino Redis incompatible con Beta 1')
    },
  )

  it('conserva la compilación aislada en CI sin identidad Vercel', () => {
    process.env = { NODE_ENV: 'production', MESA_BETA_TARGET: 'local', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321' }
    expect(cargarConfiguracion).not.toThrow()
    expect(register).not.toThrow()
    process.env.REDIS_URL = 'redis://localhost:6380'
    expect(register).not.toThrow()
  })

  it.each([
    ['VERCEL', '0'],
    ['VERCEL_ENV', 'preview'],
    ['VERCEL_GIT_COMMIT_REF', 'dev'],
    ['VERCEL_GIT_COMMIT_REF', 'main'],
    ['VERCEL_GIT_COMMIT_REF', 'Beta1-demo'],
    ['VERCEL_PROJECT_ID', 'prj_estable'],
    ['MESA_BETA_VERCEL_PROJECT_ID', ''],
    ['MESA_BETA_TARGET', 'local'],
    ['NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321'],
    ['SUPABASE_URL', 'https://otro.example.org'],
    ...endpoints.map(key => [key, 'https://otro.example.org']),
  ])('rechaza un cambio de %s al compilar y al arrancar', (key, value) => {
    process.env[key] = value
    expect(cargarConfiguracion).toThrow(/Beta 1/)
    expect(register).toThrow(/Beta 1/)
  })

  it.each(['VERCEL', 'VERCEL_ENV', 'VERCEL_GIT_COMMIT_REF', 'VERCEL_PROJECT_ID', 'MESA_BETA_VERCEL_PROJECT_ID',
    'MESA_BETA_GAME_ORIGIN', ...endpoints])('rechaza la publicación sin %s', key => {
    delete process.env[key]
    expect(cargarConfiguracion).toThrow(/Beta 1/)
    expect(register).toThrow(/Beta 1/)
  })

  it('rechaza un destino de nube sin metadatos de publicación', () => {
    process.env = { NODE_ENV: 'production', MESA_BETA_TARGET: 'beta1-demo', NEXT_PUBLIC_SUPABASE_URL: BETA_SUPABASE_ORIGIN }
    expect(cargarConfiguracion).toThrow(/Beta 1/)
    expect(register).toThrow(/Beta 1/)
  })

  it.each([
    'https://game.primerariveradalos4ases.com', defaultGameServerOrigin,
    'https://motor-beta.otra.example.org', 'https://primerariveradalos4ases.com',
    'https://game.primerariveradalos4ases.com.', 'https://localhost', 'https://127.0.0.1',
    'http://beta.example.org', 'inválido', motor + '/', motor + '/sala', motor + '?test=1',
    'https://prueba@motor-beta.example.org',
  ])('rechaza un motor compartido o inválido sin registrar la URL %s', origin => {
    for (const key of [...endpoints, 'MESA_BETA_GAME_ORIGIN']) process.env[key] = origin
    expect(cargarConfiguracion).toThrow(/^Destino del motor incompatible con Beta 1$/)
    expect(register).toThrow(/^Destino del motor incompatible con Beta 1$/)
  })
})
