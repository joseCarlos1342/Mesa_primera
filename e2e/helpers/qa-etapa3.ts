import { readFileSync } from 'node:fs'
import { enterPlayerCredentials } from './player-session'
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { randomUUID, randomInt } from 'node:crypto'

export const LOCAL_WEB_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000'
export const LOCAL_SUPABASE_URL = process.env.E2E_SUPABASE_URL ?? 'http://127.0.0.1:54321'
export const LOCAL_GAME_SERVER_URL = process.env.E2E_GAME_SERVER_URL ?? 'http://127.0.0.1:2567'
export const LOCAL_PG_URL = process.env.E2E_PG_URL?.trim() ?? ''
export const LOCAL_INTERNAL_SECRET = process.env.E2E_INTERNAL_SECRET?.trim() ?? ''
const LOCAL_SERVICE_ROLE_KEY = process.env.E2E_SUPABASE_SERVICE_ROLE_KEY?.trim()

// Con cartas fijadas, el objetivo se comprueba en una sola mano por variante.
export function limiteDeManos(aleatorias: number) {
  return process.env.E2E_SCRIPTED_DEALS === 'local' ? 1 : aleatorias
}

const cierres = new WeakMap<Page, number>()

export interface QaPlayer {
  index: number
  userId: string
  username: string
  phoneLocal: string
  phoneE164: string
  pin: string
  deviceId: string
  context: BrowserContext
  page: Page
}

export interface WalletSnapshot {
  [userId: string]: number
}

export interface LedgerRow {
  id: string
  sequence: number
  user_id: string
  game_id: string | null
  type: string
  direction: 'credit' | 'debit'
  amount_cents: number
  balance_before_cents: number
  balance_after_cents: number
  reference_id: string | null
}

const CANONICAL_DECK_ARRAY = ['O', 'C', 'E', 'B']
  .flatMap((suit) => [1, 2, 3, 4, 5, 6, 7].map((val) => `${val}-${suit}`))
  .sort()
const CANONICAL_DECK = new Set(CANONICAL_DECK_ARRAY)

export function assertLocalTargetsOnly(): void {
  for (const [label, raw] of [
    ['WEB', LOCAL_WEB_URL],
    ['SUPABASE', LOCAL_SUPABASE_URL],
    ['GAME_SERVER', LOCAL_GAME_SERVER_URL],
    ['POSTGRES', LOCAL_PG_URL],
  ]) {
    if (!raw) throw new Error('Falta la URL de prueba de ' + label)
    const parsed = new URL(raw)
    if (!['localhost', '127.0.0.1'].includes(parsed.hostname)) {
      throw new Error(`Destino no local bloqueado para ${label}: ${parsed.hostname}`)
    }
    if (label === 'POSTGRES' && (parsed.protocol !== 'postgresql:' || parsed.port !== '54322'
        || parsed.pathname !== '/postgres' || parsed.search || parsed.hash)) {
      throw new Error('E2E_PG_URL debe apuntar al clon en el puerto 54322 sin opciones adicionales')
    }
  }
}

export function psqlQuery(query: string, vars: Record<string, string> = {}): string {
  assertLocalTargetsOnly()
  const db = new URL(LOCAL_PG_URL)
  const result = spawnSync('psql', [
    '-XqAtw', '-v', 'ON_ERROR_STOP=1',
    ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]),
  ], {
    input: query, encoding: 'utf8', timeout: 15_000,
    env: {
      PATH: process.env.PATH, PGHOST: db.hostname, PGPORT: db.port, PGDATABASE: 'postgres',
      PGUSER: decodeURIComponent(db.username), PGPASSWORD: decodeURIComponent(db.password),
    },
  })
  // Los errores del proceso pueden contener la consulta y los datos de la sesión.
  if (result.status !== 0) throw new Error('Falló la consulta al clon local de PostgreSQL (' + (result.signal ?? result.status) + ')')
  return result.stdout.trim()
}

export function psqlJson<T>(query: string, vars: Record<string, string> = {}): T {
  const raw = psqlQuery(query, vars)
  return JSON.parse(raw) as T
}

export function formatCop(cents: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(Math.round(cents / 100))
}

export function getWallets(userIds: string[]): WalletSnapshot {
  const arr = `{${userIds.join(',')}}`
  const rows = psqlJson<Array<{ user_id: string; balance_cents: number }>>(
    `select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'balance_cents', balance_cents)), '[]')
     from public.wallets where user_id = any(:'ids'::uuid[])`,
    { ids: arr },
  )
  return Object.fromEntries(rows.map((r) => [r.user_id, Number(r.balance_cents)]))
}

