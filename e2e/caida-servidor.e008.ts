import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  assertLocalTargetsOnly, assertPrivateCardsIsolated, bet5000ByUI, clickReadyByUI, createLocalPlayers,
  disconnectAndWaitForGame, enableGameDisconnect, getKnownGameIds, getLedgerForGame, getWallets,
  playHandByUI, psqlQuery, readOwnPrivateCards,
  seatPlayerByUI, seedLocalTable, verifyHandMCI,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium', screenshot: 'off', video: 'off',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

const absent = process.env.E2E_RECOVERY_ABSENCE === '1'
const full = process.env.E2E_RECOVERY_PLAYERS === '7'
const deal = full ? 17 : 12
const scenario = absent
  ? 'E-008 devuelve el pique al vencer el plazo con un jugador ausente'
  : full ? 'E-008 recupera siete asientos por token y por identidad con saldo inferior al mínimo'
    : 'E-008 recupera el pique en tres navegadores tras perder el proceso del motor'

test(scenario, async ({ browser }) => {
  test.setTimeout(absent || full ? 420_000 : 300_000)
  assertLocalTargetsOnly()
  const report = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME
  if (!report || process.env.E2E_CRASH_MARKER !== join(dirname(report), 'pique-confirmado') ||
      process.env.MESA_AUTOMATIC_RECOVERY !== 'true') throw new Error('Usar el ensayo local de recuperación')
  const tag = randomUUID().slice(0, 8)
  const { name, tableId } = await seedLocalTable(`QA Lote ${deal} Reinicio ${tag}`)
  const players = await createLocalPlayers(browser, full ? 7 : 3, tag, full ? 5_000_000 : 10_000_000)
  const ids = players.map(p => p.userId)
  const walletsBefore = getWallets(ids)
  const previousGameIds = getKnownGameIds(ids)
  try {
    const original = await seatPlayerByUI(players[0], name)
    for (const player of players.slice(1)) expect(await seatPlayerByUI(player, name)).toBe(original)
    await Promise.all(players.map(clickReadyByUI))
    const cards = () => Promise.all(players.map(p => readOwnPrivateCards(p.page)))
    const turn = (name: RegExp) => Promise.all(players.map(p => p.page.getByRole('button', { name }).first().isVisible()))
    const opening = /^paso$/i
    const match = /^(voy|igualar)\s*\$/i
    await expect.poll(() => assertPrivateCardsIsolated(players, 2), { timeout: 90_000 }).toBe(true)
    await expect.poll(async () => (await turn(opening)).filter(Boolean)).toHaveLength(1)
    const hands = await cards()
    await bet5000ByUI(players[(await turn(opening)).indexOf(true)].page)
    await expect.poll(async () => (await turn(match)).filter(Boolean)).toHaveLength(1)
    const expected = await turn(match)
    const game = psqlQuery(`select id from public.games where table_id=:'table'::uuid and status='in_progress'`, { table: tableId })
    expect(game).toMatch(/^[a-f0-9-]{36}$/)
    await expect.poll(() => psqlQuery(`select count(*) from public.game_recovery_checkpoints c
      join public.game_recovery_authority a using(game_id,checkpoint_version,state_hash)
      where c.game_id=:'game'::uuid and c.room_id=:'room' and a.financial_digest is not null
        and c.private_state#>>'{gameState,phase}'='PIQUE' and cardinality(c.roster_user_ids)=:'seats'::int
        and c.private_state#>>'{gameState,piquePot}'='500000'
        and c.private_state#>>'{gameState,currentMaxBet}'='500000'`,
      { game, room: original, seats: String(players.length) })).toBe('1')
    const ledger = getLedgerForGame(game)
    expect(ledger).toMatchObject([{ type: 'bet', direction: 'debit', amount_cents: 500_000, status: 'completed' }])
    const balances = getWallets(ids)
    const payer = players.find(p => p.userId === ledger[0].user_id)!
    const late = full ? players.find(p => p !== payer) : undefined
    const online = players.filter(p => p !== late)
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    let held = false
    if (late) {
      // Retener solo la navegación de regreso de una cuenta. Los seis demás
      // entran por el enlace original y el transporte real de Colyseus.
      await late.page.route(late.page.url(), async route => {
        if (route.request().isNavigationRequest()) {
          held = true
          await barrier
        }
        await route.continue()
      })
      await enableGameDisconnect(payer.page)
    }
    const lose = online.map(({ page }) => page.waitForEvent('framenavigated', {
      predicate: frame => frame === page.mainFrame(), timeout: 45_000,
    }))
    try {
      writeFileSync(process.env.E2E_CRASH_MARKER, '', { flag: 'wx', mode: 0o600 })
      await Promise.all(lose)
      if (late) await test.step('Reconectar al aportante mientras falta el séptimo jugador', async () => {
        const waiting = /esperando a los demás jugadores.*tiempo restante: \d+:\d{2}/i
        await Promise.all(online.map(({ page }) => expect(page.getByText(waiting)).toBeVisible({ timeout: 90_000 })))
        expect(held).toBe(true)
        const pending = () => psqlQuery(`select recovered_room_id, recovery_deadline_at, id
          from public.game_recovery_incidents where game_id=:'game'::uuid and status='recovery_pending'
          and recovered_room_id<>:'room' and recovery_deadline_at>now()`, { game, room: original })
        const incident = pending()
        const [destination] = incident.split('|')
        expect(destination).toBeTruthy()
        expect(await disconnectAndWaitForGame(payer.page, destination)).toBe(true)
        await expect(payer.page.getByText(waiting)).toBeVisible({ timeout: 20_000 })
        expect(pending()).toBe(incident)
        expect(getLedgerForGame(game)).toEqual(ledger)
        expect(getWallets(ids)).toEqual(balances)

        await test.step('Recuperar por identidad sin el token y con saldo inferior al de entrada', async () => {
          expect(walletsBefore[payer.userId]).toBe(5_000_000)
          expect(balances[payer.userId]).toBe(4_500_000)
          const link = payer.page.url()
          await payer.page.close()
          payer.page = await payer.context.newPage()
          await payer.page.goto(link, { waitUntil: 'domcontentloaded' })
          await expect(payer.page.getByText(waiting)).toBeVisible({ timeout: 20_000 })
          await expect(payer.page.getByText(/fondos insuficientes/i)).toHaveCount(0)
          expect(pending()).toBe(incident)
          expect(getLedgerForGame(game)).toEqual(ledger)
          expect(getWallets(ids)).toEqual(balances)
        })
      })
    } finally {
      release()
    }
    if (absent) {
      const [observer, missing] = players.filter(p => p !== payer)
      const lateUrl = missing.page.url()
      await missing.page.close()
      const waiting = [payer, observer]
      await test.step('Esperar al tercer jugador sin repetir la apuesta', async () => {
        await Promise.all(waiting.map(p => expect(p.page.getByText(/esperando a los demás jugadores/i))
          .toBeVisible({ timeout: 90_000 })))
        expect(getLedgerForGame(game)).toEqual(ledger)
        expect(getWallets(ids)).toEqual(balances)
        expect(psqlQuery(`select count(*) from public.game_recovery_incidents
          where game_id=:'game' and status='recovery_pending' and recovered_room_id<>:'room'
          and recovery_deadline_at > now()`, { game, room: original })).toBe('1')
      })
      await test.step('Verificar el vencimiento real y un solo recibo', async () => {
        await expect.poll(() => psqlQuery(`select count(*) from public.game_recovery_incidents i
          join public.games g on g.id=i.game_id join public.game_recovery_refunds r on r.incident_id=i.id
          where i.game_id=:'game' and i.status='cancelled_crash' and g.status='finished'
          and i.resolved_at>=i.recovery_deadline_at and r.status='completed'`, { game }),
          { timeout: 145_000, intervals: [1000] }).toBe('1')
        expect(getLedgerForGame(game)).toEqual([ledger[0], expect.objectContaining({
          type: 'refund', direction: 'credit', amount_cents: 500_000, user_id: payer.userId, status: 'completed',
        })])
        expect(getWallets(ids)).toEqual(walletsBefore)
      })
      await test.step('Consultar el resultado de cada cuenta y salir sin reservar otra plaza', async () => {
        for (const p of waiting) {
          await expect(p.page.getByRole('heading', { name: 'Partida cancelada' })).toBeVisible({ timeout: 20_000 })
          await expect(p.page.getByText(/restaurando sesión/i)).toHaveCount(0)
        }
        await expect(payer.page.getByText(/devolvimos.*5\.000/i)).toBeVisible()
        await expect(observer.page.getByText(/devolvimos/i)).toHaveCount(0)
        await payer.page.getByRole('button', { name: 'Ver movimientos' }).click()
        await expect(payer.page).toHaveURL(/\/wallet\/history$/)
        await expect(payer.page.getByRole('heading', { name: 'Historial' })).toBeVisible()
        const refund = payer.page.getByRole('button', { name: /Reembolso/i })
        await expect(refund).toHaveCount(1)
        await expect(refund).toContainText('5.000')
        await observer.page.getByRole('button', { name: 'Volver a las mesas' }).click()
        await expect(observer.page).toHaveURL(/\/lobby$/)
        const late = await missing.context.newPage()
        await late.goto(lateUrl, { waitUntil: 'domcontentloaded' })
        await expect(late.getByRole('heading', { name: 'Partida cancelada' })).toBeVisible({ timeout: 20_000 })
        await expect(late.getByText(/devolvimos/i)).toHaveCount(0)
        expect(getKnownGameIds(ids)).toEqual([game])
        expect(getLedgerForGame(game)).toHaveLength(2)
        expect(psqlQuery("select count(*) from public.table_seats where user_id=any(:'ids'::uuid[])",
          { ids: `{${ids.join(',')}}` })).toBe('0')
      })
      return
    }
    await expect.poll(() => psqlQuery(`select status from public.game_recovery_incidents
      where game_id=:'game'::uuid and recovered_room_id<>:'room'`, { game, room: original }),
      { timeout: 145_000, intervals: [1000] }).toBe('resumed')
    await expect.poll(async () => (await cards()).every((hand, i) => hand.join() === hands[i].join())).toBe(true)
    await expect.poll(() => turn(match)).toEqual(expected)
    expect(await assertPrivateCardsIsolated(players, 2)).toBe(true)
    expect(getLedgerForGame(game)).toEqual(ledger)
    expect(getWallets(ids)).toEqual(balances)
    const trace = await playHandByUI(players, full ? 'quick-fold' : 'fold-show')
    const result = await verifyHandMCI({ previousGameIds, players, walletsBefore, expectedDeal: deal, expectReplay: !full })
    expect(result.gameId).toBe(game)
    expect(getKnownGameIds(ids)).toEqual([game])
    if (full) {
      expect(trace.privacyChecksPassed).toBeGreaterThanOrEqual(1)
      expect(psqlQuery(`select count(*) from public.game_recovery_roster_checkpoints
        where game_id=:'game'::uuid`, { game })).toBe('1')
      expect(result.ledgerRows).toHaveLength(11)
      expect(result.ledgerRows[0]).toEqual(ledger[0])
      const paid = result.ledgerRows.filter(row => row.type === 'win')
      expect(paid).toMatchObject([{ direction: 'credit', amount_cents: 3_500_000 }])
      expect(result.rakeCents).toBe(150_000)
      expect(result.ledgerRows.filter(row => row.type === 'refund')).toMatchObject([{
        direction: 'credit', user_id: paid[0].user_id, amount_cents: 500_000,
      }])
      for (const player of players) {
        const bets = result.ledgerRows.filter(row => row.type === 'bet' && row.user_id === player.userId)
        expect(bets.map(row => row.amount_cents)).toEqual(player.userId === paid[0].user_id ? [500_000, 500_000] : [500_000])
        expect(result.walletsAfter[player.userId]).toBe(player.userId === paid[0].user_id ? 7_850_000 : 4_500_000)
        await expect(player.page.locator('[data-testid^="waiting-player-"]')).toHaveCount(7)
      }
    }
  } finally {
    await Promise.all(players.map(player => player.context.close()))
  }
})
