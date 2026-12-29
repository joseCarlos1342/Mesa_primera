/**
 * @jest-environment jsdom
 * @jest-environment-options {"url":"https://mesa.test/"}
 */
async function loadClientUrl() {
  const Client = jest.fn((url: string) => ({ url }))
  jest.doMock('@colyseus/sdk', () => ({ Client }))

  const colyseusModule = await import('../colyseus')
  return { client: colyseusModule.client as unknown as { url: string }, Client }
}

describe('colyseus client factory', () => {
  const originalEnv = process.env

  beforeEach(() => {
    jest.resetModules()
    process.env = { ...originalEnv }
    delete process.env.NEXT_PUBLIC_GAME_SERVER_URL
    delete process.env.GAME_SERVER_URL
    delete window.__MESA_PRIMERA_RUNTIME_ENV__
  })

  afterEach(() => {
    jest.dontMock('@colyseus/sdk')
    delete window.__MESA_PRIMERA_RUNTIME_ENV__
    process.env = originalEnv
  })

  it('conecta al motor del documento aunque el paquete se compilara con otra URL', async () => {
    process.env.NEXT_PUBLIC_GAME_SERVER_URL = 'https://anterior.example'
    window.__MESA_PRIMERA_RUNTIME_ENV__ = {
      NEXT_PUBLIC_GAME_SERVER_URL: 'https://actual.example/mesa',
    }

    const { Client } = await loadClientUrl()

    expect(Client).toHaveBeenCalledTimes(1)
    expect(Client).toHaveBeenCalledWith('https://actual.example/mesa')
  })

  it.each(['  ', 'sin-host', 'file:///tmp/mesa', 'https://*.example', 'https://mesa.example#fragmento'])(
    'conserva el destino compilado si el documento trae una dirección no válida (%s)',
    async value => {
      process.env.NEXT_PUBLIC_GAME_SERVER_URL = 'https://compilado.example'
      window.__MESA_PRIMERA_RUNTIME_ENV__ = { NEXT_PUBLIC_GAME_SERVER_URL: value }
      expect((await loadClientUrl()).client.url).toBe('https://compilado.example')
    },
  )

  it('descarta espacios de ambos extremos de la dirección del documento', async () => {
    process.env.NEXT_PUBLIC_GAME_SERVER_URL = 'https://compilado.example'
    window.__MESA_PRIMERA_RUNTIME_ENV__ = { NEXT_PUBLIC_GAME_SERVER_URL: ' https://actual.example ' }
    expect((await loadClientUrl()).client.url).toBe('https://actual.example')
  })

  it('usa NEXT_PUBLIC_GAME_SERVER_URL cuando esta definido en build', async () => {
    process.env.NEXT_PUBLIC_GAME_SERVER_URL = 'https://game.example.com'

    const { client, Client } = await loadClientUrl()

    expect(Client).toHaveBeenCalledWith('https://game.example.com')
    expect(client.url).toBe('https://game.example.com')
  })

  it('usa runtime env inyectado antes del fallback por location', async () => {
    window.__MESA_PRIMERA_RUNTIME_ENV__ = {
      NEXT_PUBLIC_GAME_SERVER_URL: 'https://runtime.example.com',
    }

    const { client } = await loadClientUrl()

    expect(client.url).toBe('https://runtime.example.com')
  })

  it('mantiene HTTPS y el host al derivar la dirección del navegador', async () => {
    const { client } = await loadClientUrl()

    expect(client.url).toBe('https://mesa.test:2567')
  })
})
