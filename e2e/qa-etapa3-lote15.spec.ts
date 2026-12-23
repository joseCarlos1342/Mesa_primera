import { expect, test } from '@playwright/test'
import {
  assertLocalTargetsOnly,
  limiteDeManos,
  assertPrivateCardsIsolated,
  clickReadyByUI,
  createLocalPlayers,
  dismissShowdownConcurrently,
  getKnownGameIds,
  getWallets,
  LOCAL_GAME_SERVER_URL,
  LOCAL_INTERNAL_SECRET,
  readOwnPrivateCards,
  seatPlayerByUI,
  seedLocalTable,
  waitForHandSignal,
  verifyHandMCI,
  type QaPlayer,
} from './helpers/qa-etapa3'

test.use({
  channel: 'chromium',
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
})

// Contar lo que sale realmente por el WebSocket, incluso si el motor
// descarta un duplicado sin generar un segundo asiento contable.
const saldosSent = new WeakMap<QaPlayer, number>()

const CARD_POINTS: Record<number, number> = {
  1: 16,
  2: 12,
  3: 13,
  4: 14,
  5: 15,
  6: 18,
  7: 21,
}

function evalPrimeraHand(cards: string[]): { rank: number; points: number } {
  const parsed = cards.map((c) => {
    const [v, s] = c.split('-')
    return { v: Number(v), s }
  })
  const suitTotals: Record<string, number> = {}
  for (const c of parsed) {
    suitTotals[c.s] = (suitTotals[c.s] || 0) + (CARD_POINTS[c.v] || 0)
  }
  const maxSuitPoints = Math.max(0, ...Object.values(suitTotals))
  if (parsed.length < 4) return { rank: 1, points: maxSuitPoints }
  const suits = new Set(parsed.map((c) => c.s))
  if (suits.size === 1) return { rank: 4, points: maxSuitPoints } // SEGUNDA
  for (const s of suits) {
    const vals = new Set(parsed.filter((c) => c.s === s).map((c) => c.v))
    if (vals.has(1) && vals.has(6) && vals.has(7)) return { rank: 3, points: maxSuitPoints } // CHIVO
  }
  if (suits.size === 4) {
    const total = parsed.reduce((acc, c) => acc + (CARD_POINTS[c.v] || 0), 0)
    return { rank: 2, points: total } // PRIMERA
  }
  return { rank: 1, points: maxSuitPoints } // NINGUNA
}

function compareHands(a: { rank: number; points: number }, b: { rank: number; points: number }): number {
  if (a.rank !== b.rank) return a.rank - b.rank
  return a.points - b.points
}

async function betDenom(player: QaPlayer, label: '5k' | '50k', confirmRegex: RegExp): Promise<void> {
  const { page } = player
  const chip = page.locator('button[data-chip-shape="casino-plate"]', { hasText: new RegExp(`^${label}$`, 'i') }).first()
  await expect(chip).toBeVisible({ timeout: 10_000 })
  await chip.click()
  const plusBtn = page.getByRole('button', { name: /^\+$/ }).first()
  await expect(plusBtn).toBeVisible({ timeout: 5_000 })
  await plusBtn.click()
  const confirmBtn = page.getByRole('button', { name: confirmRegex }).first()
  await expect(confirmBtn).toBeVisible({ timeout: 5_000 })
  await confirmBtn.click()
}

interface L15HandResult {
  checkedPrivacyMidHand: boolean
  allInHeroUsername: string
  allInHeroUserId: string
  foldedContributorUserIds: string[]
  confirmedSaldos: boolean
  sawShowdown: boolean
}

