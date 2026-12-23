import { expect, test, type WebSocketRoute } from '@playwright/test'
import { assertLocalTargetsOnly, createLocalPlayers, LOCAL_GAME_SERVER_URL, seatPlayerByUI, seedLocalTable } from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})
test.describe.configure({ mode: 'default', timeout: 150_000 })

for (const step of ['entrada', 'corte de transporte', 'recarga'] as const) {
  test('Dos jugadores mantienen un único asiento tras ' + step + ' @multiplayer', async ({ browser }) => {
    assertLocalTargetsOnly()
    const tag = Date.now().toString(36)
    const table = await seedLocalTable('QA sesión ' + tag)
    const players = await createLocalPlayers(browser, 2, tag)
    const [owner, peer] = players
    const page = owner.page
    const connections: WebSocketRoute[] = []
    const upstream: WebSocketRoute[] = []
    let resume = () => {}
    const gate = new Promise<void>(resolve => { resume = resolve })
    try {
      const room = await seatPlayerByUI(peer, table.name)
      // Interceptar solo el transporte de esta mesa. La respuesta sigue viniendo de Colyseus.
      await page.routeWebSocket(url => url.port === new URL(LOCAL_GAME_SERVER_URL).port
        && url.pathname.endsWith('/' + room), async socket => {
        connections.push(socket)
        if (connections.length > 1) await gate
        upstream.push(socket.connectToServer())
      })
      expect(await seatPlayerByUI(owner, table.name)).toBe(room)
      const tokenExists = () => page.evaluate(id => Boolean(sessionStorage.getItem('reconnectionToken_' + id)), room)
      async function bothSeated() {
        await expect.poll(tokenExists).toBe(true)
        for (const player of players) {
          const seats = player.page.locator('[data-testid^="waiting-player-"]')
          await expect(seats).toHaveCount(2)
          for (const {username} of players) await expect(seats.filter({hasText:username})).toHaveCount(1)
        }
      }
      await bothSeated()
      expect(connections).toHaveLength(1)
      if (step === 'entrada') return
      const seat = peer.page.locator('[data-testid^="waiting-player-"]',{hasText:owner.username})
      const original = await seat.getAttribute('data-testid')
      if (!original) throw Error('El otro jugador no recibió la identidad del asiento')
      const methods: string[] = []
      page.on('request', request => {
        if (request.method() !== 'POST') return
        const parts = new URL(request.url()).pathname.split('/')
        if (parts.at(-3) === 'matchmake' && parts.at(-1) === room) methods.push(parts.at(-2)!)
      })
      const notice = page.getByText(/Sincronizando tu mesa|Reconectando a tu mesa|Volviendo a tu mesa/i).first()
      if (step === 'corte de transporte') {
        await Promise.all([upstream[0], connections[0]].map(socket =>
          socket.close({code:4001, reason:'Corte de prueba'})))
        await expect(notice).toBeVisible()
      } else {
        await page.reload({waitUntil:'domcontentloaded'})
      }
      await expect.poll(() => connections.length, {timeout:20_000}).toBeGreaterThan(1)
      resume()
      await expect(page.getByTestId('waiting-room')).toBeVisible({timeout:25_000})
      await expect(notice).toBeHidden()
      await bothSeated()
      expect(methods).toContain('reconnect')
      expect(methods).not.toContain('joinById')
      await expect(seat).toHaveAttribute('data-testid', original)
      expect(new URL(page.url()).pathname).toBe('/play/' + room)
    } finally {
      resume()
      await Promise.all(players.map(player => player.context.close()))
    }
  })
}