export function getKnownGameIds(userIds: string[]): string[] {
  const arr = `{${userIds.join(',')}}`
  return psqlJson<string[]>(
    `select coalesce(jsonb_agg(game_id), '[]') from (
       select distinct game_id from public.ledger
       where user_id = any(:'ids'::uuid[]) and game_id is not null
     ) x`,
    { ids: arr },
  )
}

export function getLedgerForGame(gameId: string): LedgerRow[] {
  return psqlJson<LedgerRow[]>(
    `select coalesce(jsonb_agg(to_jsonb(l) order by l.sequence asc), '[]')
     from public.ledger l where l.game_id = :'gid'::uuid`,
    { gid: gameId },
  )
}

export async function seedLocalTable(name: string): Promise<{ tableId: string; name: string }> {
  assertLocalTargetsOnly()
  if (!name.startsWith('QA ')) throw new Error('La mesa debe ser de prueba')
  // Un puesto de catálogo nulo no compite con las mesas fijas del clon.
  const tableId = psqlQuery(
    `insert into public.tables (name, game_type, max_players, is_active, table_category, lobby_slot, min_entry_cents, min_pique_cents)
     values (:'name', 'primera', 7, true, 'common', null, 5000000, 500000)
     returning id::text`,
    { name },
  )
  return { tableId, name }
}

export async function createLocalAccount(tag: string, idx: number, playerInitialCents = 10_000_000) {
  assertLocalTargetsOnly()
  if (!LOCAL_SERVICE_ROLE_KEY) throw new Error('Falta E2E_SUPABASE_SERVICE_ROLE_KEY del clon local')
  const phoneLocal = String(randomInt(3_000_000_000, 3_010_000_000))
  const phoneE164 = `+57${phoneLocal}`
  const username = `qa_${tag}_p${idx}`
  const pin = String(randomInt(100_000, 1_000_000))
  const deviceId = randomUUID()

  const createRes = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      apikey: LOCAL_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${LOCAL_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      phone: phoneE164,
      password: pin,
      phone_confirm: true,
      user_metadata: { username, full_name: username },
    }),
  })
  if (!createRes.ok) {
    throw new Error(`No se pudo crear usuario local ${username}: ${createRes.status}`)
  }
  const created = (await createRes.json()) as { id: string }
  const userId = created.id

  psqlQuery(
    `begin;
     insert into public.profiles (id, username, full_name, avatar_url, phone, has_pin, role)
     values (:'uid'::uuid, :'uname', :'uname', 'as-oros', :'phone', true, 'player')
     on conflict (id) do update
       set username = excluded.username,
           full_name = excluded.full_name,
           avatar_url = 'as-oros',
           phone = excluded.phone,
           has_pin = true,
           role = 'player';
     insert into public.user_devices (user_id, device_id, is_trusted, trusted_until)
     values (:'uid'::uuid, :'dev', true, now() + interval '30 days');
     select public.process_ledger_entry(:'uid'::uuid, :'amt'::integer, 'deposit', 'credit');
     commit;`,
    { uid: userId, uname: username, phone: phoneE164, dev: deviceId, amt: String(playerInitialCents) },
  )

  expect(getWallets([userId])[userId]).toBe(playerInitialCents)
  return { userId, username, phoneLocal, phoneE164, pin, deviceId }
}

