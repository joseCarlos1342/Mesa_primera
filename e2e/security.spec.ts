import { test, expect } from '@playwright/test'
import { loginPlayer } from './helpers/player-session'
import { assertLocalTargetsOnly, createLocalAccount, createLocalPlayers, getKnownGameIds, getWallets, leaveTableByUI, seatPlayerByUI, seedLocalTable } from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

test('la segunda sesión desplaza a la primera en el mismo dispositivo de confianza', async ({ browser, baseURL }) => {
  assertLocalTargetsOnly()
  // En la matriz local los dos contextos comparten su propio teléfono,
  // dispositivo e IP de prueba. El resto de la suite tiene otro cupo de acceso.
  const local = process.env.E2E_LOCAL_FIXTURES
    ? await createLocalAccount(Date.now().toString(36), 1)
    : null
  const account = local ? { phone: local.phoneLocal, pin: local.pin, otp: '', device: local.deviceId } : undefined
  const first = await browser.newContext({ baseURL })
  const second = await browser.newContext({ baseURL })
  const device = async (context: typeof first) => (await context.cookies())
    .find(cookie => cookie.name === 'session_device_id' && cookie.httpOnly)?.value
  try {
    const previous = await first.newPage()
    const current = await second.newPage()
    if (local) {
      const url = new URL('/login/player', baseURL).href
      for (const page of [previous, current]) {
        await page.route(url, route => route.continue({
          headers: { ...route.request().headers(), 'x-forwarded-for': '192.0.2.15' },
        }))
      }
    }
    const original = await test.step('Registrar la primera sesión', async () => {
      await loginPlayer(previous, account)
      const id = await device(first)
      expect(Boolean(id)).toBe(true)
      return id
    })
    const replacement = await test.step('Confirmar la rotación al entrar de nuevo', async () => {
      await loginPlayer(current, account)
      const id = await device(second)
      expect(Boolean(id) && id !== original).toBe(true)
      return id
    })
    await test.step('Rechazar la sesión anterior en una ruta protegida', async () => {
      await previous.goto('/dashboard', { waitUntil: 'domcontentloaded' })
      await expect(previous).toHaveURL(/\/login\/player/)
      expect((await first.cookies()).some(cookie => cookie.name === 'session_device_id')).toBe(false)
    })
    await test.step('Mantener la nueva sesión tras la recarga', async () => {
      await current.reload({ waitUntil: 'domcontentloaded' })
      await expect(current).toHaveURL(/\/dashboard$/)
      expect(await device(second) === replacement).toBe(true)
    })
  } finally {
    await Promise.all([first.close(), second.close()])
  }
})

test('una ráfaga de confirmaciones no inicia una mano ni reserva dos plazas @multiplayer', async ({ browser }) => {
  test.setTimeout(120_000)
  const tag = Date.now().toString(36)
  const table = await seedLocalTable('QA doble acción ' + tag)
  const players = await createLocalPlayers(browser, 2, tag)
  const [owner, peer] = players
  try {
    const room = await seatPlayerByUI(owner, table.name)
    expect(await seatPlayerByUI(peer, table.name)).toBe(room)
    const ids = players.map(player => player.userId)
    const initial = getWallets(ids)
    const ready = owner.page.getByRole('button', { name: 'Estoy listo', exact: true })
    const seat = peer.page.locator('[data-testid^="waiting-player-"]', { hasText: owner.username })
    await expect(seat).toHaveAttribute('data-ready', 'false')
    await ready.evaluate((button: HTMLButtonElement) => {
      for (let i = 0; i < 50; i++) button.click()
    })
    await expect(seat).toHaveAttribute('data-ready', 'true')
    await expect(peer.page.locator('[data-testid^="waiting-player-"]')).toHaveCount(2)
    await expect(peer.page.getByTestId('waiting-countdown')).toBeHidden()
    await owner.page.getByRole('button', { name: 'Ya no estoy listo' }).click()
    await expect(seat).toHaveAttribute('data-ready', 'false')
    expect(getKnownGameIds(ids)).toEqual([])
    expect(getWallets(ids)).toEqual(initial)
    await Promise.all(players.map(leaveTableByUI))
  } finally {
    await Promise.all(players.map(player => player.context.close()))
  }
})
