import { test as base, expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ensureAdminState, REPO_ROOT } from './helpers/admin-session'

// Usar el mismo protocolo y decodificador que el cliente de la aplicación.
const web = createRequire(path.join(REPO_ROOT, 'apps/web/package.json'))
const sdk = createRequire(web.resolve('@colyseus/sdk'))
const { Client, Protocol } = web('@colyseus/sdk')
const { decode } = sdk('@colyseus/schema')
const { unpack } = sdk('msgpackr')

function visibleOverview(value: unknown, seats: Seat[]): boolean {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'phase,players') return false
  if (!('phase' in value) || typeof value.phase !== 'string' || !['PAUSA', 'LOBBY', 'EN JUEGO'].includes(value.phase)) return false
  if (!('players' in value) || !Array.isArray(value.players) || value.players.length !== seats.length) return false
  // Las claves públicas tampoco deben transportar identificadores privados ni cartas.
  const expected = new Map(seats.map((seat, i) => [seat.sessionId, 'QA ' + (i + 1)]))
  for (const player of value.players) {
    if (!player || Object.keys(player).sort().join() !== 'connected,id,nickname'
      || typeof player.connected !== 'boolean' || expected.get(player.id) !== player.nickname
      || !expected.delete(player.id)) return false
  }
  return expected.size === 0
}

type Seat = {
  sessionId: string
  roomId: string
  state: { phase: string; adminPaused: boolean }
  connection: { isOpen: boolean }
  onMessage(type: string, listener: (cards: unknown) => void): void
  send(type: string, payload: object): void
  leave(): Promise<unknown>
}

// El desmontaje no debe enviar de nuevo un cierre que pudo haberse aplicado.
const closing = new WeakSet<Seat[]>()

async function closeRoom(panel: Page, seats: Seat[]) {
  const roomId = seats[0].roomId
  closing.add(seats)
  const controls = panel.locator(`a[href="/admin/spectate/${roomId}"]`).locator('..')
  panel.once('dialog', dialog => dialog.accept())
  await controls.getByRole('button', { name: 'Cerrar sala' }).click({ timeout: 10_000 })
  await expect.poll(() => seats.every(seat => !seat.connection.isOpen)).toBe(true)
  await expect(controls).toHaveCount(0)
  await expect(panel.getByText(/^\d+ salas? activas?$/)).toBeVisible()
}

const test = base.extend<{ seats: Seat[] }>({
  // El desmontaje de la fixture dispone de su propio plazo incluso si vence el test.
  seats: [async ({ context }, use) => {
    const seats: Seat[] = []
    try {
      await use(seats)
    } finally {
      try {
        if (!closing.has(seats) && seats.some(seat => seat.connection.isOpen)) {
          const panel = await context.newPage()
          await panel.goto('/admin/tables')
          const id = seats[0].roomId
          if (await panel.locator(`a[href="/admin/spectate/${id}"]`).count()) await closeRoom(panel, seats)
        }
      } finally {
        await Promise.allSettled(seats.filter(seat => seat.connection.isOpen).map(seat => seat.leave()))
      }
    }
  }, { timeout: 45_000 }],
})

test.use({
  storageState: async ({ browser, baseURL }, use) => use(await ensureAdminState(browser, baseURL)),
})

function localDeal() {
  const raw = process.env.E2E_ADMIN_DEAL
  if (!raw) throw new Error('Prepara una mesa y tres sesiones sintéticas locales en E2E_ADMIN_DEAL')
  let data: unknown
  try { data = JSON.parse(raw) } catch { throw new Error('Configuración local de reparto inválida') }
  if (!data || typeof data !== 'object' || !('tableName' in data) || !('players' in data)
    || typeof data.tableName !== 'string' || !data.tableName.trim() || !Array.isArray(data.players)
    || data.players.length !== 3 || !data.players.every((p: Record<string, unknown>) =>
      p && typeof p.userId === 'string' && p.userId && typeof p.accessToken === 'string' && p.accessToken)) {
    throw new Error('La prueba requiere una mesa y tres sesiones locales válidas')
  }
  return data as { tableName: string; players: { userId: string; accessToken: string }[] }
}

