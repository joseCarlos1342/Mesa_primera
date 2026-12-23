import { expect, test } from '@playwright/test'
import {
  assertLocalTargetsOnly,
  clickReadyByUI,
  createLocalPlayers,
  enterTableByUI,
  getKnownGameIds,
  getWallets,
  leaveTableByUI,
  openTableCard,
  playHandByUI,
  seatPlayerByUI,
  seedLocalTable,
  verifyHandMCI,
  type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
})

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 12 · ID-36 (Mesa de 2 en Playwright local) @multiplayer', () => {
  test('ID-36: mínimo inicial de 3, primera mano legal, salida del tercero y manos con N=2 (fold-out mostrar y ocultar + showdown disputado)', async ({
    browser,
  }) => {
    test.setTimeout(480_000)
    assertLocalTargetsOnly()

    const tag = `l12_${Date.now().toString(36)}`
    const { name: tableName } = await seedLocalTable(`QA Lote 12 ${tag}`)
    const players: QaPlayer[] = await createLocalPlayers(browser, 3, tag, 10_000_000)

    try {
      // Limitar cada interacción para que un control inaccesible falle en su propia mano.
      for (const { page } of players) page.setDefaultTimeout(10_000)
      const [p1, p2, p3] = players
      const allIds = players.map((p) => p.userId)

      // ── 1. Dos jugadores solos NO arrancan la primera mano por defecto ──
      const roomId = await seatPlayerByUI(p1, tableName)
      expect(await seatPlayerByUI(p2, tableName)).toBe(roomId)

      // Dejar al tercero en el lobby antes de marcar listos. Compilar el lobby
      // en Next dev puede recargar las mesas abiertas y desconectar a los dos.
      const thirdCard = await openTableCard(p3, tableName)
      const walletsInitial = getWallets(allIds)
      const gamesBefore = getKnownGameIds(allIds)

      await Promise.all([clickReadyByUI(p1), clickReadyByUI(p2)])

      await expect(p1.page.getByText(/falta 1 jugador para empezar \(mínimo 3\)/i)).toBeVisible({
        timeout: 10_000,
      })
      await expect(p2.page.getByText(/falta 1 jugador para empezar \(mínimo 3\)/i)).toBeVisible({
        timeout: 10_000,
      })
      await expect(p1.page.getByTestId('waiting-countdown')).toBeHidden()
      expect(getKnownGameIds(allIds)).toEqual(gamesBefore)
      expect(getWallets(allIds)).toEqual(walletsInitial)

      // ── 2. Entra el tercero por UI y se juega la primera mano legal (fold-out en 4 cartas) ──
      expect(await enterTableByUI(thirdCard)).toBe(roomId)
      await test.step('Los tres ven la misma mesa antes de iniciar la cuenta', async () => {
        await Promise.all(players.map(async ({ page }) => {
          const seats = page.locator('[data-testid^="waiting-player-"]')
          await expect(seats).toHaveCount(3)
          for (const player of players) {
            await expect(seats.filter({ hasText: player.username })).toHaveAttribute('data-ready', String(player !== p3))
          }
        }))
        await Promise.all([
          ...players.map(({ page }) => expect(page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })),
          clickReadyByUI(p3),
        ])
      })

      const hand1Trace = await test.step('Apertura con tres jugadores', () =>
        playHandByUI([p1, p2, p3], 'quick-fold'),
      )
      expect(hand1Trace.privacyChecksPassed).toBeGreaterThanOrEqual(1)

      const hand1 = await verifyHandMCI({
        expectedDeal: 12,
        previousGameIds: gamesBefore,
        players: [p1, p2, p3],
        walletsBefore: walletsInitial,
        expectReplay: false,
      })

      // ── 3. Salida del tercero en lobby → quedan 2 asientos (siguiente mano sí arranca con 2) ──
      await leaveTableByUI(p3)
      await expect(p1.page.locator('[data-testid^="waiting-player-"]')).toHaveCount(2, {
        timeout: 15_000,
      })
      await expect(p2.page.locator('[data-testid^="waiting-player-"]')).toHaveCount(2, {
        timeout: 15_000,
      })

      // ── 4. Segunda mano con N=2: fold-out en Guerra → SHOWDOWN_WAIT (Mostrar → ShowdownCinematic + Cerrar concurrente) ──
      const twoIds = [p1.userId, p2.userId]
      const gamesBeforeHand2 = getKnownGameIds(twoIds)
      const walletsBeforeHand2 = getWallets(twoIds)

      await Promise.all([clickReadyByUI(p1), clickReadyByUI(p2)])
      await expect(p1.page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

      const hand2Trace = await test.step('Mostrar tras el retiro del rival', () =>
        playHandByUI([p1, p2], 'fold-show'),
      )
      expect(hand2Trace.discardedPlayers.size).toBe(2)
      expect(hand2Trace.sawShowdownWait).toBe(true)
      expect(hand2Trace.sawShowdownCinematic).toBe(true)
      expect(hand2Trace.privacyChecksPassed).toBeGreaterThanOrEqual(1)

      const hand2 = await verifyHandMCI({
        expectedDeal: '12-dos',
        expectedGuerra: 'canto',
        previousGameIds: gamesBeforeHand2,
        players: [p1, p2],
        walletsBefore: walletsBeforeHand2,
        expectReplay: true,
      })
      expect(hand2.gameId).not.toBe(hand1.gameId)

      // ── 5. Tercera mano con N=2: fold-out en Guerra → SHOWDOWN_WAIT (No Mostrar → LOBBY sin revelar) ──
      const gamesBeforeHand3 = getKnownGameIds(twoIds)
      const walletsBeforeHand3 = getWallets(twoIds)

      await Promise.all([clickReadyByUI(p1), clickReadyByUI(p2)])
      await expect(p1.page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

      const hand3Trace = await test.step('Ocultar tras el retiro del rival', () =>
        playHandByUI([p1, p2], 'fold-hide'),
      )
      expect(hand3Trace.discardedPlayers.size).toBe(2)
      expect(hand3Trace.sawShowdownWait).toBe(true)
      expect(hand3Trace.sawShowdownCinematic).toBe(false)
      expect(hand3Trace.privacyChecksPassed).toBeGreaterThanOrEqual(1)

      const hand3 = await verifyHandMCI({
        expectedDeal: '12-dos',
        expectedGuerra: 'canto',
        previousGameIds: gamesBeforeHand3,
        players: [p1, p2],
        walletsBefore: walletsBeforeHand3,
        expectReplay: true,
      })
      expect(hand3.gameId).not.toBe(hand2.gameId)

      // ── 6. Cuarta mano con N=2: descarte + Guerra igualada + showdown disputado + Cerrar concurrente ──
      const gamesBeforeHand4 = getKnownGameIds(twoIds)
      const walletsBeforeHand4 = getWallets(twoIds)

      await Promise.all([clickReadyByUI(p1), clickReadyByUI(p2)])
      await expect(p1.page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

      const hand4Trace = await test.step('Disputar y cerrar a la vez', () =>
        playHandByUI([p1, p2], 'disputed-showdown'),
      )
      expect(hand4Trace.discardedPlayers.size).toBe(2)
      expect(hand4Trace.sawShowdownCinematic).toBe(true)
      expect(hand4Trace.privacyChecksPassed).toBeGreaterThanOrEqual(1)

      const hand4 = await verifyHandMCI({
        expectedDeal: '12-dos',
        expectedGuerra: 'igualada',
        previousGameIds: gamesBeforeHand4,
        players: [p1, p2],
        walletsBefore: walletsBeforeHand4,
        expectReplay: true,
      })
      expect(hand4.gameId).not.toBe(hand3.gameId)
      // Comprobar aportes exactos por jugador (pique 500k + GUERRA 500k + CANTICOS 500k = 1.500.000 c/u → pozo 3.000.000)
      // y una única liquidación en el ledger sin cargos ni pagos repetidos.
      const hand4BetsByUser = twoIds.map((uid) =>
        hand4.ledgerRows
          .filter((r) => r.user_id === uid && r.type === 'bet' && r.direction === 'debit')
          .reduce((acc, r) => acc + Number(r.amount_cents), 0),
      )
      expect(hand4BetsByUser).toEqual([1_500_000, 1_500_000])
      const hand4Wins = hand4.ledgerRows.filter((r) => r.type === 'win' && r.direction === 'credit')
      expect(hand4Wins.length).toBeGreaterThanOrEqual(1)
      expect(hand4Wins.length).toBeLessThanOrEqual(2)
      expect(hand4Wins.reduce((acc, r) => acc + Number(r.amount_cents), 0)).toBe(3_000_000)
      // Con 1 ganador neto (+1.500.000 de ganancia), rake = 5 % = 75.000; si empatan, rake = 0.
      if (process.env.E2E_SCRIPTED_DEALS === 'local') {
        expect(hand4Wins).toHaveLength(1)
        expect(hand4Wins[0].user_id).toBe(hand4Trace.chivoUserId)
        expect(hand4.rakeCents).toBe(75_000)
      } else if (hand4Wins.length === 1) {
        expect(hand4.rakeCents).toBe(75_000)
      } else {
        expect(hand4.rakeCents).toBe(0)
      }
    } finally {
      await Promise.all(players.map((p) => p.context.close().catch(() => undefined)))
    }
  })
})