async function playLote15Hand(
  players: QaPlayer[],
  shortStackIds: Set<string>,
  deepStackIds: Set<string>,
): Promise<L15HandResult> {
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const discarded = new Set<string>()
  let checkedPrivacyMidHand = false
  let opened4CardBet = false
  let openedGuerra50k = false
  let openedCanticos5k = false
  let allInHero: QaPlayer | null = null
  const foldedContributors = new Set<string>()
  let confirmedSaldos = false
  let sawShowdown = false

  const deadline = Date.now() + 240_000

  while (Date.now() < deadline) {
    const waiting = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waiting.every(Boolean)) {
      return {
        checkedPrivacyMidHand,
        allInHeroUsername: allInHero?.username ?? '',
        allInHeroUserId: allInHero?.userId ?? '',
        foldedContributorUserIds: Array.from(foldedContributors),
        confirmedSaldos,
        sawShowdown,
      }
    }

    // Showdown overlay.
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      sawShowdown = true
      await Promise.all(
        players.map((p) =>
          expect(p.page.getByRole('button', { name: /^cerrar$/i })).toBeVisible({ timeout: 15_000 }),
        ),
      )
      // SHOWDOWN empieza antes de que la base confirme los premios. La
      // revelación se publica después, en otro parche de Colyseus.
      expect(foldedContributors.size).toBe(2)
      await Promise.all(players.map(async ({ page }) => {
        const overlay = page.getByRole('region', { name: 'Resultado de la mano' })
        const cards = overlay.locator('img[alt*=" de "]')
        await expect(cards).toHaveCount(12, { timeout: 15_000 })
        for (const player of players) {
          const row = overlay.getByRole('listitem').filter({ hasText: player.username })
          await expect(row).toHaveCount(1)
          const folded = foldedContributors.has(player.userId)
          await expect(row.locator('img[alt*=" de "]')).toHaveCount(folded ? 0 : 4)
          if (folded) await expect(row.getByText('Retirado')).toBeVisible()
        }
        const ids = await cards.evaluateAll(images => images.map(image => image.getAttribute('alt')))
        expect(new Set(ids).size).toBe(12)
      }))

      // Los cinco clientes cierran tras comprobar las cartas de cada asiento.
      await dismissShowdownConcurrently(players)
      continue
    }

    // SHOWDOWN_WAIT o PiqueRevealOverlay si llegasen a aparecer.
    let acted = false
    for (const p of players) {
      const showBtn = p.page.getByRole('button', { name: /^mostrar$/i })
      if (await showBtn.isVisible().catch(() => false)) {
        await showBtn.click()
        await expect(showBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const contBtn = p.page.getByRole('button', { name: /^continuar$/i })
      if (await contBtn.isVisible().catch(() => false)) {
        await contBtn.click()
        await expect(contBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
    }
    if (acted) continue

    // Privacidad de cartas entre los 5 contextos antes del descarte.
    if (!checkedPrivacyMidHand && discarded.size === 0) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyMidHand = true
      }
    }

    // Tras completar los 5 descartes, esperar explícitamente a que las 5 manos tengan 4 cartas antes de elegir al héroe.
    if (!allInHero && discarded.size === players.length) {
      let hands: string[][] = []
      await expect
        .poll(async () => {
          hands = await Promise.all(players.map((p) => readOwnPrivateCards(p.page)))
          return hands.every((h) => h.length === 4)
        }, { timeout: 25_000 })
        .toBe(true)
      const shortCandidates = players
        .map((p, idx) => ({ player: p, eval: evalPrimeraHand(hands[idx]) }))
        .filter((item) => shortStackIds.has(item.player.userId))
        .sort((a, b) => compareHands(b.eval, a.eval))
      allInHero = shortCandidates[0].player
    }

    for (const p of players) {
      const { page } = p

      // Prompts auxiliares (no deberían dispararse en este guion, pero se manejan de forma segura).
      const pasarValBtn = page.getByRole('button', { name: /^pasar$/i })
      if (await pasarValBtn.isVisible().catch(() => false)) {
        await pasarValBtn.click()
        await expect(pasarValBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const noCantarBtn = page.getByRole('button', { name: /^no cantar$|^no llevo$/i })
      if (await noCantarBtn.isVisible().catch(() => false)) {
        await noCantarBtn.click()
        await expect(noCantarBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const declareBtn = page.getByRole('button', { name: /^tengo |^no tengo juego$|^llevo juego$/i }).first()
      if (await declareBtn.isVisible().catch(() => false)) {
        await declareBtn.click()
        await expect(declareBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DESCARTE: cada uno de los 5 descarta 1 carta.
      const discardBanner = page.getByText(/selecciona las cartas que vas a botar/i)
      if (await discardBanner.isVisible().catch(() => false)) {
        const ownCard = page
          .locator('[data-testid="player-hud"]')
          .locator('xpath=../..')
          .locator('img[alt$=" de O"], img[alt$=" de C"], img[alt$=" de E"], img[alt$=" de B"]')
          .first()
        await expect(ownCard).toBeVisible({ timeout: 10_000 })
        await ownCard.click()
        const botarBtn = page.getByRole('button', { name: /^botar 1$/i })
        await expect(botarBtn).toBeVisible({ timeout: 5_000 })
        await botarBtn.click()
        await expect(discardBanner).toBeHidden({ timeout: 10_000 })
        discarded.add(p.username)
        acted = true
        break
      }

      // PIQUE fijo ("VOY $...").
      const voyFixedBtn = page.getByRole('button', { name: /^(voy|igualar)\s*\$/i }).first()
      if (await voyFixedBtn.isVisible().catch(() => false)) {
        await voyFixedBtn.click()
        await expect(voyFixedBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // Turno normal de apuestas.
      const pasoBtn = page.getByRole('button', { name: /^paso$/i })
      if (await pasoBtn.isVisible().catch(() => false)) {
        const irCallBtn = page.getByRole('button', { name: /^ir\s+[\d.,]+$/i }).first()
        const hasCallBtn = await irCallBtn.isVisible().catch(() => false)
        const ownCount = (await readOwnPrivateCards(page)).length

        if (ownCount === 2) {
          // PIQUE: Mano abre $5.000.
          await betDenom(p, '5k', /^IR!\s*\$5[.,]000/i)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (discarded.size === 0) {
          // APUESTA_4_CARTAS: todos aportan $5.000 al pozo principal (incluidos futuros retirados).
          if (!opened4CardBet && !hasCallBtn) {
            opened4CardBet = true
            await betDenom(p, '5k', /^IR!\s*\$5[.,]000/i)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (!openedGuerra50k) {
          // GUERRA antes de abrir $50.000: los short stacks hacen check; el primer deep stack abre $50.000.
          if (deepStackIds.has(p.userId) && !hasCallBtn) {
            openedGuerra50k = true
            await betDenom(p, '50k', /^IR!\s*\$50[.,]000/i)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (shortStackIds.has(p.userId)) {
          // Frente a la apuesta de $50.000: el allInHero hace Resto ($45.000); los otros 2 short stacks se retiran como contribuyentes.
          if (allInHero && p.userId === allInHero.userId) {
            // E-018 de estable. Cancelar conserva tanto el turno como el saldo.
            const saldos = page.getByRole('button', { name: 'Saldos', exact: true })
            const dialog = page.getByRole('dialog', { name: '¿Quieres ir con todo?' })
            const amount = /^Apostarás \$\s*45\.000 de tu saldo disponible\.$/
            await saldos.click()
            await expect(dialog).toHaveAccessibleDescription(amount)
            await dialog.getByRole('button', { name: 'Cancelar' }).filter({ hasText: 'Cancelar' }).click()
            await expect(dialog).toBeHidden()
            await expect(saldos).toBeEnabled()
            expect(saldosSent.get(p)).toBe(0)
            expect(getWallets([p.userId])[p.userId]).toBe(4_500_000)

            await saldos.click()
            await expect(dialog).toHaveAccessibleDescription(amount)
            await dialog.getByRole('button', { name: 'Sí, ir con todo' }).click()
            await expect(dialog).toBeHidden()
            confirmedSaldos = true
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            foldedContributors.add(p.userId)
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (hasCallBtn) {
          // Deep stack iguala $50.000 en GUERRA o $5.000 en CANTICOS.
          await irCallBtn.click()
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (!openedCanticos5k && deepStackIds.has(p.userId)) {
          // CANTICOS: un deep stack abre $5.000 para ampliar el pozo lateral e ir directo a SHOWDOWN.
          openedCanticos5k = true
          await betDenom(p, '5k', /^IR!\s*\$5[.,]000/i)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else {
          await pasoBtn.click()
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        }
        acted = true
        break
      }
    }

    if (!acted) {
      await waitForHandSignal(players, deadline)
    }
  }

  throw new Error('Tiempo agotado esperando cierre de mano en Lote 15')
}

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 15 · ID-39 (Mesa de 5 en Playwright local) @multiplayer', () => {
  test('ID-39: All-in desigual, retirados contribuyentes, pozo principal y lateral con ganadores distintos y conciliación contra recibos M/C/I', async ({
    browser,
  }) => {
    test.setTimeout(600_000)
    assertLocalTargetsOnly()

    let verifiedDistinctPotWinners = false

    // 3 short stacks ($55.000) + 2 deep stacks ($300.000).
    // El short stack con mejor mano tras DESCARTE va all-in ($45.000 < $50.000) → 60% de prob. de ganar
    // el principal mientras uno de los 2 deep stacks gana el lateral (en <=6 intentos: >99.6%).
    for (let attempt = 1; attempt <= limiteDeManos(6) && !verifiedDistinctPotWinners; attempt++) {
      const tag = `l15_${Date.now().toString(36)}_${attempt}`
      const { name: tableName } = await seedLocalTable(`QA Lote 15 ${tag}`)
      const players = await createLocalPlayers(browser, 5, tag, [
        5_500_000,
        5_500_000,
        5_500_000,
        30_000_000,
        30_000_000,
      ])

      try {
        const shortStackIds = new Set(players.slice(0, 3).map((p) => p.userId))
        const deepStackIds = new Set(players.slice(3, 5).map((p) => p.userId))
        const allIds = players.map((p) => p.userId)

        for (const player of players) {
          saldosSent.set(player, 0)
          player.page.on('websocket', socket => {
            if (new URL(socket.url()).port !== new URL(LOCAL_GAME_SERVER_URL).port) return
            socket.on('framesent', ({ payload }) => {
              if (payload.includes('action') && payload.includes('saldos')) {
                saldosSent.set(player, (saldosSent.get(player) ?? 0) + 1)
              }
            })
          })
        }
        const roomId = await seatPlayerByUI(players[0], tableName)
        for (let i = 1; i < players.length; i++) {
          expect(await seatPlayerByUI(players[i], tableName)).toBe(roomId)
        }

        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        await Promise.all(players.map((p) => clickReadyByUI(p)))
        await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

        const handTrace = await playLote15Hand(players, shortStackIds, deepStackIds)

        expect(handTrace.checkedPrivacyMidHand, 'No se completó la verificación de privacidad entre navegadores').toBe(true)
        expect(handTrace.confirmedSaldos).toBe(true)
        for (const player of players) {
          expect(saldosSent.get(player)).toBe(player.userId === handTrace.allInHeroUserId ? 1 : 0)
        }
        expect(handTrace.sawShowdown).toBe(true)
        expect(handTrace.foldedContributorUserIds.length).toBe(2)

        const mci = await verifyHandMCI({
          expectedDeal: 15,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        })

        // Verificar recibo de all-in desigual ($45.000 llevando el saldo previo al showdown a 0).
        const heroDebits = mci.ledgerRows.filter(
          (r) => r.user_id === handTrace.allInHeroUserId && r.direction === 'debit' && r.type === 'bet',
        )
        const allIn = heroDebits.filter((r) => Number(r.amount_cents) === 4_500_000)
        expect(allIn).toHaveLength(1)
        expect(Number(allIn[0].balance_before_cents)).toBe(4_500_000)
        expect(Number(allIn[0].balance_after_cents)).toBe(0)

        // Verificar que los 2 retirados contribuyentes aportaron en PIQUE y APUESTA_4_CARTAS (1.000.000 c/u) y no recibieron premio.
        for (const foldedId of handTrace.foldedContributorUserIds) {
          const foldedBets = mci.ledgerRows
            .filter((r) => r.user_id === foldedId && r.type === 'bet' && r.direction === 'debit')
            .reduce((acc, r) => acc + Number(r.amount_cents), 0)
          expect(foldedBets).toBe(1_000_000)
          const foldedWins = mci.ledgerRows.filter((r) => r.user_id === foldedId && r.type === 'win')
          expect(foldedWins.length).toBe(0)
        }

        // Contrastar pot_breakdown del replay privado contra los recibos del ledger.
        const replayRes = await fetch(`${LOCAL_GAME_SERVER_URL}/api/replays/${mci.gameId}`, {
          headers: { 'x-internal-secret': LOCAL_INTERNAL_SECRET },
        })
        expect(replayRes.ok).toBe(true)
        const replayBody = (await replayRes.json()) as {
          data?: {
            players?: Array<{ userId?: string; sessionId?: string }>
            pot_breakdown?: {
              totalPot: number
              payout: number
              rake: number
              sidePots: Array<{ winnerId: string; potAmount: number; payout: number; rake: number }>
            }
          }
        }
        const potBreakdown = replayBody.data?.pot_breakdown
        const sessionToUser = new Map(
          (replayBody.data?.players ?? [])
            .filter((pl) => pl.sessionId && pl.userId)
            .map((pl) => [pl.sessionId!, pl.userId!]),
        )
        expect(potBreakdown).toBeTruthy()
        expect(potBreakdown!.sidePots.length).toBeGreaterThanOrEqual(2)
        expect(potBreakdown!.totalPot).toBe(20_500_000)
        expect(potBreakdown!.rake).toBe(mci.rakeCents)
        expect(potBreakdown!.sidePots.reduce((acc, sp) => acc + sp.potAmount, 0)).toBe(potBreakdown!.totalPot)
        expect(potBreakdown!.sidePots.reduce((acc, sp) => acc + sp.rake, 0)).toBe(potBreakdown!.rake)
        expect(potBreakdown!.sidePots.reduce((acc, sp) => acc + sp.payout, 0)).toBe(potBreakdown!.payout)
        expect(potBreakdown!.payout + potBreakdown!.rake).toBe(potBreakdown!.totalPot)

        // Verificar si principal y lateral tuvieron ganadores distintos y conciliar cada pozo del replay contra el ledger.
        const winRows = mci.ledgerRows.filter((r) => r.type === 'win' && r.direction === 'credit')
        const distinctWinnerIds = new Set(winRows.map((r) => r.user_id))
        const totalBetDebits = mci.ledgerRows
          .filter((r) => r.type === 'bet' && r.direction === 'debit')
          .reduce((acc, r) => acc + Number(r.amount_cents), 0)
        const totalWinCredits = winRows.reduce((acc, r) => acc + Number(r.amount_cents), 0)
        expect(totalWinCredits).toBe(totalBetDebits)

        const replayPotByUser = new Map<string, number>()
        for (const sp of potBreakdown!.sidePots) {
          const uid = sessionToUser.get(sp.winnerId)
          if (uid) replayPotByUser.set(uid, (replayPotByUser.get(uid) ?? 0) + sp.potAmount)
        }
        for (const [uid, replayGross] of replayPotByUser.entries()) {
          const ledgerGross = winRows
            .filter((r) => r.user_id === uid)
            .reduce((acc, r) => acc + Number(r.amount_cents), 0)
          expect(ledgerGross).toBe(replayGross)
        }

        const heroWin = winRows
          .filter((r) => r.user_id === handTrace.allInHeroUserId)
          .reduce((acc, r) => acc + Number(r.amount_cents), 0)
        const sideWin = winRows
          .filter((r) => deepStackIds.has(r.user_id))
          .reduce((acc, r) => acc + Number(r.amount_cents), 0)
        const mainWinnerUid = sessionToUser.get(potBreakdown!.sidePots[0].winnerId)
        const lateralWinnerUid = sessionToUser.get(potBreakdown!.sidePots[potBreakdown!.sidePots.length - 1].winnerId)

        if (
          distinctWinnerIds.size >= 2 &&
          mainWinnerUid === handTrace.allInHeroUserId &&
          lateralWinnerUid &&
          deepStackIds.has(lateralWinnerUid) &&
          heroWin === 18_500_000 &&
          sideWin === 2_000_000
        ) {
          verifiedDistinctPotWinners = true
        }
      } finally {
        await Promise.all(players.map((p) => p.context.close().catch(() => undefined)))
      }
    }

    expect(
      verifiedDistinctPotWinners,
      'No se logró una mano con ganador del pozo principal (all-in) distinto al ganador del pozo lateral',
    ).toBe(true)
  })
})
