import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { randomInt, randomUUID } from 'node:crypto'
import { loginAdmin } from './helpers/admin-session'
import {
  assertLocalTargetsOnly, assertPrivateCardsIsolated, bet5000ByUI, clickReadyByUI, createLocalPlayers,
  getKnownGameIds, getLedgerForGame, getWallets, leaveTableByUI, observeShowdown, playHandByUI, psqlQuery,
  readOwnPrivateCards, seatPlayerByUI, seedLocalTable, verifyHandMCI, type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium', screenshot: 'off', video: 'off', trace: 'off',
  actionTimeout: 15_000, navigationTimeout: 45_000,
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

const portrait = { width: 390, height: 844 }
const landscape = { width: portrait.height, height: portrait.width }
const chips = (cents: number) => (cents / 100).toLocaleString('es-CO', { maximumFractionDigits: 2 })

async function enterFromHome({ page, userId }: QaPlayer, table: string, room: string) {
  const balance = page.getByRole('region', { name: 'Tus fichas demo' })
  await expect(balance).toContainText(chips(1_600_000_000))
  await balance.getByRole('link', { name: 'Jugar ahora' }).tap()
  await expect(page.getByTestId('server-status')).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
  const card = page.getByTestId('lobby-table').filter({ hasText: table })
  const enter = card.getByRole('button', { name: /entrar/i })
  await enter.tap()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Gira tu teléfono' })
  await expect(dialog).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/lobby')
  expect(psqlQuery("select count(*) from public.table_seats where user_id=:'userId'", { userId })).toBe('0')
  await dialog.getByRole('button', { name: 'Entendido' }).tap()
  await page.setViewportSize(landscape)
  await enter.tap()
  await page.waitForURL(url => url.pathname === '/play/' + room, { timeout: 25_000 })
  await expect(page.getByTestId('waiting-room')).toBeVisible({ timeout: 25_000 })
}

async function registerByUI(context: BrowserContext, tag: string, registeredPhone: string): Promise<QaPlayer> {
  const mapped: Record<string, string> = JSON.parse(process.env.E2E_PILOT_SMS || '{}')
  const phone = Object.keys(mapped).find(number => /^573\d{9}$/.test(number) && /^\d{6}$/.test(mapped[number])
    && psqlQuery("select not exists(select from auth.users where phone=:'number')", { number }) === 't')
  if (!phone) throw new Error('Falta un destino de prueba sin registrar')
  const phoneLocal = phone.slice(2)
  const pin = '0' + randomInt(10_000, 100_000)
  const username = 'alta_' + tag
  const page = await context.newPage()
  const form = page.locator('form').filter({ has: page.locator('button[type=submit]') }).first()
  const submit = async (pathname: string) => {
    await form.locator('button[type=submit]').click()
    await page.waitForURL(url => url.pathname === pathname, { timeout: 30_000 })
  }
  await page.goto('/register/player')
  await form.locator('[name=fullName]').fill('Prueba Local')
  await form.locator('[name=nickname]').fill(username)
  const mobile = form.getByLabel('Número de celular')
  await mobile.fill(registeredPhone)
  await form.locator('[name=adult]').check()
  await form.locator('[name=terms]').check()
  await form.getByRole('button', { name: 'Reclamar mi lugar' }).tap()
  const rejected = form.getByText(/este número ya está registrado/i)
  await expect(rejected).toBeInViewport({ timeout: 15_000 })
  await expect(mobile).toBeFocused()
  await expect(mobile).toHaveAccessibleDescription(/este número ya está registrado/i)
  await expect(form.locator('[name=nickname]')).toHaveValue(username)
  await expect(form.locator('[name=adult]')).toBeChecked()
  await expect(form.locator('[name=terms]')).toBeChecked()
  expect(psqlQuery('select count(*) from public.beta_sms_attempts')).toBe('0')
  await mobile.fill(phoneLocal)
  await expect(rejected).toHaveCount(0)
  await expect(mobile).not.toHaveAttribute('aria-invalid', 'true')
  await submit('/register/player/verify')
  const digits = form.locator('input[inputmode=numeric]')
  await digits.first().fill(mapped[phone])
  await submit('/register/player/pin')
  await digits.first().fill(pin)
  await form.getByRole('button', { name: 'Mostrar clave' }).tap()
  await expect(form.locator('input[type="text"][inputmode="numeric"]')).toHaveCount(6)
  await expect(digits.nth(6)).toHaveAttribute('type', 'password')
  await form.getByRole('button', { name: 'Ocultar clave' }).tap()
  await digits.nth(6).fill(pin.slice(0, 5) + (Number(pin.at(-1)) + 1) % 10)
  await expect(form.getByText('Las claves no coinciden')).toBeVisible()
  await form.getByRole('button', { name: 'Mostrar confirmación' }).tap()
  await expect(digits.first()).toHaveAttribute('type', 'password')
  await digits.nth(11).fill(pin[5])
  await expect(form.getByText('Las claves no coinciden')).toHaveCount(0)
  await expect(form.getByText('Las claves coinciden')).toBeVisible()
  await expect(form.locator('[aria-invalid=true]')).toHaveCount(0)
  await form.getByRole('button', { name: 'Ocultar confirmación' }).tap()
  await expect(form.locator('input[type=password]')).toHaveCount(12)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await submit('/dashboard')
  const userId = psqlQuery("select id from public.profiles where username=:'username' and has_pin", { username })
  const deviceId = (await context.cookies()).find(c => c.name === 'device_trusted_id' && c.httpOnly)?.value
  if (!deviceId || !/^[0-9a-f-]{36}$/.test(userId)) throw new Error('Alta o dispositivo sin confirmar')
  return { index: 3, page, context, userId, username, deviceId, phoneE164: '+' + phone, phoneLocal, pin }
}

async function checkSeats(panel: Page, room: string, players: QaPlayer[], absent?: QaPlayer) {
  await panel.goto('/admin/tables')
  const live = panel.locator('section[aria-labelledby=live-title]')
  await expect(live.locator(`a[href="/admin/spectate/${room}"]`)).toBeVisible()
  await expect(live.getByText('3/7', { exact: true })).toBeVisible()
  await expect(live.getByText('Cartas ocultas', { exact: true })).toBeVisible()
  const seats = live.getByRole('listitem')
  await expect(seats).toHaveCount(3)
  for (const [i, p] of players.entries()) {
    await expect(seats.nth(i).getByText(p.username, { exact: true })).toBeVisible()
    await expect(seats.nth(i).getByText(p === absent ? 'Reconectando' : 'Conectado', { exact: true })).toBeVisible()
  }
}

test('Beta 1 · del alta a la primera mano con reconexión y verificación del panel', async ({ browser, baseURL }) => {
  test.setTimeout(300_000)
  assertLocalTargetsOnly()
  if (process.env.MESA_BETA_TARGET !== 'local' || process.env.E2E_SCRIPTED_DEALS !== 'local'
      || process.env.E2E_LOCAL_FIXTURES !== 'admin') throw new Error('Usar el piloto del clon de Beta 1')
  const tag = randomUUID().slice(0, 8)
  const context = await browser.newContext({
    baseURL, viewport: portrait, hasTouch: true, isMobile: true, permissions: ['microphone', 'notifications'],
  })
  const admin = await browser.newContext({ baseURL })
  const rivals: QaPlayer[] = []
  try {
    rivals.push(...await createLocalPlayers(browser, 2, tag))
    const newcomer = await test.step('Corregir el celular, verificar el SMS y corregir la clave',
      () => registerByUI(context, tag, rivals[0].phoneLocal))
    const welcome = () => psqlQuery(`select count(*) from public.ledger where user_id=:'id'::uuid
      and type='demo_welcome' and direction='credit' and amount_cents=1600000000`, { id: newcomer.userId })
    expect(welcome()).toBe('1')
    const panel = await admin.newPage()
    await loginAdmin(panel)
    await panel.goto('/admin/tables')
    const { name } = await seedLocalTable('QA Lote 12 Piloto ' + tag)
    const players = [...rivals, newcomer]
    const ids = players.map(p => p.userId)
    const walletsBefore = getWallets(ids)
    expect(walletsBefore[newcomer.userId]).toBe(1_600_000_000)
    expect(getKnownGameIds(ids)).toEqual([])
    const room = await seatPlayerByUI(players[0], name)
    expect(await seatPlayerByUI(players[1], name)).toBe(room)
    await test.step('Entrar desde Inicio y girar el teléfono', () => enterFromHome(newcomer, name, room))
    await expect(newcomer.page.getByRole('alert').filter({ hasText: 'Puedes seguir jugando sin voz' })).toBeVisible()
    await checkSeats(panel, room, players)
    await Promise.all(players.map(clickReadyByUI))
    await expect.poll(() => assertPrivateCardsIsolated(players, 2), { timeout: 90_000 }).toBe(true)
    const turns = (name: RegExp) => Promise.all(players.map(p => p.page.getByRole('button', { name }).first().isVisible()))
    await expect.poll(async () => (await turns(/^paso$/i)).filter(Boolean)).toHaveLength(1)
    await bet5000ByUI(players[(await turns(/^paso$/i)).indexOf(true)].page)
    const match = /^(voy|igualar)\s+[\d.,]+$/i
    await expect.poll(async () => (await turns(match)).filter(Boolean)).toHaveLength(1)
    const expected = await turns(match)
    const cards = () => Promise.all(players.map(p => readOwnPrivateCards(p.page)))
    const initial = await cards()
    const balances = getWallets(ids)
    const [game] = getKnownGameIds(ids)
    const entries = getLedgerForGame(game)
    expect(entries).toMatchObject([{ type: 'bet', direction: 'debit', amount_cents: 500_000 }])

    const closingPilot = process.env.E2E_PILOT_END === 'expire'
    if (closingPilot) {
      await test.step('Vencer únicamente la campaña del clon durante la mano ya cobrada', async () => {
        // El lanzador exige un clon exclusivo, un cupo de un SMS y cero intentos previos.
        expect(psqlQuery(`update public.beta_campaign set ends_at=statement_timestamp()
          where target='local' and public.beta_campaign_active('local')
            and exists (select from public.beta_sms_limits where enabled and total_cap=1)
            and (select count(*) from public.beta_sms_attempts where redeemed)=1
            and (select count(*) from public.games)=1
            and exists (select from public.games where id=:'id'::uuid and status='in_progress')
          returning target`, { id: game })).toBe('local')
        expect(psqlQuery("select public.beta_campaign_active('local')")).toBe('f')
      })
    }

    await test.step('Reservar el asiento y recuperar la misma mano en otra pestaña', async () => {
      const url = newcomer.page.url()
      const start = performance.now()
      await newcomer.page.close()
      await checkSeats(panel, room, players, newcomer)
      newcomer.page = await context.newPage()
      await newcomer.page.setViewportSize(landscape)
      observeShowdown(newcomer.page)
      await newcomer.page.goto(url)
      await expect.poll(async () => (await cards()).every((hand, i) => hand.join() === initial[i].join()),
        { timeout: 25_000 }).toBe(true)
      await expect.poll(() => turns(match)).toEqual(expected)
      expect(performance.now() - start).toBeLessThan(60_000)
      expect(await assertPrivateCardsIsolated(players, 2)).toBe(true)
      await checkSeats(panel, room, players)
      expect(getWallets(ids)).toEqual(balances)
      expect(getLedgerForGame(game)).toEqual(entries)
    })

    const hand = await test.step('Llegar al descarte y cerrar la mano en las tres pantallas',
      () => playHandByUI(players, 'fold-show'))
    expect(hand.discardedPlayers).toEqual(new Set(players.map(p => p.username)))
    expect(hand.sawShowdownWait).toBe(true)
    const result = await verifyHandMCI({ previousGameIds: [], players, walletsBefore, expectedDeal: 12, expectReplay: true })
    expect(result.gameId).toBe(game)
    expect(getKnownGameIds(ids)).toEqual([game])
    const closing = getWallets(ids)
    for (const viewer of players) {
      const seats = viewer.page.locator('[data-testid^="waiting-player-"]')
      await expect(seats).toHaveCount(3)
      for (const p of players) {
        await expect(seats.filter({ hasText: p.username })).toContainText(chips(closing[p.userId]) + ' fichas')
      }
    }
    await Promise.all(players.map(leaveTableByUI))
    await newcomer.page.setViewportSize(portrait)
    await panel.goto('/admin/tables')
    await expect(panel.getByText('Sin partidas en vivo', { exact: true })).toBeVisible()
    for (const p of players) {
      await p.page.goto('/replays/mesa/' + room)
      await expect(p.page.locator(`a[href="/replays/${game}"]`)).toHaveCount(1)
    }
    await newcomer.page.goto('/dashboard')
    await expect(newcomer.page.getByRole('region', { name: 'Tus fichas demo' })).toContainText(chips(closing[newcomer.userId]))
    expect(welcome()).toBe('1')
    expect(psqlQuery("select count(*) from public.beta_sms_attempts where purpose='register' and redeemed")).toBe('1')
    if (closingPilot) {
      await test.step('Mostrar el cierre sin ofrecer altas ni más manos', async () => {
        const guest = await browser.newPage({ baseURL, viewport: portrait, isMobile: true, hasTouch: true })
        try {
          for (const path of ['/', '/register/player', '/register/player/verify']) {
            await guest.goto(path)
            await expect(guest.getByRole('heading', { level: 1, name: /la beta 1 terminó/i })).toBeVisible()
            await expect(guest.locator('a[href="/register/player"], form')).toHaveCount(0)
            expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
          }
        } finally {
          await guest.close()
        }
        for (const path of ['/dashboard', '/wallet', '/wallet/recharge', '/lobby']) {
          if (path !== '/dashboard') await newcomer.page.goto(path)
          const content = newcomer.page.getByRole('main')
          await expect(content.getByRole('heading', { level: 1, name: /la beta 1 terminó/i })).toBeVisible()
          await expect(content.getByRole('region', { name: 'Tus fichas demo' })).toContainText(chips(closing[newcomer.userId]))
          await expect(content.getByTestId('lobby-table')).toHaveCount(0)
          await expect(content.getByRole('link', { name: /jugar ahora|recargar|transferir/i })).toHaveCount(0)
          await expect(content.getByRole('button', { name: /recargar|transferir/i })).toHaveCount(0)
          await expect(content.getByRole('link', { name: 'Ver mis partidas' })).toHaveAttribute('href', '/replays')
          await expect(content.getByRole('link', { name: 'Ver mis movimientos' })).toHaveAttribute('href', '/wallet/history')
        }
        await newcomer.page.getByRole('link', { name: 'Ver mis movimientos' }).tap()
        await expect(newcomer.page.getByRole('heading', { level: 1, name: 'Historial' })).toBeVisible()
        const history = newcomer.page.getByRole('main')
        await expect(history.getByRole('alert')).toHaveCount(0)
        const welcomeRow = history.getByRole('button', { name: /bienvenida a beta 1/i })
        await expect(welcomeRow).toHaveCount(1)
        await welcomeRow.tap()
        const receipt = newcomer.page.getByRole('dialog', { name: 'Bienvenida a Beta 1' })
        await expect(receipt).toContainText('Saldo al confirmar')
        await expect(receipt).toContainText(chips(1_600_000_000))
        await receipt.getByRole('button', { name: 'Cerrar detalle' }).tap()
        expect(getWallets(ids)).toEqual(closing)
        expect(psqlQuery('select count(*) from public.games')).toBe('1')
        expect(psqlQuery('select count(*) from public.beta_sms_attempts')).toBe('1')
        await expect.poll(() => psqlQuery('select count(*) from public.table_seats')).toBe('0')
      })
    }
  } finally {
    await Promise.all([admin.close(), context.close(), ...rivals.map(p => p.context.close())])
  }
})
