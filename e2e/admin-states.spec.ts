import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { ensureAdminState, REPO_ROOT } from './helpers/admin-session'

/** Estados interactivos del admin que una captura estática no cubre (selección, diálogos). */

const OUT = path.join(REPO_ROOT, 'qa-artifacts', 'admin-states')
mkdirSync(OUT, { recursive: true })

for (const theme of ['dark', 'light'] as const) {
  test(`estados interactivos (${theme})`, async ({ browser, baseURL }) => {
    test.setTimeout(180_000)
    const state = await ensureAdminState(browser, baseURL)
    const host = new URL(baseURL ?? 'http://127.0.0.1:3000').hostname
    const context = await browser.newContext({ storageState: state, viewport: { width: 1440, height: 900 }, colorScheme: theme })
    await context.addCookies([{ name: 'admin_theme', value: theme, domain: host, path: '/' }])
    const page = await context.newPage()

    // Broadcast: el tipo seleccionado conserva icono y texto visibles
    await page.goto('/admin/broadcast')
    await page.getByRole('button', { name: 'Mantenimiento' }).click()
    const selected = page.getByRole('button', { name: 'Mantenimiento' })
    await expect(selected).toHaveAttribute('aria-pressed', 'true')
    await expect(selected.getByText('Mantenimiento')).toBeVisible()
    await page.getByLabel('Título').fill('Ventana técnica')
    await page.getByLabel('Mensaje').fill('Pausaremos el lobby a medianoche.')
    await expect(page.getByRole('button', { name: /ejecutar envío/i })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Anuncio del Sistema' })).toHaveAttribute('aria-pressed', 'false')
    await page.screenshot({ animations: 'disabled', path: path.join(OUT, `${theme}-broadcast.png`), fullPage: true })

    // Usuarios: diálogos de saldo y sanciones opacos y legibles
    await page.getByRole('link', { name: 'Usuarios', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
    // Escribir en dos pasos debe conservar el foco al recibir la primera respuesta.
    const search = page.getByRole('searchbox', { name: 'Buscar usuario' })
    await search.fill('Prueba')
    await expect(page).toHaveURL(/\/admin\/users\?q=Prueba$/)
    await expect(search).toBeFocused()
    await page.keyboard.type('Mesa')
    await expect(page).toHaveURL(/\/admin\/users\?q=PruebaMesa$/)
    await search.clear()
    await expect(page).toHaveURL(/\/admin\/users$/)
    const balance = page.getByRole('button', { name: 'Ajustar saldo' }).first()
    await expect(balance).toBeVisible()
    await balance.click()
    const dialog = page.getByRole('dialog', { name: 'Ajustar Saldo' })
    await expect(dialog).toBeVisible()
    const bg = await dialog.evaluate((node) => getComputedStyle(node).backgroundColor)
    expect(bg).not.toMatch(/rgba\(.*, 0\)|transparent/)
    await page.screenshot({ animations: 'disabled', path: path.join(OUT, `${theme}-users-balance.png`) })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^Sanciones/ }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.screenshot({ animations: 'disabled', path: path.join(OUT, `${theme}-users-sanctions.png`) })
    await page.keyboard.press('Escape')
    // Diálogo del sistema (AdminSheet): opaco y con el tema activo
    await expect(page.getByRole('dialog')).toBeHidden()
    await page.getByRole('link', { name: 'Mesas', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/tables$/)
    await page.getByRole('button', { name: /nueva mesa/i }).click()
    const sheet = page.getByRole('dialog', { name: 'Nueva mesa' })
    await expect(sheet).toBeVisible()
    expect(await sheet.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(theme === 'dark' ? 'rgb(10, 10, 10)' : 'rgb(255, 255, 255)')
    await page.getByRole('radio', { name: 'Personalizada' }).click()
    await page.screenshot({ animations: 'disabled', path: path.join(OUT, `${theme}-sheet.png`) })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: /nueva mesa/i }).click()
    await page.getByRole('radio', { name: 'Personalizada' }).click()
    await expect.poll(async () => {
      const box = await sheet.boundingBox()
      return box ? box.y + box.height : Infinity
    }).toBeLessThanOrEqual(845)
    await page.screenshot({ animations: 'disabled', path: path.join(OUT, `${theme}-sheet-mobile.png`) })
    await context.close()

    // Acceso: nueva clave sigue el tema del dispositivo
    const anon = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme })
    const anonPage = await anon.newPage()
    await anonPage.goto('/login/admin/password')
    await expect(anonPage.locator('.admin-layout').first()).toHaveAttribute('data-theme', 'system')
    await anonPage.screenshot({ path: path.join(OUT, `${theme}-password.png`) })
    await anon.close()
  })
}
