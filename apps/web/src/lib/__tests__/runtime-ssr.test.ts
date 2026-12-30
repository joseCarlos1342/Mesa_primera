/** @jest-environment node */
import { detectBrowserEnvironment } from '../browser-requirements'
import { getPublicTurnstileSiteKey } from '../security/turnstile-env'

describe('entornos de ejecución de la mesa', () => {
  const env = process.env
  beforeEach(() => {
    process.env = { ...env }
    delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    delete process.env.GAME_SERVER_URL
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
    jest.resetModules()
  })

  afterEach(() => {
    process.env = env
    jest.dontMock('@colyseus/sdk')
  })

  it('sin DOM ni navegador no declara capacidades de voz ni claves públicas', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    try {
      Reflect.deleteProperty(globalThis, 'navigator')
      expect(detectBrowserEnvironment()).toMatchObject({
        isSecureContext: false, userAgent: '', standalone: false, hasStorage: false,
        hasGetUserMedia: false, hasAudioContext: false, isIOS: false,
      })
      expect(getPublicTurnstileSiteKey()).toBe('')
    } finally {
      if (previous) Object.defineProperty(globalThis, 'navigator', previous)
    }
  })

  it.each([
    [undefined, 'http://127.0.0.1:2567'],
    ['https://mesa.test', 'https://mesa.test'],
  ])('resuelve el destino de servidor sin window (%s)', async (server, expected) => {
    if (server) process.env.GAME_SERVER_URL = server
    const Client = jest.fn()
    jest.doMock('@colyseus/sdk', () => ({ Client }))
    await import('../colyseus')
    expect(Client).toHaveBeenCalledWith(expected)
  })

  it('usa el motor del servidor al renderizar con una dirección pública anterior', async () => {
    process.env.GAME_SERVER_URL = 'https://actual.example'
    process.env.NEXT_PUBLIC_GAME_SERVER_URL = 'https://anterior.example'
    const Client = jest.fn()
    jest.doMock('@colyseus/sdk', () => ({ Client }))
    await import('../colyseus')
    expect(Client).toHaveBeenCalledWith('https://actual.example')
  })
})

it('resuelve localhost en HTTP mediante la interfaz de bucle local', async () => {
  const env = process.env
  const Client = jest.fn()
  try {
    jest.resetModules()
    jest.doMock('@colyseus/sdk', () => ({ Client }))
    process.env = { ...env }
    delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    Object.defineProperty(globalThis, 'window', {
      configurable: true, value: { location: { protocol: 'http:', hostname: 'localhost' } },
    })
    await import('../colyseus')
    expect(Client).toHaveBeenCalledWith('http://127.0.0.1:2567')
  } finally {
    process.env = env
    Reflect.deleteProperty(globalThis, 'window')
    jest.dontMock('@colyseus/sdk')
  }
})
