import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { REPO_ROOT } from './helpers/admin-session'

/**
 * Pantallas de acceso del admin: deben seguir el modo claro/oscuro del dispositivo
 * (sin cookie admin_theme) y no desbordar en móvil.
 */

const ROUTES = ['/login/admin', '/login/admin/mfa', '/login/admin/recovery', '/login/admin/password']
const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const

for (const scheme of ['light', 'dark'] as const) {
  test(`acceso admin sigue el tema ${scheme} del dispositivo`, async ({ browser }) => {
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({ colorScheme: scheme, viewport: { width: viewport.width, height: viewport.height } })
      const page = await context.newPage()
      const dir = path.join(REPO_ROOT, 'qa-artifacts', 'admin-auth', scheme, viewport.name)
      mkdirSync(dir, { recursive: true })
      for (const route of ROUTES) {
        await page.goto(route)
        const layout = page.locator('.admin-layout').first()
        await expect(layout).toHaveAttribute('data-theme', 'system')
        const bg = await layout.evaluate((node) => getComputedStyle(node).backgroundColor)
        expect(bg, `${route} fondo`).toBe(scheme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)')
        const htmlBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)
        expect(htmlBg, `${route} fondo del documento`).toBe(bg)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        expect(overflow, `${route} desborda`).toBeLessThanOrEqual(1)
        await page.screenshot({ path: path.join(dir, `${route.split('/').filter(Boolean).join('_')}.png`), fullPage: true })
      }
      await context.close()
    }
  })
}