test('el espectador solo recibe resúmenes durante el reparto de una mano', async ({ page, baseURL, context, seats }) => {
  test.setTimeout(210_000)
  const endpoint = process.env.E2E_GAME_SERVER_URL ?? 'http://127.0.0.1:2567'
  for (const target of [baseURL, endpoint]) {
    if (!target || !['localhost', '127.0.0.1'].includes(new URL(target).hostname)) {
      throw new Error('El reparto sintético solo se ejecuta en local')
    }
  }
  const { tableName, players } = localDeal()
  const dealt = new Set<Seat>()
  for (const { userId, accessToken } of players) {
    const client = new Client(endpoint)
    const options = { tableName, userId, accessToken, deviceId: randomUUID(), nickname: `QA ${seats.length + 1}` }
    const seat: Seat = seats.length
      ? await client.joinById(seats[0].roomId, options)
      : await client.create('mesa', options)
    seats.push(seat)
    seat.onMessage('private-cards', cards => {
      if (Array.isArray(cards) && cards.length === 2) dealt.add(seat)
      else dealt.delete(seat)
    })
    seat.onMessage('*', () => {})
  }

  const roomId = seats[0].roomId
  const route = `/admin/spectate/${roomId}`
  const phases = new Set<string>()
  // Colyseus envía una instantánea inicial vacía. Construirla con el esquema de
  // esta rama y su tsconfig evita aceptar una instantánea con datos de la mesa.
  const blank = execFileSync(process.execPath, ['-e', `
    const { require: load } = require('tsx/cjs/api')
    const { GameState } = load('./src/schemas/GameState.ts', process.cwd() + '/package.json')
    const { SchemaSerializer } = require('node:module').createRequire(require.resolve('colyseus'))('@colyseus/core')
    const serializer = new SchemaSerializer()
    serializer.reset(new GameState())
    process.stdout.write(serializer.getFullState())
  `], { cwd: path.join(REPO_ROOT, 'apps/game-server') })
  let forbidden = false
  page.on('websocket', socket => {
    if (!new URL(socket.url()).pathname.endsWith('/' + roomId)) return
    let receivedInitial = false
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') {
        forbidden = true
        return
      }
      if (payload[0] === Protocol.ROOM_STATE) {
        if (receivedInitial || !blank.equals(payload)) forbidden = true
        receivedInitial = true
        return
      }
      if (payload[0] === Protocol.ROOM_STATE_PATCH || payload[0] === Protocol.ROOM_DATA_BYTES) forbidden = true
      if (payload[0] !== Protocol.ROOM_DATA) return
      const cursor = { offset: 1 }
      const type = decode.stringCheck(payload, cursor) ? decode.string(payload, cursor) : null
      const summary = type ? unpack(payload, { start: cursor.offset }) : null
      if (type === 'spectator:joined' && summary?.roomId === roomId && Object.keys(summary).length === 1) return
      if (type === 'admin:moderation-state' && Array.isArray(summary?.mutedPlayerIds)
        && !summary.mutedPlayerIds.length && Object.keys(summary).length === 1) return
      if (type !== 'admin:overview') {
        forbidden = true
        return
      }
      if (!visibleOverview(summary, seats)) forbidden = true
      else phases.add(summary.phase)
    })
  })
  await page.goto('/admin/tables')
  await page.locator(`a[href="${route}"]`).click()
  await expect(page.getByRole('heading', { name: /modo espectador/i })).toBeVisible()
  await expect.poll(() => phases.has('LOBBY')).toBe(true)
  for (const seat of seats) seat.send('toggleReady', { isReady: true })
  // El sorteo inicial también reparte cartas, hasta que aparece el primer oro.
  await expect.poll(() => seats.every(seat => seat.state.phase === 'PIQUE' && dealt.has(seat)),
    { timeout: 150_000 }).toBe(true)
  await expect(page.getByText('EN JUEGO', { exact: true })).toBeVisible()
  expect(phases.has('EN JUEGO')).toBe(true)

  // Una pausa posterior al reparto confirma que seguimos observando el mismo canal.
  const panel = await context.newPage()
  await panel.goto('/admin/tables')
  const controls = panel.locator(`a[href="${route}"]`).locator('..')
  await test.step('El panel confirma la pausa de la misma sala', async () => {
    const pause = controls.getByRole('button', { name: 'Pausar', exact: true })
    await pause.click()
    await expect(controls.getByRole('button', { name: 'Reanudar', exact: true })).toBeVisible()
  })
  await test.step('Los tres jugadores y el espectador reciben la pausa', async () => {
    await expect.poll(() => seats.every(seat => seat.connection.isOpen && seat.state.adminPaused)).toBe(true)
    await expect.poll(() => phases.has('PAUSA')).toBe(true)
    await expect(page.getByText('PAUSA', { exact: true })).toBeVisible()
  })
  const metrics = page.getByText('Fase', { exact: true }).locator('../..')
  await expect(metrics.getByText('Jugadores', { exact: true })).toBeVisible()
  await expect(metrics.getByText(/^(Pozo|Última Acción)$/i)).toHaveCount(0)
  await closeRoom(panel, seats)
  expect(forbidden).toBe(false)
})
