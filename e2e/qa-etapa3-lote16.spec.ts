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
  // Una acción que pierde su turno no debe esperar los 20 minutos del caso.
  actionTimeout: 15_000,
  navigationTimeout: 35_000,
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
})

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

interface L16HandResult {
  checkedPrivacyAfterReconnect: boolean
  didReconnectDuringDeal: boolean
  reconnectedUsername: string
  tiedGroupUserIds: string[]
  sawShowdownConcurrentClose: boolean
}

async function playLote16Hand(
  players: QaPlayer[],
  triggerReconnectDuringDeal: boolean,
): Promise<L16HandResult> {
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const res: L16HandResult = {
    checkedPrivacyAfterReconnect: false,
    didReconnectDuringDeal: false,
    reconnectedUsername: '',
    tiedGroupUserIds: [],
    sawShowdownConcurrentClose: false,
  }

  let piqueVoyClicks = 0
  let manoUsername: string | null = null
  const apuesta4TurnOrder: string[] = []
  let opened4CardBet = false
  const discarded = new Set<string>()
  let checkedPrivacyAfterReconnect = false
  let evaluatedTieAfterDiscard = false
  let keepInShowdownSet = new Set<string>()
  let openedGuerraBet = false
  let openedCanticosBet = false

  const deadline = Date.now() + 240_000

  while (Date.now() < deadline) {
    const waiting = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waiting.every(Boolean)) return res

    // Showdown overlay + cierre concurrente desde las 6 pantallas.
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      res.sawShowdownConcurrentClose = true
      await test.step('ID-40/cierre', () => dismissShowdownConcurrently(players), { timeout: 45_000 })
      continue
    }

    // SHOWDOWN_WAIT (en rondas sin par empatado se cierra rápido con No Mostrar).
    let acted = false
    for (const p of players) {
      const hideBtn = p.page.getByRole('button', { name: /^no mostrar$/i })
      if (await hideBtn.isVisible().catch(() => false)) {
        await hideBtn.click()
        await expect(hideBtn).toBeHidden({ timeout: 10_000 })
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

    // Privacidad de cartas entre los 6 contextos (tras reconexión durante reparto, confirma restauración sin filtración).
    if (!checkedPrivacyAfterReconnect && discarded.size === 0) {
      if (await assertPrivateCardsIsolated(players, 4)) {
        checkedPrivacyAfterReconnect = true
        res.checkedPrivacyAfterReconnect = true
      }
    }

    // Tras completar los 6 descartes y recibir las 4 cartas nuevas, buscar un grupo (2 o 3) de jugadores
    // con exactamente el mismo (rank, points) y un "portador de Mano" estrictamente más débil que preceda
    // al grupo en orden horario (así activeManoId nunca recae en uno de los empatados y no rompe el empate).
    if (!evaluatedTieAfterDiscard && discarded.size === players.length) {
      const hands = await Promise.all(players.map((p) => readOwnPrivateCards(p.page)))
      if (hands.every((h) => h.length === 4)) {
        evaluatedTieAfterDiscard = true
        const evalByUser = new Map<string, { rank: number; points: number }>()
        const playerByUsername = new Map(players.map((pl) => [pl.username, pl]))
        for (let i = 0; i < players.length; i++) {
          evalByUser.set(players[i].userId, evalPrimeraHand(hands[i]))
        }
        const orderedPlayers = apuesta4TurnOrder
          .map((uname) => playerByUsername.get(uname))
          .filter((pl): pl is QaPlayer => Boolean(pl))
        const seatIdxOf = (uid: string) => orderedPlayers.findIndex((pl) => pl.userId === uid)
        const strictlyWeaker = (a: { rank: number; points: number }, b: { rank: number; points: number }) =>
          a.rank < b.rank || (a.rank === b.rank && a.points + 1 < b.points)

        const buckets = new Map<string, QaPlayer[]>()
        for (const pl of orderedPlayers) {
          const ev = evalByUser.get(pl.userId)!
          const key = `${ev.rank}:${ev.points}`
          const list = buckets.get(key) ?? []
          list.push(pl)
          buckets.set(key, list)
        }

        // Probar grupos empatados (priorizando 3 empatados, luego los de mayor valor) buscando un portador de Mano
        // que quede delante de todos los miembros del grupo en orderedPlayers y sea estrictamente más débil.
        const candidates = Array.from(buckets.values())
          .filter((g) => g.length >= 2)
          .sort((a, b) => {
            if (b.length !== a.length) return b.length - a.length
            const ea = evalByUser.get(a[0].userId)!
            const eb = evalByUser.get(b[0].userId)!
            return eb.rank !== ea.rank ? eb.rank - ea.rank : eb.points - ea.points
          })

        for (const group of candidates) {
          const groupEval = evalByUser.get(group[0].userId)!
          const minGroupIdx = Math.min(...group.map((pl) => seatIdxOf(pl.userId)))
          // Buscar un jugador estrictamente más débil en índice < minGroupIdx (empezando por índice 0 = Mano actual).
          const manoHolder = orderedPlayers.find(
            (pl, idx) => idx < minGroupIdx && strictlyWeaker(evalByUser.get(pl.userId)!, groupEval),
          )
          if (manoHolder) {
            keepInShowdownSet = new Set([manoHolder.userId, ...group.map((pl) => pl.userId)])
            res.tiedGroupUserIds = group.map((pl) => pl.userId)
            break
          }
        }
      }
    }

    for (const p of players) {
      const { page } = p

      // Prompts auxiliares de seguridad.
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

      // DESCARTE: cada uno de los 6 descarta 1 carta.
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

      // PIQUE fijo ("VOY $..."). En el último VOY del pique (que dispara COMPLETAR = reparto de 4 cartas),
      // recargar concurrentemente el navegador de otro jugador para probar reconexión durante reparto + acción concurrente.
      const voyFixedBtn = page.getByRole('button', { name: /^(voy|igualar)\s+[\d.,]+$/i }).first()
      if (await voyFixedBtn.isVisible().catch(() => false)) {
        piqueVoyClicks += 1
        if (triggerReconnectDuringDeal && !res.didReconnectDuringDeal && piqueVoyClicks === players.length - 1) {
          const peer = players.find((other) => other.userId !== p.userId)!
          const observer = players.find((other) => other.userId !== peer.userId)!
          const seatTextsBefore = await observer.page
            .locator('[id^="seat-"]')
            .evaluateAll((els) => els.map((el) => el.textContent ?? ''))
          const peerSeatIdxBefore = seatTextsBefore.findIndex((txt) => txt.includes(peer.username))
          expect(peerSeatIdxBefore).toBeGreaterThanOrEqual(0)

          const cardsBeforeReload = await readOwnPrivateCards(peer.page)
          // Confirmar que aún está en reparto incompleto (2 cartas) antes de interrumpir la conexión.
          expect(cardsBeforeReload.length).toBe(2)

          // Acción concurrente (último VOY que dispara reparto COMPLETAR) + recarga real de navegador del par.
          await test.step('ID-40/recarga', () => Promise.all([
            voyFixedBtn.click(),
            peer.page.reload({ waitUntil: 'domcontentloaded' }),
          ]), { timeout: 40_000 })

          await test.step('ID-40/reparto', async () => {
            // Si el gate pide botón tras recarga, aceptarlo y esperar rehidratación en el asiento exacto.
            const permBtn = peer.page.getByRole('button', { name: /permitir micrófono y avisos/i })
            if (await permBtn.isVisible().catch(() => false)) {
              await permBtn.click()
            }
            await expect(peer.page.getByTestId('player-hud')).toBeVisible({ timeout: 25_000 })
            // Con N=6, COMPLETAR reparte 12 cartas a 3s c/u (~36s) + pausa breve durante recarga.
            await expect
              .poll(async () => (await readOwnPrivateCards(peer.page)).length, { timeout: 65_000 })
              .toBe(4)
          }, { timeout: 110_000 })
          const cardsAfterReload = await readOwnPrivateCards(peer.page)
          // Las 2 cartas originales del pique deben conservarse en el mismo asiento tras reconectar.
          for (const c of cardsBeforeReload) {
            expect(cardsAfterReload).toContain(c)
          }
          // Verificar desde otro navegador que el reconectado sigue en el mismo índice de asiento.
          const seatTextsAfter = await observer.page
            .locator('[id^="seat-"]')
            .evaluateAll((els) => els.map((el) => el.textContent ?? ''))
          const peerSeatIdxAfter = seatTextsAfter.findIndex((txt) => txt.includes(peer.username))
          expect(peerSeatIdxAfter).toBe(peerSeatIdxBefore)
          res.didReconnectDuringDeal = true
          res.reconnectedUsername = peer.username
        } else {
          await voyFixedBtn.click()
          await expect(voyFixedBtn).toBeHidden({ timeout: 10_000 })
        }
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
        } else if (discarded.size === 0) {
          // APUESTA_4_CARTAS: el primero en actuar es Mano; registrar orden horario y todos igualan $5.000.
          if (!manoUsername) manoUsername = p.username
          if (!apuesta4TurnOrder.includes(p.username)) apuesta4TurnOrder.push(p.username)
          if (!opened4CardBet && !hasCallBtn) {
            opened4CardBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (keepInShowdownSet.size >= 3) {
          // GUERRA / CANTICOS con grupo empatado + portador de Mano más débil: solo keepInShowdownSet apuesta/iguala.
          const inKeepSet = keepInShowdownSet.has(p.userId)
          if (!openedGuerraBet) {
            if (inKeepSet && !hasCallBtn) {
              openedGuerraBet = true
              await bet5000(p)
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            } else {
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else if (hasCallBtn) {
            if (inKeepSet) {
              await irCallBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            } else {
              await pasoBtn.click()
              await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
            }
          } else if (!openedCanticosBet && inKeepSet) {
            openedCanticosBet = true
            await bet5000(p)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else {
          // Sin empate natural en esta mano: fold-out rápido en GUERRA para probar la siguiente mano sin perder tiempo.
          if (!openedGuerraBet && !hasCallBtn) {
            openedGuerraBet = true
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

  throw new Error('Tiempo agotado esperando cierre de mano en Lote 16')
}

test.describe.configure({ mode: 'serial' })

test.describe('Etapa 3 · Lote 16 · ID-40 (Mesa de 6 en Playwright local) @multiplayer', () => {
  test('ID-40: Reconexión durante reparto + acción concurrente, asiento exacto sin fantasma, empate en showdown y cierre concurrente desde 6 pantallas sin doble crédito M/C/I', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000)
    assertLocalTargetsOnly()

    const tag = `l16_${Date.now().toString(36)}`
    const { name: tableName } = await seedLocalTable(`QA Lote 16 ${tag}`)
    const players = await test.step('ID-40/cuentas', () =>
      createLocalPlayers(browser, 6, tag, 10_000_000), { timeout: 240_000 })

    try {
      const allIds = players.map((p) => p.userId)
      await test.step('ID-40/asientos', async () => {
        const roomId = await seatPlayerByUI(players[0], tableName)
        for (let i = 1; i < players.length; i++) {
          expect(await seatPlayerByUI(players[i], tableName)).toBe(roomId)
        }
      }, { timeout: 180_000 })

      let verifiedReconnect = false
      let verifiedTieAndConcurrentClose = false

      for (let round = 1; round <= limiteDeManos(10) && (!verifiedReconnect || !verifiedTieAndConcurrentClose); round++) {
        const gamesBefore = getKnownGameIds(allIds)
        const walletsBefore = getWallets(allIds)

        const seatOrderBefore = await players[0].page
          .locator('[data-testid^="waiting-player-"]')
          .evaluateAll((els) => els.map((el) => el.textContent ?? ''))

        await test.step('ID-40/inicio', async () => {
          await Promise.all(players.map((p) => clickReadyByUI(p)))
          await expect(players[0].page.getByTestId('waiting-countdown')).toBeVisible({ timeout: 10_000 })
        }, { timeout: 55_000 })

        const handTrace = await test.step('ID-40/mano', () =>
          playLote16Hand(players, !verifiedReconnect), { timeout: 270_000 })
        expect(
          handTrace.checkedPrivacyAfterReconnect,
          'No se completó la verificación de privacidad tras reconexión',
        ).toBe(true)

        // Sin fantasmas al regresar al lobby: exactamente 6 asientos visibles y el reconectado conserva su asiento.
        await expect(players[0].page.locator('[data-testid^="waiting-player-"]')).toHaveCount(6, {
          timeout: 15_000,
        })
        if (handTrace.reconnectedUsername) {
          const seatIdxBefore = seatOrderBefore.findIndex((txt) => txt.includes(handTrace.reconnectedUsername))
          const seatOrderAfter = await players[0].page
            .locator('[data-testid^="waiting-player-"]')
            .evaluateAll((els) => els.map((el) => el.textContent ?? ''))
          const seatIdxAfter = seatOrderAfter.findIndex((txt) => txt.includes(handTrace.reconnectedUsername))
          expect(seatIdxBefore).toBeGreaterThanOrEqual(0)
          expect(seatIdxAfter).toBe(seatIdxBefore)
        }

        const mci = await test.step('ID-40/saldos', () => verifyHandMCI({
          expectedDeal: 16,
          previousGameIds: gamesBefore,
          players,
          walletsBefore,
          expectReplay: true,
        }), { timeout: 90_000 })

        if (handTrace.didReconnectDuringDeal) {
          verifiedReconnect = true
        }

        if (handTrace.tiedGroupUserIds.length >= 2 && handTrace.sawShowdownConcurrentClose) {
          const winRows = mci.ledgerRows.filter((r) => r.type === 'win' && r.direction === 'credit')
          const rakeRows = mci.ledgerRows.filter((r) => r.type === 'rake' && r.direction === 'debit')

          // Exactamente un crédito y una comisión por ganador empatado (cerrar desde 6 pantallas NO acredita dos veces).
          expect(winRows.length).toBe(handTrace.tiedGroupUserIds.length)
          expect(rakeRows.length).toBe(handTrace.tiedGroupUserIds.length)
          const winnerSet = new Set(winRows.map((r) => r.user_id))
          for (const uid of handTrace.tiedGroupUserIds) {
            expect(winnerSet.has(uid)).toBe(true)
          }

          // Reparto parejo (diferencia máxima de 1 centavo por residuo).
          const amounts = winRows.map((r) => Number(r.amount_cents))
          expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1)

          verifiedTieAndConcurrentClose = true
        }
      }

      expect(verifiedReconnect, 'No se verificó reconexión durante reparto + acción concurrente').toBe(true)
      expect(
        verifiedTieAndConcurrentClose,
        'No se verificó empate en showdown con cierre concurrente sin doble crédito',
      ).toBe(true)
    } finally {
      await test.step('ID-40/salida', () =>
        Promise.all(players.map((p) => p.context.close())), { timeout: 30_000 })
    }
  })
})
