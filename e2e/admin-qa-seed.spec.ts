import { test, expect, type Page } from '@playwright/test'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { loginPlayer } from './helpers/player-session'
import { REPO_ROOT } from './helpers/admin-session'

/**
 * Genera actividad real del jugador QA para revisar el admin con datos:
 * solicitud de depósito, solicitud de retiro y mensaje de soporte.
 * Solo contra la base de desarrollo (playwright.config bloquea hosts remotos).
 */

const NOTE = 'QA rediseño admin'
const RECEIPT = path.join(REPO_ROOT, 'apps', 'web', 'public', 'icons', 'apple-touch-icon-180.png')
const shot = (name: string) => path.join(REPO_ROOT, 'qa-artifacts', 'admin-qa', `${name}.png`)

const PLAYER_STATE = path.join(REPO_ROOT, 'qa-artifacts', '.auth', 'player.json')

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 390, height: 844 } })

/** Reutiliza la sesión (y la cookie de dispositivo de confianza) para no pedir OTP en cada test. */
test.beforeAll(async ({ browser }) => {
  if (existsSync(PLAYER_STATE)) return
  mkdirSync(path.dirname(PLAYER_STATE), { recursive: true })
  const context = await browser.newContext()
  const page = await context.newPage()
  await loginPlayer(page)
  await context.storageState({ path: PLAYER_STATE })
  await context.close()
})

test.use({ storageState: async ({}, use) => use(existsSync(PLAYER_STATE) ? PLAYER_STATE : undefined) })

async function ensureLoggedIn(page: Page) {
  await page.goto('/dashboard')
  if (page.url().includes('/login')) await loginPlayer(page)
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000)
  await ensureLoggedIn(page)
})

test('jugador solicita un depósito', async ({ page }) => {
  await page.goto('/wallet/deposit')
  await page.getByLabel(/monto que enviaste/i).fill('20000')
  await page.locator('input[type="file"]').setInputFiles(RECEIPT)
  await page.getByLabel(/notas/i).fill(NOTE)
  await page.getByRole('button', { name: /confirmar depósito/i }).click()
  await expect(page.getByRole('button', { name: /enviando/i })).toHaveCount(0, { timeout: 45_000 })
  await expect(page.getByRole('alert').filter({ hasText: /error|no se pudo|inválid/i })).toHaveCount(0)
  await page.screenshot({ path: shot('player-deposit'), fullPage: true })
})

test('jugador solicita un retiro', async ({ page }) => {
  await page.goto('/wallet/withdraw')
  await page.getByLabel(/monto a retirar/i).fill('10000')
  await page.getByLabel(/cuenta donde recibes/i).fill(`Nequi 3000000002 a nombre de QA (${NOTE})`)
  await page.getByRole('button', { name: /retir|solicitar|enviar/i }).last().click()
  await expect(page.getByRole('button', { name: /enviando/i })).toHaveCount(0, { timeout: 45_000 })
  await expect(page.getByRole('alert').filter({ hasText: /error|no se pudo|inválid|insuficiente/i })).toHaveCount(0)
  await page.screenshot({ path: shot('player-withdraw'), fullPage: true })
})

test('jugador escribe a soporte', async ({ page }) => {
  await page.goto('/dashboard')
  await page.getByRole('button', { name: /soporte|ayuda|chat|mensaje/i }).first().click()
  await page.getByRole('button', { name: /nueva consulta/i }).click()
  const box = page.getByRole('textbox').last()
  await expect(box).toBeVisible()
  await box.fill(`Hola, mensaje de prueba (${NOTE}).`)
  await box.press('Enter')
  await expect(page.getByText(`Hola, mensaje de prueba (${NOTE}).`).first()).toBeVisible({ timeout: 20_000 })
  await page.screenshot({ path: shot('player-support'), fullPage: true })
})

test('jugador reporta un problema', async ({ page }) => {
  await page.goto('/dashboard')
  await page.getByRole('button', { name: /soporte|ayuda|chat|mensaje/i }).first().click()
  await page.getByRole('button', { name: /reportar un problema/i }).click()
  await page.getByRole('button', { name: /otro problema/i }).click()
  const fields = page.locator('[role="dialog"] textarea, [role="dialog"] input[type="text"], textarea')
  const count = await fields.count()
  for (let i = 0; i < count; i++) {
    if (await fields.nth(i).isVisible()) await fields.nth(i).fill(`Reporte de prueba para revisar el admin (${NOTE}).`)
  }
  await page.getByRole('button', { name: /enviar|reportar|crear/i }).last().click()
  await expect(page.getByRole('button', { name: /enviando/i })).toHaveCount(0, { timeout: 30_000 })
  await page.screenshot({ path: shot('player-issue'), fullPage: true })
})
