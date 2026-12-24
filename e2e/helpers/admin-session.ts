import { createHmac } from 'node:crypto'
import { expect, type Browser, type Page } from '@playwright/test'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { requireE2EAdminCredentials } from '../credentials'

export const REPO_ROOT = path.resolve(__dirname, '..', '..')
export const ADMIN_STATE_PATH = path.join(REPO_ROOT, 'qa-artifacts', '.auth', `admin-${process.pid}.json`)

// Solo para la cuenta sintética de pruebas que ya tiene TOTP verificado.
export function adminTotp() {
  const key = process.env.E2E_ADMIN_TOTP_SECRET?.trim().toUpperCase().replace(/=+$/, '')
  if (!key || !/^[A-Z2-7]{16,}$/.test(key)) throw new Error('Falta el secreto TOTP de la cuenta de prueba')
  const bits = Array.from(key, char => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0')).join('')
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const digest = createHmac('sha1', bytes).update(counter).digest()
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

export async function loginAdmin(page: Page) {
  const { email, password } = requireE2EAdminCredentials()
  await page.goto('/login/admin')
  await page.fill('input[name="email"]', email)
  await page.fill('input[name="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL((url) => /^\/(admin(\/|$)|login\/admin\/mfa)/.test(url.pathname), { timeout: 30_000 })
  if (new URL(page.url()).pathname === '/login/admin/mfa') {
    const totp = page.locator('#admin-totp')
    await totp.fill(adminTotp())
    await totp.locator('xpath=ancestor::form').getByRole('button', { name: /verificar|confirmar/i }).click()
  }
  await expect(page).toHaveURL(/\/admin(?:\?|$)/, { timeout: 30_000 })
}

// Un archivo de otra ejecución puede pertenecer a un dispositivo ya invalidado.
let sessionSaved = false

export async function ensureAdminState(browser: Browser, baseURL: string | undefined, { fresh = false } = {}) {
  if (!baseURL) throw new Error('Configura la URL de Playwright para la sesión administrativa')
  if (!fresh && sessionSaved && existsSync(ADMIN_STATE_PATH)) return ADMIN_STATE_PATH
  mkdirSync(path.dirname(ADMIN_STATE_PATH), { recursive: true })
  const context = await browser.newContext({ baseURL })
  try {
    await loginAdmin(await context.newPage())
    await context.storageState({ path: ADMIN_STATE_PATH })
    sessionSaved = true
  } finally {
    await context.close()
  }
  return ADMIN_STATE_PATH
}
