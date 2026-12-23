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

function hasJuego(cards: string[]): boolean {
  if (cards.length !== 4) return false
  const parsed = cards.map((c) => {
    const [v, s] = c.split('-')
    return { v: Number(v), s }
  })
  const suits = new Set(parsed.map((c) => c.s))
  if (suits.size === 1 || suits.size === 4) return true
  for (const s of suits) {
    const vals = new Set(parsed.filter((c) => c.s === s).map((c) => c.v))
    if (vals.has(1) && vals.has(6) && vals.has(7)) return true
  }
  return false
}

/** Elige índices de descarte óptimos para conservar CHIVO o buscar PRIMERA (maximiza probabilidad natural de >=2 juegos). */
function chooseSmartDiscardIndices(cards: string[]): number[] {
  if (cards.length !== 4) return [0]
  const parsed = cards.map((c, idx) => {
    const [v, s] = c.split('-')
    return { v: Number(v), s, idx }
  })
  const bySuit = new Map<string, typeof parsed>()
  for (const card of parsed) {
    const list = bySuit.get(card.s) ?? []
    list.push(card)
    bySuit.set(card.s, list)
  }
  // 1) Si ya lleva CHIVO (1, 6, 7 del mismo palo), descartar la 4.ª carta para conservar CHIVO 100%.
  for (const group of bySuit.values()) {
    const chivoCore = group.filter((c) => c.v === 1 || c.v === 6 || c.v === 7)
    if (chivoCore.length === 3) {
      const coreSet = new Set(chivoCore.map((c) => c.idx))
      const odd = parsed.find((c) => !coreSet.has(c.idx))
      if (odd) return [odd.idx]
    }
  }
  const groups = Array.from(bySuit.values()).sort((a, b) => b.length - a.length)
  // 2) 3 palos distintos (2+1+1): descartar 1 carta del palo repetido.
  if (groups.length === 3) {
    return [groups[0][0].idx]
  }
  // 3) 2 palos (2+2 o 3+1): descartar 2 repetidas para quedarse con 2 palos distintos y robar 2 cartas.
  if (groups.length === 2) {
    if (groups[0].length === 3) return [groups[0][0].idx, groups[0][1].idx]
    return [groups[0][0].idx, groups[1][0].idx]
  }
  // 4) 4 palos distintos (PRIMERA) o 4 del mismo palo (SEGUNDA): descartar 1 carta.
  return [0]
}

async function bet5000(player: QaPlayer): Promise<void> {
  const { page } = player
  const chip5k = page.locator('button[data-chip-shape="casino-plate"]', { hasText: /^5k$/i }).first()
  await expect(chip5k).toBeVisible({ timeout: 10_000 })
  await chip5k.click()
  const plusBtn = page.getByRole('button', { name: /^\+$/ }).first()
  await expect(plusBtn).toBeVisible({ timeout: 5_000 })
  await plusBtn.click()
  const confirmBtn = page.getByRole('button', { name: /^IR!\s+5\.000$/i }).first()
  await expect(confirmBtn).toBeVisible({ timeout: 5_000 })
  await confirmBtn.click()
}

type L17Mode = 'exhausted-guerra-juego' | 'mano-permanent-fold'

interface L17HandResult {
  checkedAll28Privacy: boolean
  discardedCount: number
  verifiedRetainedCardsAfterDiscard: boolean
  sawManoPermanentFold: boolean
  manoFoldedCardsCollected: boolean
  manoRemainedOutAfterFold: boolean
  validDeclarants: string[]
  sawGuerraJuegoBetting: boolean
  sawShowdown: boolean
}

