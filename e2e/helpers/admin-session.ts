import { expect, type Browser, type Page } from '@playwright/test'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { requireE2EAdminCredentials } from '../credentials'

export const REPO_ROOT = path.resolve(__dirname, '..', '..')
export const ADMIN_STATE_PATH = path.join(REPO_ROOT, 'qa-artifacts', '.auth', 'admin.json')

/**
 * Inicia sesión como admin y guarda el storageState. Requiere el salto
 * temporal de MFA de desarrollo (`ADMIN_MFA_DEV_BYPASS=1`) para llegar a /admin.
 */
export async function loginAdmin(page: Page) {
  const { email, password } = requireE2EAdminCredentials()
  await page.goto('/login/admin')
  await page.fill('input[name="email"]', email)
  await page.fill('input[name="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL((url) => /^\/(admin(\/|$)|login\/admin\/mfa)/.test(url.pathname), { timeout: 30_000 })
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin(?:\?|$)/, { timeout: 30_000 })
}

export async function ensureAdminState(browser: Browser, { fresh = false } = {}) {
  if (!fresh && existsSync(ADMIN_STATE_PATH)) return ADMIN_STATE_PATH
  mkdirSync(path.dirname(ADMIN_STATE_PATH), { recursive: true })
  const context = await browser.newContext()
  const page = await context.newPage()
  await loginAdmin(page)
  await context.storageState({ path: ADMIN_STATE_PATH })
  await context.close()
  return ADMIN_STATE_PATH
}
