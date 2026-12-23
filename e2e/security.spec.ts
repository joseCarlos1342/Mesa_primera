import { test, expect } from '@playwright/test'
import { loginPlayer } from './helpers/player-session'
import { assertLocalTargetsOnly, createLocalPlayers, getKnownGameIds, getWallets, leaveTableByUI, seatPlayerByUI, seedLocalTable } from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

test('la segunda sesión desplaza a la primera en el mismo dispositivo de confianza', async ({ browser, baseURL }) => {
  assertLocalTargetsOnly()
  const first = await browser.newContext({ baseURL })
  const second = await browser.newContext({ baseURL })
  try {
    const previous = await first.newPage()
    const current = await second.newPage()
    await loginPlayer(previous)
    await expect(previous).toHaveURL(/\/dashboard$/)
    await loginPlayer(current)
    await expect(current).toHaveURL(/\/dashboard$/)
    await previous.goto('/dashboard')
    await expect(previous).toHaveURL(/\/login\/player/)
    expect((await first.cookies()).some(cookie => cookie.name === 'session_device_id')).toBe(false)
    await current.reload()
    await expect(current).toHaveURL(/\/dashboard$/)
    expect((await second.cookies()).some(cookie => cookie.name === 'session_device_id')).toBe(true)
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
