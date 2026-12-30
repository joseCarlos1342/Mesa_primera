import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { ensureAdminState } from './helpers/admin-session'
import {
  assertLocalTargetsOnly, assertPrivateCardsIsolated, bet5000ByUI, clickReadyByUI, createLocalPlayers,
  getLedgerForGame, getWallets,
  disconnectAndWaitForGame, enableGameDisconnect, psqlQuery, readOwnPrivateCards, seatPlayerByUI,
  seedLocalTable, type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
})

const paso = (player: QaPlayer) => player.page.getByRole('button', { name: /^paso$/i })

async function turno(players: QaPlayer[]) {
  const actual = async () => (await Promise.all(players.map(async p =>
    await paso(p).isVisible() ? p : null))).filter((p): p is QaPlayer => p !== null)
  await expect.poll(async () => (await actual()).length, { timeout: 65_000 }).toBe(1)
  return (await actual())[0]
}

async function pasar(player: QaPlayer) {
  await paso(player).click()
  await expect(paso(player)).toBeHidden()
}

test('pique, reconexión, rotación de Mano y expulsión con devolución exacta', async ({ browser, baseURL }) => {
  test.setTimeout(360_000)
  assertLocalTargetsOnly()
  const tag = randomUUID().slice(0, 8)
  const admin = await browser.newPage({ baseURL, storageState: await ensureAdminState(browser, baseURL) })
  const players = await createLocalPlayers(browser, 3, tag)
  const ids = players.map(p => p.userId)
  const before = getWallets(ids)
  try {
    const { name, tableId } = await seedLocalTable(`QA Lote 12 Banda ${tag}`)
    const activeGame = () => psqlQuery(`select id from public.games
      where table_id=:'table'::uuid and status='in_progress'`, { table: tableId })
    let room = ''
    for (const player of players) {
      await enableGameDisconnect(player.page)
      const joined = await seatPlayerByUI(player, name)
      room ||= joined
      expect(joined).toBe(room)
    }
    await Promise.all(players.map(clickReadyByUI))
    const first = await turno(players)
    await expect.poll(() => assertPrivateCardsIsolated(players, 2)).toBe(true)
    const game = activeGame()
    expect(game).toMatch(/^[a-f0-9-]{36}$/)

    await test.step('interrumpir el socket de la Mano y recuperar su turno y sus dos cartas', async () => {
      const cards = await readOwnPrivateCards(first.page)
      await disconnectAndWaitForGame(first.page, room)
      await expect(paso(first)).toBeVisible({ timeout: 12_000 })
      expect((await turno(players)).index).toBe(first.index)
      expect(await readOwnPrivateCards(first.page)).toEqual(cards)
      expect(await assertPrivateCardsIsolated(players, 2)).toBe(true)
      expect(activeGame()).toBe(game)
      expect(getWallets(ids)).toEqual(before)
    })

    await pasar(first)
    const winner = await turno(players)
    await bet5000ByUI(winner.page)
    await expect(paso(winner)).toBeHidden()
    const third = await turno(players)
    expect(new Set([first.index, winner.index, third.index]).size).toBe(3)
    await pasar(third)
    await pasar(first)
    const after = { ...before }
    after[winner.userId] += 400_000
    after[first.userId] -= 200_000
    after[third.userId] -= 200_000
    const receipts = () => psqlQuery(`select count(*) from public.pique_restart_settlements
      where game_id=:'game'::uuid and winner_id=:'winner'::uuid and refund_cents=500000
        and banda_total_cents=400000 and pending_total_cents=0`, { game, winner: winner.userId })
    await test.step('pagar una sola banda y saltar al cobrador en la rotación', async () => {
      await expect.poll(receipts, { timeout: 15_000 }).toBe('1')
      expect(getWallets(ids)).toEqual(after)
      expect((await turno(players)).index).toBe(third.index)
      expect(await assertPrivateCardsIsolated(players, 2)).toBe(true)
    })

    await test.step('expulsar desde el panel y conservar la liquidación anterior', async () => {
      const next = activeGame()
      await bet5000ByUI(third.page)
      await expect.poll(() => getWallets(ids)[third.userId]).toBe(after[third.userId] - 500_000)
      const prior = getLedgerForGame(next).length
      await admin.goto('/admin/tables')
      const target = admin.getByRole('listitem').filter({ hasText: winner.username })
      await expect(target).toHaveCount(1)
      await expect(admin.getByAltText(/^[1-7] de /)).toHaveCount(0)
      admin.once('dialog', dialog => dialog.accept())
      await target.getByRole('button', { name: 'Expulsar jugador' }).click()
      await expect.poll(() => psqlQuery('select count(*) from public.game_hand_cancellations where game_id=:\'game\'::uuid',
        { game: next }), { timeout: 30_000 }).toBe('1')
      expect(activeGame()).toBe('')
      expect(getLedgerForGame(next).slice(prior)).toEqual([
        expect.objectContaining({ type: 'refund', direction: 'credit', user_id: third.userId, amount_cents: 500_000 }),
      ])
      expect(getWallets(ids)).toEqual(after)
      expect(receipts()).toBe('1')
      await expect(winner.page.getByText(/ya no ocupas un asiento/i)).toBeVisible({ timeout: 20_000 })
      for (const player of [first, third]) await expect(player.page.getByTestId('waiting-room')).toBeVisible()
    })
  } finally {
    await Promise.all([admin.close(), ...players.map(player => player.context.close())])
  }
})