export async function createLocalPlayers(
  browser: Browser,
  count: number,
  tag: string,
  initialCents: number | number[] = 10_000_000,
): Promise<QaPlayer[]> {
  assertLocalTargetsOnly()
  const players: QaPlayer[] = []

  for (let i = 0; i < count; i++) {
    const idx = i + 1
    const playerInitialCents = Array.isArray(initialCents)
      ? (initialCents[i] ?? initialCents[initialCents.length - 1] ?? 10_000_000)
      : initialCents

    const { userId, username, phoneLocal, phoneE164, pin, deviceId } = await createLocalAccount(
      tag, idx, playerInitialCents,
    )
    const webHost = new URL(LOCAL_WEB_URL)
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      permissions: ['microphone', 'notifications'],
    })
    await context.grantPermissions(['microphone', 'notifications'], { origin: LOCAL_WEB_URL })
    await context.addCookies([
      {
        name: 'device_trusted_id',
        value: deviceId,
        domain: webHost.hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    const page = await context.newPage()
    page.on('websocket', socket => {
      if (new URL(socket.url()).port !== new URL(LOCAL_GAME_SERVER_URL).port) return
      socket.on('framesent', ({ payload }) => {
        if (payload.includes('dismiss-showdown')) cierres.set(page, (cierres.get(page) ?? 0) + 1)
      })
    })
    // Aislar la IP de login same-origin para evitar el límite 5/min al crear N<=7 contextos seguidos.
    const loginIp = `10.${(Math.floor(Date.now() / 1000) % 200) + 1}.${idx}.${Math.floor(Math.random() * 200) + 1}`
    const loginRouteUrl = `${LOCAL_WEB_URL}/login/player`
    await page.route(loginRouteUrl, (route) =>
      route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': loginIp } }),
    )

    // Login real por UI con teléfono + PIN en /login/player.
    await page.goto(loginRouteUrl)
    await enterPlayerCredentials(page, phoneLocal, pin)
    await page.getByRole('button', { name: /entrar a jugar/i }).click()
    await page.waitForURL((url) => url.pathname === '/dashboard', { timeout: 25_000 })
    await page.unroute(loginRouteUrl)

    players.push({ index: idx, userId, username, phoneLocal, phoneE164, pin, deviceId, context, page })
  }

  return players
}

export async function openTableCard(player: QaPlayer, tableName: string): Promise<Locator> {
  const { page } = player
  await page.goto(`${LOCAL_WEB_URL}/lobby`)
  await expect(page.getByTestId('server-status')).toHaveAttribute('data-status', 'online', {
    timeout: 20_000,
  })
  const card = page.locator('article[data-testid="lobby-table"]', { hasText: tableName }).first()
  await expect(card).toBeVisible({ timeout: 15_000 })
  return card
}

export async function seatPlayerByUI(player: QaPlayer, tableName: string): Promise<string> {
  return enterTableByUI(await openTableCard(player, tableName))
}

export async function enterTableByUI(card: Locator): Promise<string> {
  const page = card.page()
  await card.getByRole('button', { name: /abrir mesa|entrar/i }).click()
  await page.waitForURL(/\/play\//, { timeout: 25_000 })

  // Si aparece la puerta de requisitos pendiente, conceder permisos por botón.
  const permBtn = page.getByRole('button', { name: /permitir micrófono y avisos/i })
  if (await permBtn.isVisible().catch(() => false)) {
    await permBtn.click()
  }
  await expect(page.getByTestId('waiting-room')).toBeVisible({ timeout: 25_000 })
  return new URL(page.url()).pathname.split('/').pop()!
}

export async function clickReadyByUI(player: QaPlayer): Promise<void> {
  const readyBtn = player.page.getByRole('button', { name: /^estoy listo$/i })
  await expect(readyBtn).toBeVisible({ timeout: 15_000 })
  await readyBtn.click()
  await expect(player.page.getByRole('button', { name: /^ya no estoy listo$/i })).toBeVisible({
    timeout: 10_000,
  })
}

export async function enableGameDisconnect(page: Page) {
  // Conservar el transporte nativo y cerrar únicamente la conexión de juego.
  // La aplicación debe volver a entrar sin que la prueba recargue la página.
  await page.addInitScript(gamePort => {
    window.WebSocket = new Proxy(WebSocket, {
      construct(target, args) {
        const socket = Reflect.construct(target, args) as WebSocket
        const url = new URL(socket.url)
        if (url.port === gamePort) {
          const drop = (event: Event) => {
            // Tras un relevo la URL de la página conserva la sala anterior.
            if (event instanceof CustomEvent && url.pathname.endsWith('/' + event.detail)) socket.close(4200)
          }
          window.addEventListener('qa-drop-game', drop)
          socket.addEventListener('close', () => window.removeEventListener('qa-drop-game', drop))
        }
        return socket
      },
    })
  }, new URL(LOCAL_GAME_SERVER_URL).port)
}

export async function disconnectAndWaitForGame(page: Page, room: string) {
  const port = new URL(LOCAL_GAME_SERVER_URL).port
  const [connection] = await Promise.all([
    page.waitForEvent('websocket', {
      predicate: socket => new URL(socket.url()).port === port && new URL(socket.url()).pathname.endsWith('/' + room),
      timeout: 45_000,
    }),
    page.evaluate(id => window.dispatchEvent(new CustomEvent('qa-drop-game', { detail: id })), room),
  ])
  // Solo comprobar el tipo de retorno. Nunca guardar el token de la sesión.
  return new URL(connection.url()).searchParams.has('reconnectionToken')
}

export async function leaveTableByUI(player: QaPlayer): Promise<void> {
  const { page } = player
  await page.getByRole('button', { name: /opciones de la mesa/i }).click()
  await page.getByRole('menuitem', { name: /abandonar partida/i }).click()
  await page.getByRole('button', { name: /sí, salir/i }).click({ timeout: 10_000 })
  await page.waitForURL(/\/lobby/, { timeout: 20_000 })
}

/** Selecciona la ficha 5k ($5.000 = 500.000 centavos) en ChipSelector y pulsa IR! */
export async function bet5000ByUI(page: Page): Promise<void> {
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

/** Lee las cartas privadas visibles en la mano propia del jugador (contenedor junto a player-hud). */
export async function readOwnPrivateCards(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const hud = document.querySelector('[data-testid="player-hud"]')
    const row = hud?.parentElement?.parentElement
    if (!row) return []
    const imgs = Array.from(row.querySelectorAll('img[alt]'))
    const found: string[] = []
    for (const img of imgs) {
      const alt = img.getAttribute('alt') ?? ''
      const m = alt.match(/^([1-7]) de ([OCEB])$/)
      if (m) found.push(`${m[1]}-${m[2]}`)
    }
    return found
  })
}

/** Verifica que ningún contexto muestre cartas privadas de otros jugadores ni cartas duplicadas/inválidas. */
export async function assertPrivateCardsIsolated(
  players: QaPlayer[],
  expectedCountPerPlayer = 4,
): Promise<boolean> {
  const hands = await Promise.all(players.map((p) => readOwnPrivateCards(p.page)))
  if (!hands.every((h) => h.length === expectedCountPerPlayer)) return false

  const allSeen = hands.flat()
  expect(new Set(allSeen).size).toBe(allSeen.length)
  for (const c of allSeen) expect(CANONICAL_DECK.has(c)).toBe(true)

  for (let i = 0; i < players.length; i++) {
    const domAlts = await players[i].page.evaluate(() =>
      Array.from(document.querySelectorAll('img[alt]')).map((el) => el.getAttribute('alt') ?? ''),
    )
    for (let j = 0; j < players.length; j++) {
      if (i === j) continue
      for (const foreignCard of hands[j]) {
        const [val, suit] = foreignCard.split('-')
        expect(domAlts).not.toContain(`${val} de ${suit}`)
      }
    }
  }
  return true
}

// El clic por sí solo no demuestra que el cliente emitió la orden. Se observa
// el tráfico de cada página, incluida la que acaba de recuperar su conexión.
export async function dismissShowdownConcurrently(players: QaPlayer[]): Promise<void> {
  const buttons = players.map(({ page }) => page.getByRole('button', { name: /^cerrar$/i }))
  await Promise.all(buttons.map(button => expect(button).toBeVisible({ timeout: 15_000 })))
  const before = players.map(({ page }) => cierres.get(page) ?? 0)
  // El motor puede retirar el botón en todas las pantallas al recibir la
  // primera orden. Retener únicamente las tramas que genera cada clic de
  // forma síncrona y soltarlas juntas, sin fabricar mensajes ni respuestas.
  const pendientes = await Promise.all(buttons.map(button => button.evaluateHandle((el: HTMLButtonElement) => {
    const send = WebSocket.prototype.send
    const tramas: (() => void)[] = []
    WebSocket.prototype.send = function (data) {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : data instanceof ArrayBuffer ? new Uint8Array(data) : null
      if (!bytes || !new TextDecoder().decode(bytes).includes('dismiss-showdown')) return send.call(this, data)
      const copia = bytes.slice()
      tramas.push(() => send.call(this, copia))
    }
    try {
      el.click()
    } finally {
      WebSocket.prototype.send = send
    }
    return () => {
      tramas.forEach(enviar => enviar())
      return tramas.length
    }
  })))
  try {
    const emitidas = await Promise.all(pendientes.map(handle => handle.evaluate(enviar => enviar())))
    expect(emitidas, 'Una orden de cierre generada por cada botón').toEqual(players.map(() => 1))
  } finally {
    await Promise.all(pendientes.map(handle => handle.dispose()))
  }
  await expect.poll(() => players.map(({ page }, i) => (cierres.get(page) ?? 0) - before[i]),
    { message: 'Cada asiento debe enviar exactamente un cierre por showdown' },
  ).toEqual(players.map(() => 1))
  await Promise.all(players.map(({ page }) =>
    expect(page.getByRole('heading', { name: /mostrando cartas/i })).toBeHidden({ timeout: 15_000 }),
  ))
}

// Durante el sorteo y el reparto ningún cliente tiene necesariamente el turno.
// Observar todos los asientos para no perder una decisión simultánea o el regreso al lobby.
export async function waitForHandSignal(players: QaPlayer[], deadline: number): Promise<void> {
  await expect.poll(async () => {
    const states = await Promise.all(players.map(({ page }) => page.evaluate(() => {
      if (document.querySelector('[data-testid="waiting-room"]')) return 'lobby'
      if (/selecciona las cartas que vas a botar|mostrando cartas/i.test(document.body.innerText)) return 'acción'
      const choice = /^(paso|pasar|mostrar|no mostrar|continuar|no canto|no cantar|no llevo|llevo juego|no tengo juego|tengo .+|voy .+|igualar .+)$/i
      return Array.from(document.querySelectorAll('button:enabled')).some(button =>
        button.getClientRects().length > 0 && choice.test(button.textContent?.trim() ?? ''),
      ) ? 'acción' : 'espera'
    })))
    return states.includes('acción') || states.every(state => state === 'lobby')
  }, {
    timeout: Math.max(1, deadline - Date.now()),
    intervals: [100, 200, 400],
    message: 'El motor no habilitó una decisión ni devolvió a los jugadores a la sala de espera',
  }).toBe(true)
}

export type HandStrategy = 'quick-fold' | 'fold-hide' | 'fold-show' | 'disputed-showdown'

export interface HandTrace {
  chivoUserId?: string
  discardedPlayers: Set<string>
  sawShowdownWait: boolean
  sawShowdownCinematic: boolean
  privacyChecksPassed: number
}

/**
 * Conduce una mano completa interactuando exclusivamente por la UI de cada
 * contexto Playwright, hasta que todos los jugadores regresan a WaitingRoom.
 * No usa pausas arbitrarias para aserciones: espera transiciones reales del DOM.
 */
export async function playHandByUI(
  players: QaPlayer[],
  strategy: HandStrategy,
): Promise<HandTrace> {
  // Esperar salida de LOBBY (en cualquiera de los contextos).
  await expect(players[0].page.getByTestId('waiting-room')).toBeHidden({ timeout: 25_000 })

  const trace: HandTrace = {
    discardedPlayers: new Set<string>(),
    sawShowdownWait: false,
    sawShowdownCinematic: false,
    privacyChecksPassed: 0,
  }

  let opened4CardBet = false
  let openedGuerraBet = false
  let openedCanticosBet = false
  let checkedPrivacyMidHand = false
  const deadline = Date.now() + 180_000

  while (Date.now() < deadline) {
    // 1. ¿Regresaron todos los jugadores a WaitingRoom (LOBBY)?
    const waitingStates = await Promise.all(
      players.map((p) => p.page.getByTestId('waiting-room').isVisible().catch(() => false)),
    )
    if (waitingStates.every(Boolean)) {
      return trace
    }

    // 2. ¿Está visible ShowdownCinematic ("Mostrando cartas") en los contextos?
    const showdownVis = await Promise.all(
      players.map((p) => p.page.getByRole('heading', { name: /mostrando cartas/i }).isVisible().catch(() => false)),
    )
    if (showdownVis.some(Boolean)) {
      trace.sawShowdownCinematic = true
      // Verificar que en showdown disputado se revelan cartas completas reglamentarias (4 por jugador mostrado).
      if (strategy === 'disputed-showdown') {
        // La primera pantalla puede recibir el resultado antes que sus rivales.
        await Promise.all(players.map(async ({ page }) => {
          const result = page.getByRole('region', { name: 'Resultado de la mano' })
          await expect(result).toBeVisible()
          const cards = result.locator('img[alt*=" de "]')
          await expect(cards).toHaveCount(players.length * 4)
          for (const { username } of players) {
            await expect(result.locator('li', { hasText: username }).locator('img[alt*=" de "]')).toHaveCount(4)
          }
          if (process.env.E2E_SCRIPTED_DEALS === 'local') {
            // Identificar al titular por las cartas mostradas, sin usar el ganador del motor.
            const chivo = result.locator('li')
              .filter({ has: page.locator('img[alt="1 de Oros"]') })
              .filter({ has: page.locator('img[alt="6 de Oros"]') })
              .filter({ has: page.locator('img[alt="7 de Oros"]') })
            await expect(chivo).toHaveCount(1)
            await expect(chivo).toContainText('Ganador · Chivo')
            const label = await chivo.getByRole('heading').innerText()
            const holders = players.filter(p => label === p.username).map(p => p.userId)
            expect(holders).toHaveLength(1)
            if (trace.chivoUserId) expect(holders[0]).toBe(trace.chivoUserId)
            trace.chivoUserId = holders[0]
          }
          const identities = await cards.evaluateAll(images => images.map(image => image.getAttribute('alt')))
          expect(new Set(identities).size).toBe(players.length * 4)
        }))
      }
      // Carrera multicliente real: todos pulsan "Cerrar" simultáneamente y cada conexión emite la orden.
      await dismissShowdownConcurrently(players)
      continue
    }

    // 3. ¿Alguien ve SHOWDOWN_WAIT ("¿Deseas mostrar tus cartas?")?
    let acted = false
    for (const p of players) {
      const showBtn = p.page.getByRole('button', { name: /^mostrar$/i })
      const hideBtn = p.page.getByRole('button', { name: /^no mostrar$/i })
      if (await showBtn.isVisible().catch(() => false)) {
        trace.sawShowdownWait = true
        if (strategy === 'fold-show') {
          await showBtn.click()
        } else {
          await hideBtn.click()
        }
        await expect(showBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
    }
    if (acted) continue

    // 4. ¿Alguien ve PiqueRevealOverlay ("Muestra de Juego" + "Continuar")?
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

    // 5. Verificar privacidad de cartas una vez cuando todos tienen 4 cartas propias antes de SHOWDOWN.
    if (!checkedPrivacyMidHand) {
      const hands = await Promise.all(players.map((p) => readOwnPrivateCards(p.page)))
      if (hands.every((h) => h.length === 4)) {
        const allSeen = hands.flat()
        // Ninguna carta privada debe repetirse entre los contextos de distintos jugadores.
        expect(new Set(allSeen).size).toBe(allSeen.length)
        for (const c of allSeen) expect(CANONICAL_DECK.has(c)).toBe(true)
        // Ningún navegador debe mostrar en su DOM las cartas privadas de otro jugador.
        for (let i = 0; i < players.length; i++) {
          const domAlts = await players[i].page.evaluate(() =>
            Array.from(document.querySelectorAll('img[alt]')).map((el) => el.getAttribute('alt') ?? ''),
          )
          for (let j = 0; j < players.length; j++) {
            if (i === j) continue
            for (const foreignCard of hands[j]) {
              const [val, suit] = foreignCard.split('-')
              expect(domAlts).not.toContain(`${val} de ${suit}`)
            }
          }
        }
        trace.privacyChecksPassed += 1
        checkedPrivacyMidHand = true
      }
    }

    // 6. Buscar al jugador que tiene controles de turno visibles.
    for (const p of players) {
      const { page } = p

      // 6a. Prompt de JUEGO_VALIDACION ("Pasar" / "Igualar al principal" / "Llevo Juego").
      const pasarValBtn = page.getByRole('button', { name: /^pasar$/i })
      if (await pasarValBtn.isVisible().catch(() => false)) {
        await pasarValBtn.click()
        await expect(pasarValBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // 6b. Prompt de paso-juego en 4 cartas ("No cantar" / "No Llevo" o "Llevo Juego" en Guerra/Cánticos).
      const noCantarBtn = page.getByRole('button', { name: /^no cantar$|^no llevo$/i })
      if (await noCantarBtn.isVisible().catch(() => false)) {
        await noCantarBtn.click()
        await expect(noCantarBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }
      const llevoJuegoOnlyBtn = page.getByRole('button', { name: /^llevo juego$/i })
      if (await llevoJuegoOnlyBtn.isVisible().catch(() => false)) {
        await llevoJuegoOnlyBtn.click()
        // El aviso se cierra al enviar la orden. Hasta que llegue PIQUE_REVEAL
        // puede reaparecer el Paso del turno anterior en el mismo navegador.
        await expect(page.getByRole('button', { name: /^continuar$/i })).toBeVisible({ timeout: 10_000 })
        await expect(llevoJuegoOnlyBtn).toBeHidden()
        acted = true
        break
      }

      // 6c. DECLARAR_JUEGO ("Tengo ...", "Llevo juego", "No Tengo Juego").
      const declareBtn = page.getByRole('button', { name: /^tengo |^no tengo juego$|^llevo juego$/i }).first()
      if (await declareBtn.isVisible().catch(() => false)) {
        await declareBtn.click()
        await expect(declareBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // 6d. DESCARTE ("Selecciona las cartas que vas a botar").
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
        trace.discardedPlayers.add(p.username)
        acted = true
        break
      }

      // 6e. PIQUE con monto ya fijado ("VOY $..." o "IGUALAR $...").
      const voyFixedBtn = page.getByRole('button', { name: /^(voy|igualar)\s*\$/i }).first()
      if (await voyFixedBtn.isVisible().catch(() => false)) {
        await voyFixedBtn.click()
        await expect(voyFixedBtn).toBeHidden({ timeout: 10_000 })
        acted = true
        break
      }

      // 6f. Turno de apuesta libre (PIQUE Mano, APUESTA_4_CARTAS, GUERRA, CANTICOS, GUERRA_JUEGO).
      const pasoBtn = page.getByRole('button', { name: /^paso$/i })
      if (await pasoBtn.isVisible().catch(() => false)) {
        const irCallBtn = page.getByRole('button', { name: /^ir\s+[\d.,]+$/i }).first()
        const hasCallBtn = await irCallBtn.isVisible().catch(() => false)
        const ownCount = (await readOwnPrivateCards(page)).length

        if (ownCount === 2) {
          // Fase PIQUE: Mano abre con $5.000 para entrar a 4 cartas.
          await bet5000ByUI(page)
          await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
        } else if (strategy === 'quick-fold') {
          // Cierre rápido en APUESTA_4_CARTAS: el primero abre $5.000 y los demás hacen Paso.
          if (hasCallBtn) {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!opened4CardBet || (trace.discardedPlayers.size > 0 && !openedGuerraBet)) {
            if (trace.discardedPlayers.size > 0) openedGuerraBet = true
            else opened4CardBet = true
            await bet5000ByUI(page)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else if (strategy === 'disputed-showdown') {
          if (trace.discardedPlayers.size === 0) {
            // APUESTA_4_CARTAS antes del descarte: todos check para ir a descarte.
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            // GUERRA (o GUERRA_JUEGO): igualar la apuesta de $5.000 para disputar el pozo.
            await irCallBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!openedGuerraBet) {
            // Primer turno tras el descarte (GUERRA): abrir con $5.000.
            openedGuerraBet = true
            await bet5000ByUI(page)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!openedCanticosBet) {
            // CANTICOS: abrir con $5.000 para ir a SHOWDOWN disputado con todas las manos reveladas.
            openedCanticosBet = true
            await bet5000ByUI(page)
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else {
            // GUERRA_JUEGO u otra ronda posterior: check para ir a showdown.
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          }
        } else {
          // fold-hide / fold-show: check en APUESTA_4_CARTAS → DESCARTE → abrir $5.000 en GUERRA
          // y el rival hace Paso → entra a SHOWDOWN_WAIT (Mostrar / No Mostrar).
          if (trace.discardedPlayers.size === 0) {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (hasCallBtn) {
            await pasoBtn.click()
            await expect(pasoBtn).toBeHidden({ timeout: 10_000 })
          } else if (!openedGuerraBet) {
            openedGuerraBet = true
            await bet5000ByUI(page)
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

  throw new Error(`Tiempo agotado esperando cierre de mano (${strategy})`)
}

export async function verifyHandMCI(opts: {
  previousGameIds: string[]
  players: QaPlayer[]
  walletsBefore: WalletSnapshot
  expectedDeal?: number | '12-dos'
  expectedGuerra?: 'canto' | 'igualada'
  expectReplay?: boolean
}): Promise<{ gameId: string; walletsAfter: WalletSnapshot; rakeCents: number; ledgerRows: LedgerRow[] }> {
  const { previousGameIds, players, walletsBefore, expectReplay = false } = opts
  const prevSet = new Set(previousGameIds)
  const userIds = players.map((p) => p.userId)

  // Esperar a que Postgres registre el nuevo game_id en el ledger para estos usuarios.
  let gameId = ''
  await expect
    .poll(() => {
      const all = getKnownGameIds(userIds)
      const created = all.find((id) => !prevSet.has(id))
      if (created) gameId = created
      return Boolean(created)
    }, { timeout: 15_000 })
    .toBe(true)

  // El replay local puede existir aunque falle la escritura en PostgreSQL.
  // El panel cuenta la partida por finished_at. Exigir la fecha incluso sin grabación.
  const closure = () => psqlQuery(
    `select g.status, g.finished_at is not null, count(r.game_id)
       from public.games g left join public.game_replays r on g.id = r.game_id
      where g.id = :'game'::uuid group by g.status, g.finished_at`,
    { game: gameId },
  )
  if (expectReplay) {
    await expect.poll(closure, { timeout: 15_000 }).toBe('finished|t|1')
  } else {
    expect(closure()).toBe('finished|t|0')
  }
  if (opts.expectedDeal && process.env.E2E_SCRIPTED_DEALS === 'local') {
    expect(readFileSync('/tmp/repartos/' + gameId, 'utf8')).toBe(String(opts.expectedDeal))
  }
  const ledgerRows = getLedgerForGame(gameId)
  expect(ledgerRows.length).toBeGreaterThan(0)

  // Oráculo I: ninguna referencia duplicada por (user_id, reference_id).
  const seenRefs = new Set<string>()
  for (const row of ledgerRows) {
    if (row.reference_id) {
      const key = `${row.user_id}:${row.reference_id}`
      expect(seenRefs.has(key), `Referencia duplicada en ledger: ${key}`).toBe(false)
      seenRefs.add(key)
    }
  }

  // Oráculo C: conciliación exacta por usuario + conservación ΣΔwallet + rake = 0.
  const walletsAfter = getWallets(userIds)
  let sumDeltaWallets = 0
  let rakeCents = 0

  for (const p of players) {
    const userRows = ledgerRows.filter((r) => r.user_id === p.userId)
    const credits = userRows
      .filter((r) => r.direction === 'credit')
      .reduce((acc, r) => acc + Number(r.amount_cents), 0)
    const debits = userRows
      .filter((r) => r.direction === 'debit')
      .reduce((acc, r) => acc + Number(r.amount_cents), 0)
    const userRake = userRows
      .filter((r) => r.type === 'rake' && r.direction === 'debit')
      .reduce((acc, r) => acc + Number(r.amount_cents), 0)
    rakeCents += userRake

    const before = walletsBefore[p.userId]
    const after = walletsAfter[p.userId]
    expect(after, `Wallet de ${p.username} no cuadra con ledger`).toBe(before + credits - debits)
    sumDeltaWallets += after - before

    // Verificar que el saldo visible en WaitingRoom coincide con la BD local.
    const expectedText = formatCop(after)
    const rowInLobby = players[0].page
      .locator('[data-testid^="waiting-player-"]', { hasText: p.username })
      .first()
    await expect(rowInLobby).toContainText(expectedText, { timeout: 10_000 })
  }

  expect(sumDeltaWallets + rakeCents, 'ΣΔwallet + rake debe ser 0').toBe(0)

  // Oráculo M: verificar inventario exacto de las 28 identidades canónicas en el checkpoint privado del servidor.
  const checkpoints = psqlJson<
    Array<{
      deck: string[]
      bottomCard: string
      hands: string[]
    }>
  >(
    `select coalesce(jsonb_agg(jsonb_build_object(
       'deck', coalesce(private_state->'deck', '[]'::jsonb),
       'bottomCard', coalesce(private_state->'gameState'->>'bottomCard', ''),
       'hands', coalesce((
         select jsonb_agg(coalesce(p->'serverState'->>'cards', ''))
         from jsonb_array_elements(private_state->'players') p
       ), '[]'::jsonb)
     )), '[]')
     from public.game_recovery_checkpoints where game_id = :'gid'::uuid`,
    { gid: gameId },
  )
  expect(checkpoints.length).toBeGreaterThanOrEqual(1)
  for (const cp of checkpoints) {
    const cardsInHands = cp.hands.flatMap((h) => h.split(',').filter(Boolean))
    const allCards = [...cp.deck, ...cardsInHands, ...(cp.bottomCard ? [cp.bottomCard] : [])].sort()
    expect(allCards, `Inventario de 28 cartas descuadrado en checkpoint de ${gameId}`).toEqual(
      CANONICAL_DECK_ARRAY,
    )
  }

  // En manos cerradas por finalizeShowdown, contrastar también el replay privado del servidor (sin UI de admin).
  if (expectReplay) {
    if (!LOCAL_INTERNAL_SECRET) throw new Error('Falta E2E_INTERNAL_SECRET del motor local')
    // Confirmar que sin secreto interno el acceso al replay crudo es 403 (Admin Blindness).
    const unauth = await fetch(`${LOCAL_GAME_SERVER_URL}/api/replays/${gameId}`)
    expect(unauth.status).toBe(403)

    let replayData: {
      game_id?: string
      timeline?: Array<Record<string, unknown>>
      players?: Array<{ cards?: string }>
    } | null = null
    await expect
      .poll(async () => {
        const res = await fetch(`${LOCAL_GAME_SERVER_URL}/api/replays/${gameId}`, {
          redirect: 'error',
          headers: { 'x-internal-secret': LOCAL_INTERNAL_SECRET },
        })
        if (!res.ok) return false
        const body = (await res.json()) as { ok?: boolean; data?: typeof replayData }
        if (body.ok && body.data) {
          replayData = body.data
          return true
        }
        return false
      }, { timeout: 15_000 })
      .toBe(true)

    const parsed = replayData as {
      game_id?: string
      timeline?: Array<Record<string, unknown>>
      players?: Array<{ cards?: string }>
    } | null
    expect(parsed?.game_id).toBe(gameId)
    expect((parsed?.timeline ?? []).length).toBeGreaterThan(0)
    if (opts.expectedGuerra && process.env.E2E_SCRIPTED_DEALS === 'local') {
      const actions = (parsed?.timeline ?? []).filter(e => e.event === 'action' && e.phase === 'GUERRA')
      const canto = opts.expectedGuerra === 'canto'
      expect(actions.map(e => e.action)).toEqual(canto ? ['voy', 'paso', 'llevo-juego-inmediato'] : ['voy', 'igualar'])
      expect(actions.every(e => typeof e.player === 'string' && e.player.length > 0)).toBe(true)
      expect(actions[0].player).not.toBe(actions[1].player)
      if (canto) expect(actions[2].player).toBe(actions[1].player)
    }
    const replayCards = (parsed?.players ?? []).flatMap((p) => (p.cards ?? '').split(',').filter(Boolean))
    expect(new Set(replayCards).size).toBe(replayCards.length)
    for (const c of replayCards) expect(CANONICAL_DECK.has(c)).toBe(true)
  }

  return { gameId, walletsAfter, rakeCents, ledgerRows }
}
