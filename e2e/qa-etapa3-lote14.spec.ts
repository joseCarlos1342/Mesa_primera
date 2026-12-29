import { expect, test } from '@playwright/test'
import {
  assertLocalTargetsOnly,
  LOCAL_GAME_SERVER_URL,
  limiteDeManos,
  assertPrivateCardsIsolated,
  clickReadyByUI,
  createLocalPlayers,
  disconnectAndWaitForGame,
  dismissShowdownConcurrently,
  enableGameDisconnect,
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
  actionTimeout: 15_000,
  navigationTimeout: 35_000,
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
})

async function bet5000(player: QaPlayer): Promise<void> {
  const { page } = player
  const chip5k = page.locator('button[data-chip-shape="casino-plate"]', { hasText: /^5k$/i }).first()
  await expect(chip5k).toBeVisible({ timeout: 10_000 })
  await chip5k.click()
  const plusBtn = page.getByRole('button', { name: /^\+$/ }).first()
  await expect(plusBtn).toBeVisible({ timeout: 5_000 })
  await plusBtn.click()
  const confirmBtn = page.getByRole('button', { name: /^IR!\s*\$5[.,]000/i }).first()
  await expect(confirmBtn).toBeVisible({ timeout: 5_000 })
  await confirmBtn.click()
}

interface L14HandResult {
  checkedPrivacyMidHand: boolean
  sawSimultaneousValidation: boolean
  discardCounts: number[]
  sawGuerraBet: boolean
  sawCanticosChecks: number
  sawDeclararJuego: boolean
  validDeclarants: string[]
  sawMandatoryReveal: boolean
  sawShowdownWait: boolean
}

// Contar solo los tipos de mensaje del motor. Nunca conservar el contenido de la mano.
function observeValidation({ page }: QaPlayer) {
  const counts = { opened: 0, sent: 0 }
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).port !== new URL(LOCAL_GAME_SERVER_URL).port) return
    socket.on('framereceived', ({ payload }) => {
      if (payload.includes('juego-validation-start')) counts.opened++
    })
    socket.on('framesent', ({ payload }) => {
      if (payload.includes('juego-validation-response')) counts.sent++
    })
  })
  return counts
}

