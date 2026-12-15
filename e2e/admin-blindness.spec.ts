import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import path from 'node:path'
import { ensureAdminState, REPO_ROOT } from './helpers/admin-session'

// Usar el mismo protocolo y decodificador que el cliente de la aplicación.
const web = createRequire(path.join(REPO_ROOT, 'apps/web/package.json'))
const sdk = createRequire(web.resolve('@colyseus/sdk'))
const { Protocol } = web('@colyseus/sdk')
const { decode } = sdk('@colyseus/schema')
const { unpack } = sdk('msgpackr')

function visibleOverview(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'phase,players') return false
  if (!('phase' in value) || !['PAUSA', 'LOBBY', 'EN JUEGO'].includes(String(value.phase))) return false
  return 'players' in value && Array.isArray(value.players) && value.players.length > 0
    && value.players.every(player => player && Object.keys(player).sort().join() === 'connected,id,nickname'
      && typeof player.nickname === 'string' && typeof player.id === 'string' && typeof player.connected === 'boolean')
}

test.use({
  storageState: async ({ browser, baseURL }, use) => use(await ensureAdminState(browser, baseURL)),
})

test('el espectador recibe el resumen de una sala real sin cartas ni revelaciones', async ({ page }) => {
  await page.goto('/admin/tables')
  const occupied = page.locator('p').filter({ hasText: /Jugadores\s+[1-9]\d*\// }).first()
  const link = occupied.locator('../..').getByRole('link', { name: 'Supervisar' })
  await expect(link, 'Se necesita una sala sintética en vivo').toBeVisible()
  const route = await link.getAttribute('href')
  if (!route) throw new Error('Falta el enlace de supervisión')
  let summary = false
  let forbidden = false
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' || payload[0] !== Protocol.ROOM_DATA) return
      const cursor = { offset: 1 }
      if (!decode.stringCheck(payload, cursor)) return
      const type = decode.string(payload, cursor)
      if (type === 'admin:overview') {
        summary = true
        if (!visibleOverview(unpack(payload, { start: cursor.offset }))) forbidden = true
      }
      if (['private-cards', 'pique-fold-reveal', 'fold-return-cards'].includes(type)) forbidden = true
    })
  })
  await page.goto(route)
  await expect(page.getByRole('heading', { name: /modo espectador/i })).toBeVisible()
  await expect.poll(() => summary).toBe(true)
  expect(forbidden).toBe(false)
  const metrics = page.getByText('Fase', { exact: true }).locator('../..')
  await expect(metrics.getByText('Jugadores', { exact: true })).toBeVisible()
  await expect(metrics.getByText(/^(Pozo|Última Acción)$/i)).toHaveCount(0)
})
