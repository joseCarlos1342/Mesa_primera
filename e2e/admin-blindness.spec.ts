import { test, expect } from '@playwright/test'
import { ensureAdminState } from './helpers/admin-session'

test.use({
  storageState: async ({ browser, baseURL }, use) => use(await ensureAdminState(browser, baseURL)),
})

test('el espectador recibe el resumen de una sala real sin cartas ni revelaciones', async ({ page }) => {
  await page.goto('/admin/tables')
  const link = page.locator('a[href^="/admin/spectate/"]').first()
  await expect(link, 'Se necesita una sala sintética en vivo').toBeVisible()
  const route = await link.getAttribute('href')
  if (!route) throw new Error('Falta el enlace de supervisión')
  let summary = false
  let forbidden = false
  page.on('websocket', socket => {
    socket.on('framereceived', ({ payload }) => {
      const frame = payload.toString()
      if (frame.includes('admin:overview')) {
        summary = true
        if (/cards|bottomCard|lastAction|supabaseUserId|piquePot|main_pot_cents|pique_pot_cents|\bpot\b/i.test(frame)) forbidden = true
      }
      if (/private-cards|pique-fold-reveal|fold-return-cards/.test(frame)) forbidden = true
    })
  })
  await page.goto(route)
  await expect(page.getByRole('heading', { name: /modo espectador/i })).toBeVisible()
  await expect.poll(() => summary).toBe(true)
  expect(forbidden).toBe(false)
  await expect(page.getByText('Pozo', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Última Acción')).toHaveCount(0)
})