async function playLote14Hand(
  players: QaPlayer[],
  validations: ReturnType<typeof observeValidation>[],
): Promise<L14HandResult> {
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const res: L14HandResult = {
    checkedPrivacyMidHand: false,
    sawSimultaneousValidation: false,
    discardCounts: [],
    sawGuerraBet: false,
    sawCanticosChecks: 0,
    sawDeclararJuego: false,
    validDeclarants: [],
    sawMandatoryReveal: false,
    sawShowdownWait: false,
  }

  const pass = players.map(({ page }) => page.getByRole('button', { name: /^pasar$/i }))
  const before = validations.map(({ opened, sent }) => ({ opened, sent }))
  const starts = () => validations.map((v, i) => v.opened - before[i].opened)
  const responses = () => validations.map((v, i) => v.sent - before[i].sent)
  const once = players.map(() => 1)
  const discardPlan = [1, 2, 3, 4]
  const replacementOrder: QaPlayer[] = []
  let checkedPrivacyMidHand = false
  let guerraCalls = 0
  const declarantHandsBeforeDeclare = new Map<string, string[]>()
  const deadline = Date.now() + 240_000

  while (Date.now() < deadline) {
    const waiting = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waiting.every(Boolean)) {
      if (res.sawSimultaneousValidation || process.env.E2E_SCRIPTED_DEALS === 'local') {
        await test.step('ID-38/validación', async () => {
          expect(starts(), 'Una apertura por asiento').toEqual(once)
          expect(responses(), 'Una respuesta por asiento, sin pases automáticos').toEqual(once)
        })
      }
      return res
    }

    // El motor cierra la ventana a los 30 s. Atenderla antes de consultar los demás paneles.
    if (!res.sawSimultaneousValidation && starts().some(Boolean)) {
      await test.step('ID-38/validación', async () => {
        await expect.poll(starts).toEqual(once)
        await Promise.all(pass.map((button) => expect(button).toBeVisible({ timeout: 10_000 })))
        expect(responses()).toEqual(players.map(() => 0))
        await Promise.all(pass.map((button) => button.click()))
        await expect.poll(responses).toEqual(once)
        await Promise.all(pass.map((button) => expect(button).toBeHidden({ timeout: 10_000 })))
      }, { timeout: 30_000 })
      res.sawSimultaneousValidation = true
      continue
    }

    // Showdown (muestra obligatoria tras declaración válida o showdown disputado).
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      await Promise.all(
        players.map((p) =>
          expect(p.page.getByRole('button', { name: /^cerrar$/i })).toBeVisible({ timeout: 15_000 }),
        ),
      )

      const overlay = players[0].page.locator('section[aria-label="Resultado de la mano"]')
      if (res.validDeclarants.length >= 1) {
        // Muestra obligatoria: en la fila de cada declarante válido deben mostrarse exactamente sus 4 cartas.
        for (const declUser of res.validDeclarants) {
          const declRow = overlay.locator('li', { hasText: declUser }).first()
          await expect(declRow).toBeVisible({ timeout: 10_000 })
          await expect(declRow.locator('img[alt*=" de "]')).toHaveCount(4, { timeout: 15_000 })
          const shownAlts = await declRow
            .locator('img[alt*=" de "]')
            .evaluateAll((els) => els.map((el) => el.getAttribute('alt') ?? ''))
          expect(shownAlts.length).toBe(4)
          const expectedCards = declarantHandsBeforeDeclare.get(declUser) ?? []
          expect(expectedCards).toHaveLength(4)
          const suitNames: Record<string, string> = { O: 'Oros', C: 'Copas', E: 'Espadas', B: 'Bastos' }
          for (const card of expectedCards) {
            const [val, suit] = card.split('-')
            expect(shownAlts).toContain(`${val} de ${suitNames[suit] ?? suit}`)
          }
        }
        const revealedCount = await overlay.locator('img[alt*=" de "]').count()
        expect(revealedCount).toBeGreaterThanOrEqual(res.validDeclarants.length * 4)
        expect(revealedCount % 4).toBe(0)
        res.sawMandatoryReveal = true
      }

      await dismissShowdownConcurrently(players)
      continue
    }

    // SHOWDOWN_WAIT (no debería dispararse en declaración válida con muestra obligatoria).
    let acted = false
    for (const p of players) {
      const showBtn = p.page.getByRole('button', { name: /^mostrar$/i })
      if (await showBtn.isVisible().catch(() => false)) {
        res.sawShowdownWait = true
        await showBtn.click()
        await expect(showBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
    }
    if (acted) continue

    // PiqueRevealOverlay si llegase a aparecer.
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

    // Privacidad de cartas entre los 4 contextos antes de revelar.
    if (!checkedPrivacyMidHand && res.discardCounts.length === 0) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyMidHand = true
        res.checkedPrivacyMidHand = true
      }
    }

    for (const p of players) {
      const { page } = p

      // Prompt de paso-juego si aparece (distinguir por el encabezado "Tienes ..." para no confundir con DECLARAR_JUEGO).
      const noCantarBtn = page.getByRole('button', { name: /^no cantar$|^no llevo$/i })
      if (await noCantarBtn.isVisible().catch(() => false)) {
        await noCantarBtn.click()
        await expect(noCantarBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const pasoJuegoPromptHeading = page.getByText(/^tienes (segunda|chivo|primera)$/i)
      const llevoOnlyBtn = page.getByRole('button', { name: /^llevo juego$/i })
      if ((await pasoJuegoPromptHeading.isVisible().catch(() => false)) && (await llevoOnlyBtn.isVisible().catch(() => false))) {
        await llevoOnlyBtn.click()
        await expect(llevoOnlyBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DECLARAR_JUEGO: botón validado por el servidor ("Tengo <TIPO>", "Llevo juego" si all-in, o "No Tengo Juego").
      const tengoBtn = page.getByRole('button', { name: /^tengo |^llevo juego$/i }).first()
      if (await tengoBtn.isVisible().catch(() => false)) {
        res.sawDeclararJuego = true
        res.validDeclarants.push(p.username)
        declarantHandsBeforeDeclare.set(p.username, await readOwnPrivateCards(page))
        await tengoBtn.click()
        await expect(tengoBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const noTengoBtn = page.getByRole('button', { name: /^no tengo juego$/i })
      if (await noTengoBtn.isVisible().catch(() => false)) {
        res.sawDeclararJuego = true
        await noTengoBtn.click()
        await expect(noTengoBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // DESCARTE mixto: 1, 2, 3 y 4 cartas en orden de turno.
      const discardBanner = page.getByText(/selecciona las cartas que vas a botar/i)
      if (await discardBanner.isVisible().catch(() => false)) {
        const countToDrop = discardPlan[res.discardCounts.length] ?? 1
        const ownCardsLoc = page
          .locator('[data-testid="player-hud"]')
          .locator('xpath=../..')
          .locator('img[alt$=" de O"], img[alt$=" de C"], img[alt$=" de E"], img[alt$=" de B"]')
        await expect(ownCardsLoc).toHaveCount(4, { timeout: 10_000 })
        for (let k = 0; k < countToDrop; k++) {
          await ownCardsLoc.nth(k).click()
        }
        const botarBtn = page.getByRole('button', { name: new RegExp(`^botar ${countToDrop}$`, 'i') })
        await expect(botarBtn).toBeVisible({ timeout: 5_000 })
        await botarBtn.click()
        await expect(discardBanner).toBeHidden({ timeout: 10_000 })
        res.discardCounts.push(countToDrop)
        replacementOrder.push(p)
        if (replacementOrder.length === 4) {
          // E-012. Al empezar la reposición, la Mano conserva tres cartas y
          // el segundo jugador espera dos. Su turno no puede adelantarse.
          const [first, second] = replacementOrder
          const kept = await readOwnPrivateCards(first.page)
          expect(kept).toHaveLength(3)
          const room = new URL(first.page.url()).pathname.split('/').pop()!
          await disconnectAndWaitForGame(first.page, room)
          expect(await readOwnPrivateCards(second.page)).toHaveLength(2)
          await expect.poll(() => assertPrivateCardsIsolated(players, 4), { timeout: 30_000 }).toBe(true)
          expect(await readOwnPrivateCards(first.page)).toEqual(expect.arrayContaining(kept))
        }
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
          await bet5000(p)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (res.discardCounts.length === 0) {
          // APUESTA_4_CARTAS: all-check para activar JUEGO_VALIDACION simultánea cuando alguien tenga juego.
          await pasoBtn.click()
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (!res.sawGuerraBet) {
          // GUERRA: primer turno tras el descarte abre con $5.000 para abrir CANTICOS.
          res.sawGuerraBet = true
          await bet5000(p)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (hasCallBtn && guerraCalls < players.length - 1) {
          // GUERRA: los otros 3 jugadores igualan $5.000 para pasar a CANTICOS.
          guerraCalls += 1
          await irCallBtn.click()
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else {
          // CANTICOS (y GUERRA_JUEGO si >=2 declaran): all-check para entrar a DECLARAR_JUEGO y muestra obligatoria.
          if (!res.sawDeclararJuego) res.sawCanticosChecks += 1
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

  throw new Error('Tiempo agotado esperando cierre de mano en Lote 14')
}

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 14 · ID-38 (Mesa de 4 en Playwright local) @multiplayer', () => {
  test('ID-38: Validación simultánea (JUEGO_VALIDACION), descarte mixto (1/2/3/4), GUERRA con apuesta → CANTICOS, declaración válida y muestra obligatoria + M/C/I', async ({
    browser,
  }) => {
    test.setTimeout(600_000)
    assertLocalTargetsOnly()

    const tag = `l14_${Date.now().toString(36)}`
    const { name: tableName } = await seedLocalTable(`QA Lote 14 ${tag}`)
    const players = await test.step('ID-38/cuentas', () =>
      createLocalPlayers(browser, 4, tag, 10_000_000), { timeout: 160_000 })

    try {
      const allIds = players.map((p) => p.userId)
      await Promise.all(players.map(p => enableGameDisconnect(p.page)))
      const validations = players.map(observeValidation)
      await test.step('ID-38/asientos', async () => {
        const roomId = await seatPlayerByUI(players[0], tableName)
        for (let i = 1; i < players.length; i++) {
          expect(await seatPlayerByUI(players[i], tableName)).toBe(roomId)
        }
      }, { timeout: 120_000 })

      let verifiedValidation = false
      let verifiedMixedDiscard = false
      let verifiedGuerraToCanticosAndDeclare = false

      for (
        let round = 1;
        round <= limiteDeManos(6) && (!verifiedValidation || !verifiedMixedDiscard || !verifiedGuerraToCanticosAndDeclare);
        round++
      ) {
        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        await Promise.all(players.map((p) => clickReadyByUI(p)))
        await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })

        const handTrace = await test.step('ID-38/mano', () =>
          playLote14Hand(players, validations), { timeout: 270_000 })
        expect(handTrace.checkedPrivacyMidHand, 'No se completó la verificación de privacidad entre navegadores').toBe(true)

        await verifyHandMCI({
          expectedDeal: 14,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        })

        if (handTrace.sawSimultaneousValidation) verifiedValidation = true
        if (handTrace.discardCounts.join(',') === '1,2,3,4') verifiedMixedDiscard = true
        if (
          handTrace.sawGuerraBet &&
          handTrace.sawCanticosChecks >= 4 &&
          handTrace.sawDeclararJuego &&
          handTrace.validDeclarants.length >= 1 &&
          handTrace.sawMandatoryReveal
        ) {
          expect(handTrace.sawShowdownWait).toBe(false)
          verifiedGuerraToCanticosAndDeclare = true
        }
      }

      expect(verifiedValidation, 'No se verificó JUEGO_VALIDACION simultánea en N=4').toBe(true)
      expect(verifiedMixedDiscard, 'No se verificó descarte mixto 1/2/3/4 en N=4').toBe(true)
      expect(
        verifiedGuerraToCanticosAndDeclare,
        'No se verificó GUERRA con apuesta → CANTICOS → declaración válida → muestra obligatoria',
      ).toBe(true)
    } finally {
      await test.step('ID-38/salida', () =>
        Promise.all(players.map((p) => p.context.close())), { timeout: 30_000 })
    }
  })
})
