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
  const suits = parsed.map((c) => c.s)
  const uniqueSuits = new Set(suits)
  if (uniqueSuits.size === 1 || uniqueSuits.size === 4) return true
  for (const s of uniqueSuits) {
    const vals = new Set(parsed.filter((c) => c.s === s).map((c) => c.v))
    if (vals.has(1) && vals.has(6) && vals.has(7)) return true
  }
  return false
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

interface L13HandResult {
  checkedPrivacyMidHand: boolean
  sawManoCrossed: boolean
  sawLlevoJuegoClaim: boolean
  sawIntermediatePiqueShowdown: boolean
  sawFinalShowdown: boolean
  sawVisibleCardCollection: boolean
  discardedPlayers: Set<string>
}

async function playLote13Hand(players: QaPlayer[]): Promise<L13HandResult> {
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const res: L13HandResult = {
    checkedPrivacyMidHand: false,
    sawManoCrossed: false,
    sawLlevoJuegoClaim: false,
    sawIntermediatePiqueShowdown: false,
    sawFinalShowdown: false,
    sawVisibleCardCollection: false,
    discardedPlayers: new Set<string>(),
  }

  let manoIdInApuesta4: string | null = null
  let checkedBeforeBetCount = 0
  let opened4CardBet = false
  let openedGuerraBet = false
  let openedCanticosBet = false
  let claimantUsername: string | null = null
  let checkedPrivacyMidHand = false
  const deadline = Date.now() + 210_000

  while (Date.now() < deadline) {
    const waiting = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waiting.every(Boolean)) return res

    // Showdown (intermedio de pique O final de mano).
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      await Promise.all(
        players.map((p) =>
          expect(p.page.getByRole('button', { name: /^cerrar$/i })).toBeVisible({ timeout: 15_000 }),
        ),
      )
      // Si hubo reclamo de Llevo Juego y aún no hemos pasado por DESCARTE, esto es el showdown INTERMEDIO de pique.
      const overlay = players[0].page.locator('section[aria-label="Resultado de la mano"]')
      if (res.sawLlevoJuegoClaim && res.discardedPlayers.size === 0 && !res.sawIntermediatePiqueShowdown) {
        res.sawIntermediatePiqueShowdown = true
        // En showdown intermedio de pique: solo se revelan las 4 cartas del reclamante ("Pasó con juego"),
        // los rivales activos siguen ocultos ("Cartas no disponibles") y el pie muestra Pique activo.
        await expect(overlay).toContainText(/pasó con juego/i)
        await expect(overlay).toContainText(/pique\s+[\d.,]+/i)
        await expect(overlay).toContainText(/cartas no disponibles/i)
        expect(await overlay.locator('img[alt*=" de "]').count()).toBe(4)
      } else {
        res.sawFinalShowdown = true
        // En showdown final tras pique ya liquidado: el pique ya no aparece en el pie y se revelan las cartas del principal.
        if (res.sawIntermediatePiqueShowdown) {
          await expect(overlay).not.toContainText(/pique\s+[\d.,]+/i)
          expect(await overlay.locator('img[alt*=" de "]').count()).toBe(8)
        }
      }

      // Cierre concurrente multicliente exigiendo >=2 clientes emitiendo el clic.
      await dismissShowdownConcurrently(players)

      // Tras el showdown intermedio de pique, el reclamante ya no debe tener cartas en su mano (recogida visible).
      if (res.sawIntermediatePiqueShowdown && !res.sawFinalShowdown && claimantUsername) {
        const claimant = players.find((p) => p.username === claimantUsername)!
        await expect
          .poll(async () => (await readOwnPrivateCards(claimant.page)).length, { timeout: 10_000 })
          .toBe(0)
        res.sawVisibleCardCollection = true
      }
      continue
    }

    // SHOWDOWN_WAIT (ganador único por fold-out): mostrar para validar cartas y cierre.
    let acted = false
    // Privacidad de cartas entre contextos cuando todos tienen 4 cartas propias antes de cualquier revelación.
    if (!checkedPrivacyMidHand && !res.sawLlevoJuegoClaim && !res.sawIntermediatePiqueShowdown) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyMidHand = true
        res.checkedPrivacyMidHand = true
      }
    }

    for (const p of players) {
      const showBtn = p.page.getByRole('button', { name: /^mostrar$/i })
      if (await showBtn.isVisible().catch(() => false)) {
        await showBtn.click()
        await expect(showBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
    }
    if (acted) continue

    // PiqueRevealOverlay ("Continuar").
    // Privacidad de cartas entre contextos cuando todos tienen 4 cartas propias antes de cualquier revelación.
    if (!checkedPrivacyMidHand && !res.sawLlevoJuegoClaim && !res.sawIntermediatePiqueShowdown) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyMidHand = true
        res.checkedPrivacyMidHand = true
      }
    }

    for (const p of players) {
      const contBtn = p.page.getByRole('button', { name: /^continuar$/i })
      if (await contBtn.isVisible().catch(() => false)) {
        await contBtn.click()
        await expect(contBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
    }
    if (acted) continue

    // Privacidad de cartas entre contextos cuando todos tienen 4 cartas propias antes de cualquier revelación.
    if (!checkedPrivacyMidHand && !res.sawLlevoJuegoClaim && !res.sawIntermediatePiqueShowdown) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyMidHand = true
        res.checkedPrivacyMidHand = true
      }
    }

    for (const p of players) {
      const { page } = p

      // JUEGO_VALIDACION: si tiene juego reclama Llevo Juego; si no, Pasar.
      const pasarValBtn = page.getByRole('button', { name: /^pasar$/i })
      if (await pasarValBtn.isVisible().catch(() => false)) {
        const claimValBtn = page.getByRole('button', { name: /^llevo juego$/i })
        if (!res.sawLlevoJuegoClaim && (await claimValBtn.isVisible().catch(() => false))) {
          res.sawLlevoJuegoClaim = true
          claimantUsername = p.username
          await claimValBtn.click()
          await expect(claimValBtn).toBeHidden({ timeout: 10_000 })
        } else {
          await pasarValBtn.click()
          await expect(pasarValBtn).toBeHidden({ timeout: 10_000 })
        }
        acted = true
        break
      }

      // Prompt de paso-juego en APUESTA_4_CARTAS (o GUERRA): cantar "Llevo Juego"!
      const llevoBtn = page.getByRole('button', { name: /^llevo juego$/i })
      if (await llevoBtn.isVisible().catch(() => false)) {
        res.sawLlevoJuegoClaim = true
        claimantUsername = p.username
        await llevoBtn.click()
        await expect(llevoBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DECLARAR_JUEGO.
      const declareBtn = page.getByRole('button', { name: /^tengo |^no tengo juego$/i }).first()
      if (await declareBtn.isVisible().catch(() => false)) {
        await declareBtn.click()
        await expect(declareBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DESCARTE: seleccionar 1 carta propia y pulsar Botar 1.
      const discardBanner = page.getByText(/selecciona las cartas que vas a botar/i)
      if (await discardBanner.isVisible().catch(() => false)) {
        const ownCard = page
          .locator('[data-testid="player-hud"]')
          .locator('xpath=../..')
          .locator('img[alt$=" de O"], img[alt$=" de C"], img[alt$=" de E"], img[alt$=" de B"]')
          .first()
        await expect(ownCard).toBeVisible({ timeout: 10_000 })
        await ownCard.click()
        const botarBtn = page.getByRole('button', { name: /^botar \d+$/i })
        await expect(botarBtn).toBeVisible({ timeout: 5_000 })
        await botarBtn.click()
        await expect(discardBanner).toBeHidden({ timeout: 10_000 })
        res.discardedPlayers.add(p.username)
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
        const irCallBtn = page.getByRole('button', { name: /^ir\s+[\d.,]+$/i }).first()
        const hasCallBtn = await irCallBtn.isVisible().catch(() => false)
        const ownCards = await readOwnPrivateCards(page)

        if (ownCards.length === 2) {
          // PIQUE: Mano abre $5.000.
          await bet5000(p)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (res.discardedPlayers.size === 0 && !res.sawIntermediatePiqueShowdown) {
          // APUESTA_4_CARTAS:
          // 1) Primera acción (Mano): hace check (Paso) para preparar el Cruzado de Mano (E-005).
          if (!manoIdInApuesta4 && !hasCallBtn) {
            manoIdInApuesta4 = p.username
            checkedBeforeBetCount += 1
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!opened4CardBet && !hasCallBtn && checkedBeforeBetCount === 1 && hasJuego(ownCards)) {
            // Si el 2.º jugador lleva juego, hace check para que el 3.º abra y él pueda reclamar Llevo Juego al volver.
            checkedBeforeBetCount += 1
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!opened4CardBet && !hasCallBtn) {
            // 2) Abrir apuesta $5.000 para cruzar a Mano y permitir Llevo Juego con 2 rivales en principal.
            opened4CardBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            const isManoReturning = p.username === manoIdInApuesta4
            if (isManoReturning) res.sawManoCrossed = true
            const iHaveJuego = hasJuego(ownCards)
            // Si aún no hay reclamo de Llevo Juego y este jugador tiene juego, pasa para disparar Llevo Juego
            // (siempre que queden al menos 2 rivales en el principal: si es el 3º, iguala primero si Mano tiene juego;
            // o si es el 3º con juego, reclama y Mano iguala el cruzado para disputar principal!).
            if (!res.sawLlevoJuegoClaim && iHaveJuego) {
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            } else {
              // Igualar $5.000 para mantener vivo el principal y permitir el cruzado de Mano / showdown final.
              await irCallBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else {
          // GUERRA / CANTICOS / GUERRA_JUEGO tras el descarte: disputar el pozo principal hasta showdown final.
          if (hasCallBtn) {
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!openedGuerraBet) {
            openedGuerraBet = true
            await bet5000(p)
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

  throw new Error('Tiempo agotado esperando cierre de mano en Lote 13')
}

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 13 · ID-37 (Mesa de 3 en Playwright local) @multiplayer', () => {
  test('ID-37: Cruzado de Mano (E-005), Llevo Juego (E-001/002/007), recogida visible, separación pique intermedio vs showdown final y conciliación M/C/I', async ({
    browser,
  }) => {
    test.setTimeout(600_000)
    assertLocalTargetsOnly()

    const tag = `l13_${Date.now().toString(36)}`
    const { name: tableName } = await seedLocalTable(`QA Lote 13 ${tag}`)
    const players: QaPlayer[] = await createLocalPlayers(browser, 3, tag, 10_000_000)

    try {
      const allIds = players.map((p) => p.userId)
      const roomId = await seatPlayerByUI(players[0], tableName)
      expect(await seatPlayerByUI(players[1], tableName)).toBe(roomId)
      expect(await seatPlayerByUI(players[2], tableName)).toBe(roomId)

      let verifiedManoCrossed = false
      let verifiedSeparatedPiqueAndMain = false

      // Jugamos manos legales de N=3 hasta cubrir Cruzado de Mano (E-005) Y Llevo Juego con pique intermedio
      // separado del showdown final (al cubrir los 3 asientos, P(>=1 juego) > 65% por mano).
      for (let round = 1; round <= limiteDeManos(8) && (!verifiedManoCrossed || !verifiedSeparatedPiqueAndMain); round++) {
        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        await Promise.all(players.map((p) => clickReadyByUI(p)))
        await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

        const handTrace = await playLote13Hand(players)
        expect(handTrace.checkedPrivacyMidHand, 'No se completó la verificación de privacidad entre navegadores').toBe(true)

        const mci = await verifyHandMCI({
          expectedDeal: 13,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        })

        if (handTrace.sawManoCrossed) verifiedManoCrossed = true

        if (
          handTrace.sawLlevoJuegoClaim &&
          handTrace.sawIntermediatePiqueShowdown &&
          handTrace.sawFinalShowdown
        ) {
          // Confirmar recogida visible del reclamante y dos premios separados en el ledger (pique + principal).
          expect(handTrace.sawVisibleCardCollection).toBe(true)
          expect(handTrace.discardedPlayers.size).toBe(2)
          const winRefs = mci.ledgerRows
            .filter((r) => r.type === 'win' && r.direction === 'credit')
            .map((r) => r.reference_id ?? '')
          const hasPiqueWin = winRefs.some((ref) => ref.length > 0 && ref.includes('pique'))
          const hasMainWin = winRefs.some(
            (ref) => ref.length > 0 && !ref.includes('pique') && /^(pot-win-|award-)/.test(ref),
          )
          expect(hasPiqueWin, `Falta premio de pique intermedio en ${JSON.stringify(winRefs)}`).toBe(true)
          expect(hasMainWin, `Falta premio de principal final en ${JSON.stringify(winRefs)}`).toBe(true)
          verifiedSeparatedPiqueAndMain = true
        }
      }

      expect(verifiedManoCrossed, 'No se verificó el Cruzado de Mano (E-005)').toBe(true)
      expect(
        verifiedSeparatedPiqueAndMain,
        'No se verificó Llevo Juego con pique intermedio y showdown final separados',
      ).toBe(true)
    } finally {
      await Promise.all(players.map((p) => p.context.close().catch(() => undefined)))
    }
  })
})