async function playLote17Hand(players: QaPlayer[], mode: L17Mode): Promise<L17HandResult> {
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const res: L17HandResult = {
    checkedAll28Privacy: false,
    discardedCount: 0,
    verifiedRetainedCardsAfterDiscard: false,
    sawManoPermanentFold: false,
    manoFoldedCardsCollected: false,
    manoRemainedOutAfterFold: true,
    validDeclarants: [],
    sawGuerraJuegoBetting: false,
    sawShowdown: false,
  }

  let manoPlayer: QaPlayer | null = null
  let manoPermanentlyFoldedUserId: string | null = null
  const keptCardsByUser = new Map<string, string[]>()
  let opened4CardBet = false
  let openedGuerraBet = false
  let guerraCalls = 0
  let openedCanticosBet = false
  let declarersActed = 0
  let openedGuerraJuegoBet = false
  let evaluatedJuegosAfterDiscard = false
  let hasAtLeastTwoJuegos = false
  const discarded = new Set<string>()

  const deadline = Date.now() + 270_000

  while (Date.now() < deadline) {
    const waiting = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waiting.every(Boolean)) {
      res.discardedCount = discarded.size
      return res
    }

    // Showdown overlay + cierre concurrente desde las 7 pantallas.
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      res.sawShowdown = true
      await dismissShowdownConcurrently(players)
      continue
    }

    // SHOWDOWN_WAIT o PiqueRevealOverlay si aparecen.
    let acted = false
    for (const p of players) {
      const showBtn = p.page.getByRole('button', { name: /^mostrar$/i })
      const hideBtn = p.page.getByRole('button', { name: /^no mostrar$/i })
      if (await showBtn.isVisible().catch(() => false)) {
        if (mode === 'exhausted-guerra-juego' && !hasAtLeastTwoJuegos) {
          await hideBtn.click()
        } else {
          await showBtn.click()
        }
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

    // Tras completar el descarte 7/7 en modo exhausted-guerra-juego, comprobar conservación de retenidas y reposición real.
    if (mode === 'exhausted-guerra-juego' && !evaluatedJuegosAfterDiscard && discarded.size === players.length) {
      const hands = await Promise.all(players.map((p) => readOwnPrivateCards(p.page)))
      if (hands.every((h) => h.length === 4)) {
        evaluatedJuegosAfterDiscard = true
        for (let i = 0; i < players.length; i++) {
          const kept = keptCardsByUser.get(players[i].userId) ?? []
          for (const card of kept) {
            expect(hands[i], `Carta retenida ${card} perdida tras reposición`).toContain(card)
          }
        }
        // Confirmar también que las 28 identidades siguen repartidas sin solape entre los 7 contextos.
        expect(new Set(hands.flat()).size).toBe(28)
        res.verifiedRetainedCardsAfterDiscard = true
        const juegoCount = hands.filter((h) => hasJuego(h)).length
        hasAtLeastTwoJuegos = juegoCount >= 2
      }
    }

    // Privacidad estricta con 7×4 = 28 cartas (toda la baraja repartida, sin filtración entre los 7 navegadores).
    if (!res.checkedAll28Privacy && discarded.size === 0 && !res.sawManoPermanentFold) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        res.checkedAll28Privacy = true
      }
    }

    for (const p of players) {
      const { page } = p

      // Prompts auxiliares: en modo mano-permanent-fold, si Mano recibe pasoJuegoChoice pulsa "No cantar" / "No Llevo".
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
        if (mode === 'mano-permanent-fold' && manoPlayer && p.userId === manoPlayer.userId) {
          // Esperar una condición observable: recogida de las 4 cartas de Mano (0) o avance al siguiente turno/descarte (CHIVO conserva 4).
          await expect
            .poll(async () => {
              const count = (await readOwnPrivateCards(manoPlayer!.page)).length
              if (count === 0) return 'collected'
              const othersDiscarding = await Promise.all(
                players
                  .filter((o) => o.userId !== manoPlayer!.userId)
                  .map((o) => o.page.getByText(/selecciona las cartas que vas a botar/i).isVisible().catch(() => false)),
              )
              if (othersDiscarding.some(Boolean)) return 'retained-chivo'
              return 'pending'
            }, { timeout: 10_000 })
            .not.toBe('pending')
          if ((await readOwnPrivateCards(manoPlayer.page)).length === 0) {
            res.manoFoldedCardsCollected = true
            manoPermanentlyFoldedUserId = manoPlayer.userId
          }
        }
        acted = true
        break
      }

      // DECLARAR_JUEGO: botón validado por el servidor ("Tengo <TIPO>" o "No Tengo Juego").
      const tengoBtn = page.getByRole('button', { name: /^tengo |^llevo juego$/i }).first()
      if (await tengoBtn.isVisible().catch(() => false)) {
        declarersActed += 1
        res.validDeclarants.push(p.username)
        await tengoBtn.click()
        await expect(tengoBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const noTengoBtn = page.getByRole('button', { name: /^no tengo juego$/i })
      if (await noTengoBtn.isVisible().catch(() => false)) {
        declarersActed += 1
        await noTengoBtn.click()
        await expect(noTengoBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DESCARTE: en modo exhausted-guerra-juego elegir descarte inteligente para maximizar >=2 juegos naturales.
      const discardBanner = page.getByText(/selecciona las cartas que vas a botar/i)
      if (await discardBanner.isVisible().catch(() => false)) {
        if (manoPermanentlyFoldedUserId && p.userId === manoPermanentlyFoldedUserId) {
          res.manoRemainedOutAfterFold = false
        }
        const ownCards = await readOwnPrivateCards(page)
        const indices = mode === 'exhausted-guerra-juego' ? chooseSmartDiscardIndices(ownCards) : [0]
        const dropSet = new Set(indices)
        keptCardsByUser.set(
          p.userId,
          ownCards.filter((_, idx) => !dropSet.has(idx)),
        )
        const ownCardsLoc = page
          .locator('[data-testid="player-hud"]')
          .locator('xpath=../..')
          .locator('img[alt$=" de O"], img[alt$=" de C"], img[alt$=" de E"], img[alt$=" de B"]')
        await expect(ownCardsLoc).toHaveCount(4, { timeout: 10_000 })
        for (const idx of indices) {
          await ownCardsLoc.nth(idx).click()
        }
        const botarBtn = page.getByRole('button', { name: new RegExp(`^botar ${indices.length}$`, 'i') })
        await expect(botarBtn).toBeVisible({ timeout: 5_000 })
        await botarBtn.click()
        await expect(discardBanner).toBeHidden({ timeout: 10_000 })
        discarded.add(p.username)
        acted = true
        break
      }

      // PIQUE fijo ("VOY $...").
      const voyFixedBtn = page.getByRole('button', { name: /^(voy|igualar)\s+[\d.,]+$/i }).first()
      if (await voyFixedBtn.isVisible().catch(() => false)) {
        await voyFixedBtn.click()
        await expect(voyFixedBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // Turno normal de apuestas.
      const pasoBtn = page.getByRole('button', { name: /^paso$/i })
      if (await pasoBtn.isVisible().catch(() => false)) {
        if (manoPermanentlyFoldedUserId && p.userId === manoPermanentlyFoldedUserId) {
          res.manoRemainedOutAfterFold = false
        }
        const irCallBtn = page.getByRole('button', { name: /^ir\s+[\d.,]+$/i }).first()
        const hasCallBtn = await irCallBtn.isVisible().catch(() => false)
        const ownCount = (await readOwnPrivateCards(page)).length

        if (ownCount === 2) {
          // PIQUE: Mano abre $5.000.
          await bet5000(p)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (discarded.size === 0) {
          // APUESTA_4_CARTAS:
          if (!manoPlayer && !hasCallBtn) {
            manoPlayer = p
            if (mode === 'mano-permanent-fold') {
              // Mano hace check para que el 2.º jugador abra $5.000 y Mano pueda retirarse definitivamente (E-006).
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            } else {
              // Modo baraja agotada (7/7 en DESCARTE): Mano abre $5.000 y los otros 6 igualan.
              opened4CardBet = true
              await bet5000(p)
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else if (!opened4CardBet && !hasCallBtn) {
            opened4CardBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            if (mode === 'mano-permanent-fold' && manoPlayer && p.userId === manoPlayer.userId) {
              // Mano se retira definitivamente en APUESTA_4_CARTAS con N=7 (E-006).
              res.sawManoPermanentFold = true
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
              // Si no tenía juego, sus 4 cartas se recogen inmediatamente (sin prompt).
              const hasPrompt = await page
                .getByRole('button', { name: /^no cantar$|^no llevo$/i })
                .isVisible()
                .catch(() => false)
              if (!hasPrompt) {
                await expect
                  .poll(async () => (await readOwnPrivateCards(manoPlayer!.page)).length, { timeout: 10_000 })
                  .toBe(0)
                res.manoFoldedCardsCollected = true
                manoPermanentlyFoldedUserId = manoPlayer.userId
              }
            } else {
              await irCallBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (declarersActed > 0) {
          // GUERRA_JUEGO tras >=2 declarantes en DECLARAR_JUEGO: apostar e igualar $5.000 hasta SHOWDOWN.
          res.sawGuerraJuegoBetting = true
          if (!openedGuerraJuegoBet && !hasCallBtn) {
            openedGuerraJuegoBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (mode === 'exhausted-guerra-juego') {
          if (!hasAtLeastTwoJuegos) {
            // Fold-out rápido en GUERRA cuando esta mano tiene <2 juegos tras el descarte.
            if (!openedGuerraBet && !hasCallBtn) {
              openedGuerraBet = true
              await bet5000(p)
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            } else {
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else if (!openedGuerraBet && !hasCallBtn) {
            // GUERRA (apuesta $5.000 e igualadas) → CANTICOS (all-check → DECLARAR_JUEGO → GUERRA_JUEGO).
            openedGuerraBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn && guerraCalls < players.length - 1) {
            guerraCalls += 1
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            // CANTICOS: todos check para entrar a DECLARAR_JUEGO.
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else {
          // Modo mano-permanent-fold: disputar GUERRA y CANTICOS con los 6 restantes hasta SHOWDOWN completo.
          if (!openedGuerraBet && !hasCallBtn) {
            openedGuerraBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!openedCanticosBet) {
            openedCanticosBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        }
        acted = true
        break
      }
    }

    if (!acted) {
      await waitForHandSignal(players, deadline)
    }
  }

  throw new Error(`Tiempo agotado esperando cierre de mano en Lote 17 (${mode})`)
}

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 17 · ID-41 (Mesa de 7 en Playwright local) @multiplayer', () => {
  test('ID-41: Ocupación máxima (7/7), baraja agotada y reposición real sin carta de fondo inexistente, retiro definitivo de Mano (E-006), GUERRA_JUEGO, privacidad total y M/C/I', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000)
    assertLocalTargetsOnly()

    const tag = `l17_${Date.now().toString(36)}`
    const { name: tableName } = await seedLocalTable(`QA Lote 17 ${tag}`)
    const players = await createLocalPlayers(browser, 7, tag, 10_000_000)

    try {
      const allIds = players.map((p) => p.userId)
      const roomId = await seatPlayerByUI(players[0], tableName)
      for (let i = 1; i < players.length; i++) {
        expect(await seatPlayerByUI(players[i], tableName)).toBe(roomId)
      }

      // Confirmar ocupación máxima 7/7 en el lobby.
      await expect(players[0].page.locator('[data-testid^="waiting-player-"]')).toHaveCount(7, {
        timeout: 15_000,
      })

      let verifiedExhaustedAndGuerraJuego = false
      let verifiedManoPermanentFold = false

      // Fase A: 7/7 activos hasta DESCARTE (baraja agotada 7×4=28, sin carta de fondo) + GUERRA_JUEGO.
      for (let round = 1; round <= limiteDeManos(8) && !verifiedExhaustedAndGuerraJuego; round++) {
        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        await Promise.all(players.map((p) => clickReadyByUI(p)))
        await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

        const handTrace = await playLote17Hand(players, 'exhausted-guerra-juego')

        expect(handTrace.checkedAll28Privacy).toBe(true)
        expect(handTrace.discardedCount).toBe(7)
        expect(handTrace.verifiedRetainedCardsAfterDiscard).toBe(true)

        await verifyHandMCI({
          expectedDeal: 17,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        })

        if (handTrace.validDeclarants.length >= 2 && handTrace.sawGuerraJuegoBetting && handTrace.sawShowdown) {
          verifiedExhaustedAndGuerraJuego = true
        }
      }

      // Fase B: Variante de retiro definitivo de Mano en APUESTA_4_CARTAS con N=7 (E-006).
      for (let round = 1; round <= limiteDeManos(3) && !verifiedManoPermanentFold; round++) {
        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        await Promise.all(players.map((p) => clickReadyByUI(p)))
        await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

        const handTrace = await playLote17Hand(players, 'mano-permanent-fold')

        expect(handTrace.checkedAll28Privacy).toBe(true)
        expect(handTrace.sawManoPermanentFold).toBe(true)
        expect(handTrace.sawShowdown).toBe(true)

        await verifyHandMCI({
          expectedDeal: 17,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        })

        if (handTrace.manoFoldedCardsCollected && handTrace.discardedCount === 6) {
          expect(handTrace.manoRemainedOutAfterFold, 'Mano no debe volver a recibir turno tras retirarse definitivamente').toBe(true)
          verifiedManoPermanentFold = true
        }
      }

      expect(
        verifiedExhaustedAndGuerraJuego,
        'No se verificó baraja agotada 7/7 + reposición real + GUERRA_JUEGO',
      ).toBe(true)
      expect(
        verifiedManoPermanentFold,
        'No se verificó retiro definitivo de Mano en APUESTA_4_CARTAS con recogida inmediata (E-006)',
      ).toBe(true)
    } finally {
      await Promise.all(players.map((p) => p.context.close().catch(() => undefined)))
    }
  })
})
