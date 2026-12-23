import { expect, test, type WebSocket as ObservedSocket } from '@playwright/test'
import { assertLocalTargetsOnly, clickReadyByUI, createLocalPlayers, leaveTableByUI, LOCAL_GAME_SERVER_URL, seatPlayerByUI, seedLocalTable } from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})
test.describe.configure({ mode: 'default', timeout: 150_000 })

for (const step of ['entrada', 'corte de transporte', 'recarga', 'relevo en otra pestaña'] as const) {
  test('Dos jugadores mantienen un único asiento tras ' + step + ' @multiplayer', async ({ browser }) => {
    assertLocalTargetsOnly()
    const tag = Date.now().toString(36)
    const table = await seedLocalTable('QA sesión ' + tag)
    const players = await createLocalPlayers(browser, 2, tag)
    const [owner, peer] = players
    const page = owner.page
    const connections: ObservedSocket[] = []
    let resume = () => {}
    const gate = new Promise<void>(resolve => { resume = resolve })
    try {
      const room = await seatPlayerByUI(peer, table.name)
      // Conservar el constructor nativo. Colyseus intenta primero la sobrecarga de Node,
      // que el navegador rechaza de forma síncrona antes de conectar sin cabeceras.
      const port = new URL(LOCAL_GAME_SERVER_URL).port
      page.on('websocket', socket => {
        const url = new URL(socket.url())
        if (url.port !== port || !url.pathname.endsWith('/' + room)) return
        connections.push(socket)
      })
      await page.addInitScript(({ room, port }) => {
        const native = window.WebSocket
        window.WebSocket = new Proxy(native, {
          construct(target, args) {
            const socket: WebSocket = Reflect.construct(target, args)
            const url = new URL(socket.url)
            if (url.port === port && url.pathname.endsWith('/' + room)) {
              window.addEventListener('qa-disconnect', () => socket.close(4001, 'Corte de prueba'), { once: true })
            }
            return socket
          },
        })
      }, { room, port })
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
      expect(connections[0].isClosed()).toBe(false)
      if (step === 'entrada') {
        await Promise.all(players.map(leaveTableByUI))
        return
      }
      const seat = peer.page.locator('[data-testid^="waiting-player-"]',{hasText:owner.username})
      const original = await seat.getAttribute('data-testid')
      if (!original) throw Error('El otro jugador no recibió la identidad del asiento')
      const methods: string[] = []
      const restrictedJoins: boolean[] = []
      page.on('request', request => {
        if (request.method() !== 'POST') return
        const parts = new URL(request.url()).pathname.split('/')
        if (parts.at(-3) !== 'matchmake' || parts.at(-1) !== room) return
        const method = parts.at(-2)!
        methods.push(method)
        // Solo se guarda el indicador de recuperación. El cuerpo contiene credenciales.
        if (method === 'joinById') restrictedJoins.push(request.postDataJSON()?.returnOnly === true)
      })
      const notice = page.getByText(/Sincronizando tu mesa|Reconectando a tu mesa|Volviendo a tu mesa/i).first()
      await page.route('**/matchmake/reconnect/' + room + '*', async route => {
        if (route.request().method() === 'POST') await gate
        await route.continue()
      })
      if (step !== 'recarga') {
        await page.evaluate(() => { window.dispatchEvent(new Event('qa-disconnect')) })
        await expect(notice).toBeVisible()
      } else {
        await page.reload({waitUntil:'domcontentloaded'})
      }
      await expect.poll(() => methods, { timeout: 20_000 }).toContain('reconnect')
      if (step === 'relevo en otra pestaña') {
        // La sesión anterior sigue esperando la respuesta de matchmake. La misma
        // cuenta recupera la plaza desde otro documento, sin copiar sessionStorage.
        const replacement = await owner.context.newPage()
        await replacement.goto(page.url())
        await expect(replacement.getByTestId('waiting-room')).toBeVisible({ timeout: 25_000 })
        await expect(replacement.locator('[data-testid^="waiting-player-"]')).toHaveCount(2)
        const current = await seat.getAttribute('data-testid')
        if (!current) throw Error('Falta el asiento tras el relevo')
        resume()
        // Estable puede recuperar una reserva por identidad tras caducar el token.
        // La pestaña vieja debe recibir una denegación porque el relevo ya está conectado.
        await expect(page.getByRole('alert').filter({ hasText: /no hay una reserva vigente para tu cuenta/i }))
          .toBeVisible({ timeout: 25_000 })
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('alert').filter({ hasText: /ya no ocupas un asiento/i })).toBeVisible()
        expect(methods).toEqual(['reconnect', 'joinById'])
        expect(restrictedJoins).toEqual([true])
        expect(await tokenExists()).toBe(false)
        await expect(seat).toHaveAttribute('data-testid', current)
        await expect(peer.page.locator('[data-testid^="waiting-player-"]')).toHaveCount(2)
        const titular = { ...owner, page: replacement }
        await clickReadyByUI(titular)
        await expect(seat).toHaveAttribute('data-ready', 'true')
        await Promise.all([leaveTableByUI(titular), leaveTableByUI(peer)])
        return
      }
      resume()
      await expect(page.getByTestId('waiting-room')).toBeVisible({timeout:25_000})
      await expect(notice).toBeHidden()
      await bothSeated()
      // Chromium puede destruir el documento sin emitir el cierre a Playwright.
      // El otro cliente conserva el asiento y se abrió exactamente un transporte nuevo.
      expect(connections).toHaveLength(2)
      if (step === 'corte de transporte') expect(connections[0].isClosed()).toBe(true)
      expect(connections[1].isClosed()).toBe(false)
      expect(methods.filter(method => method === 'reconnect')).toHaveLength(1)
      expect(methods).not.toContain('joinById')
      // El primer token ya se consumió. Recargar otra vez exige que la página
      // haya guardado el que acaba de emitir el motor para el mismo asiento.
      if (step === 'recarga') {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByTestId('waiting-room')).toBeVisible({ timeout: 25_000 })
        await bothSeated()
        expect(methods).toEqual(['reconnect', 'reconnect'])
        expect(connections).toHaveLength(3)
        expect(connections[2].isClosed()).toBe(false)
      }
      await expect(seat).toHaveAttribute('data-testid', original)
      expect(new URL(page.url()).pathname).toBe('/play/' + room)
      await Promise.all(players.map(leaveTableByUI))
    } finally {
      resume()
      await Promise.all(players.map(player => player.context.close()))
    }
  })
}
