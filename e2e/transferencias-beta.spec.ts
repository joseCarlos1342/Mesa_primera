import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import {
  assertLocalTargetsOnly, createLocalPlayers, getWallets, leaveTableByUI, LOCAL_WEB_URL,
  psqlQuery, seatPlayerByUI, seedLocalTable, type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium', screenshot: 'off', video: 'off',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const balance = (page: Page) => page.getByRole('region', { name: 'Tus fichas demo' })
const transfer = (page: Page) => button(page, 'Enviar fichas')
const timeout = 20_000

async function send(page: Page, recipient: QaPlayer, quantity: string, atTable = false) {
  await transfer(page).click()
  if (atTable) await page.getByRole('combobox', { name: /Jugador de la mesa/ }).selectOption({ label: recipient.username })
  else await page.getByLabel('Alias exacto del jugador').fill(recipient.username)
  await page.getByLabel('Cantidad de fichas').fill(quantity)
  await button(page, 'Revisar envío').click()
  await expect(page.getByText(/Enviarás /)).toContainText(recipient.username)
  const start = performance.now()
  await button(page, 'Confirmar envío').click()
  await expect(page.getByText('Envío confirmado', { exact: true })).toBeVisible({ timeout })
  await button(page, 'Listo').click()
  return start
}

function receipt(from: QaPlayer, to: QaPlayer, origin: 'table' | 'wallet', cents: number) {
  expect(psqlQuery(`select count(*) from public.player_transfers t
    join public.ledger d on d.id=t.debit_ledger_id and d.user_id=t.sender_id
    join public.ledger c on c.id=t.credit_ledger_id and c.user_id=t.recipient_id
    where t.sender_id=:'sender' and t.recipient_id=:'recipient' and t.origin=:'origin'
      and t.amount_cents=:'cents' and d.type='demo_transfer' and c.type=d.type
      and d.reference_id=c.reference_id and d.direction='debit' and c.direction='credit'
      and d.amount_cents=t.amount_cents and c.amount_cents=t.amount_cents
      and d.balance_before_cents-d.balance_after_cents=c.balance_after_cents-c.balance_before_cents
      and d.balance_before_cents-d.balance_after_cents=t.amount_cents`,
  { sender: from.userId, recipient: to.userId, origin, cents: String(cents) })).toBe('1')
}

test('Beta 1 sincroniza envíos de billetera y mesa sin renovar el cupo @multiplayer', async ({ browser }, info) => {
  test.setTimeout(180_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const { name } = await seedLocalTable('QA Lote 12 Envíos ' + tag)
  const players = await createLocalPlayers(browser, 2, tag)
  const [a, b] = players
  const ids = players.map(p => p.userId)
  try {
    const home = b.page
    const wallet = await b.context.newPage()
    const history = await b.context.newPage()
    const lobby = await b.context.newPage()
    const times: number[] = []
    // La billetera recibe eventos reales. Solo Historial pierde el canal y debe
    // actualizarse por la comprobación de respaldo. No guardar tramas ni sesiones.
    let updates = 0
    let interrupted = false
    const realtime = '/realtime/v1/websocket'
    wallet.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== realtime) return
      socket.on('framereceived', ({ payload }) => {
        const frame = payload.toString()
        if (frame.includes('postgres_changes') && frame.includes('beta-wallet-' + b.userId)
          && frame.includes('wallets') && frame.includes('UPDATE')) updates++
      })
    })
    await history.routeWebSocket(url => url.pathname === realtime, async ws => {
      interrupted = true
      await ws.close()
    })
    await expect(balance(home)).toContainText('16.000.000', { timeout })
    await a.page.goto(LOCAL_WEB_URL + '/wallet')
    await wallet.goto(LOCAL_WEB_URL + '/wallet')
    await history.goto(LOCAL_WEB_URL + '/wallet/history')
    await lobby.goto(LOCAL_WEB_URL + '/lobby')
    await expect(lobby.getByText(/Tu saldo/)).toContainText('16.000.000', { timeout })
    await expect(history.getByRole('heading', { name: 'Historial' })).toBeVisible()
    await expect(balance(wallet)).toContainText('16.000.000')
    await expect.poll(() => interrupted).toBe(true)
    // Next también actualiza el historial dentro del documento al refrescar
    // los datos. Una recarga real reemplazaría el documento y su origen temporal.
    const documents = () => Promise.all([wallet, history].map(page => page.evaluate(() => performance.timeOrigin)))
    const opened = await documents()
    await test.step('Enviar el máximo y comprobar las pantallas abiertas del receptor', async () => {
      const start = await send(a.page, b, '50000')
      await expect(balance(wallet)).toContainText('16.050.000', { timeout })
      times.push(Math.round(performance.now() - start))
      await expect.poll(() => updates).toBeGreaterThan(0)
      receipt(a, b, 'wallet', 5_000_000)
      expect(getWallets(ids)).toEqual({ [a.userId]: 1_595_000_000, [b.userId]: 1_605_000_000 })
      await expect(balance(a.page)).toContainText('15.950.000')
      await expect(balance(home)).toContainText('16.050.000', { timeout })
      await expect(lobby.getByText(/Tu saldo/)).toContainText('16.050.000', { timeout })
      await expect(history.getByText('Fichas recibidas', { exact: true })).toHaveCount(1, { timeout })
      await expect(transfer(wallet)).toBeVisible()
      await transfer(wallet).click()
      await wallet.getByLabel('Alias exacto del jugador').fill(a.username)
      await wallet.getByLabel('Cantidad de fichas').fill('1000')
      await button(wallet, 'Revisar envío').click()
      await expect(button(wallet, 'Confirmar envío')).toBeVisible()
    })
    await lobby.close()
    await test.step('Comprobar el cupo común y enviar en sentido contrario desde la mesa', async () => {
      const room = await seatPlayerByUI(a, name)
      expect(await seatPlayerByUI(b, name)).toBe(room)
      await transfer(a.page).click()
      await expect(a.page.getByText(/Ya utilizaste tu único envío/)).toBeVisible()
      await button(a.page, 'Listo').click()
      const before = updates
      const start = await send(b.page, a, '12000', true)
      await expect(balance(wallet)).toContainText('16.038.000', { timeout })
      times.push(Math.round(performance.now() - start))
      await expect.poll(() => updates).toBeGreaterThan(before)
      receipt(b, a, 'table', 1_200_000)
      expect(getWallets(ids)).toEqual({ [a.userId]: 1_596_200_000, [b.userId]: 1_603_800_000 })
      for (const p of players) {
        const seats = p.page.locator('[data-testid^="waiting-player-"]')
        await expect(seats).toHaveCount(2)
        await expect(seats.filter({ hasText: a.username })).toContainText('15.962.000')
        await expect(seats.filter({ hasText: b.username })).toContainText('16.038.000')
      }
      await expect(transfer(wallet)).toHaveCount(0)
      await expect(wallet.getByRole('dialog').getByRole('alert')).toContainText(/historial/i)
      await expect(button(wallet, 'Confirmar envío')).toHaveCount(0)
      await button(wallet, 'Listo').click()
      await expect(wallet.getByText(/Ya utilizaste tu único envío/)).toBeVisible()
      await expect(history.getByText('Fichas enviadas', { exact: true })).toHaveCount(1, { timeout })
      await expect(history.getByText('Fichas recibidas', { exact: true })).toHaveCount(1)
      expect(psqlQuery(`select count(*) from public.ledger where type='demo_transfer'
        and user_id in (:'a', :'b')`, { a: a.userId, b: b.userId })).toBe('4')
    })
    expect(await documents()).toEqual(opened)
    await info.attach('envios-ms', { contentType: 'application/json', body: JSON.stringify(times) })
    for (const player of players) await leaveTableByUI(player)
    await expect.poll(() => psqlQuery(`select count(*) from public.table_seats where user_id in (:'a', :'b')`,
      { a: a.userId, b: b.userId })).toBe('0')
  } finally {
    await Promise.all(players.map(p => p.context.close()))
  }
})
