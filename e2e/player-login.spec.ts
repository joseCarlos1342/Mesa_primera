import { test, expect, type Page } from '@playwright/test'
import { requireE2EPlayerCredentials } from './credentials'
import { enterPlayerCredentials } from './helpers/player-session'

async function fillPlayerLogin(page: Page, invalid = false) {
  const { phone, pin } = requireE2EPlayerCredentials()
  await page.goto('/login/player')
  await expect(page.getByRole('heading', { name: 'Inicia sesión' })).toBeVisible()
  const wrong = String((Number(pin[0]) + 1) % 10) + pin.slice(1)
  await enterPlayerCredentials(page, phone, invalid ? wrong : pin)
}

const submit = (page: Page) => page.getByRole('button', { name: /entrar a jugar/i }).click()

test.describe('Acceso del jugador', () => {
  test('el dispositivo de confianza recibe una sesión y entra al panel', async ({ page, context, baseURL }) => {
    const { trustedDeviceId } = requireE2EPlayerCredentials()
    await context.addCookies([{
      name: 'device_trusted_id', value: trustedDeviceId, url: baseURL!, httpOnly: true, sameSite: 'Lax',
    }])
    await fillPlayerLogin(page)
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/login/player'
        && r.request().headers()['content-type']?.includes('multipart/form-data')),
      submit(page),
    ])
    await expect(page).toHaveURL(/\/dashboard$/)
    const cookies = await context.cookies()
    expect(cookies.some(c => /^sb-.+-auth-token(?:\.\d+)?$/.test(c.name) && c.value)).toBe(true)
    expect(cookies.some(c => c.name === 'session_device_id' && c.httpOnly && c.value)).toBe(true)
    // La hidratación puede haber consumido ya la cookie de desbloqueo.
    const setCookies = await response.headerValues('set-cookie')
    expect(setCookies.some(c => c.startsWith('mesa_primera_auth_bypass=1;'))).toBe(true)
  })

  test('una clave incorrecta mantiene al usuario sin sesión', async ({ page, context }) => {
    await fillPlayerLogin(page, true)
    await submit(page)
    await expect(page.getByText(/número o clave incorrectos/i)).toBeVisible()
    await expect(page).toHaveURL(/\/login\/player$/)
    expect((await context.cookies()).some(c => c.name === 'session_device_id')).toBe(false)
  })

  for (const status of [403, 404]) {
    test('HTTP ' + status + ' al enviar el formulario ofrece una salida segura', async ({ page, context }) => {
      await fillPlayerLogin(page)
      let rejected = 0
      await page.route('**/login/player', async route => {
        const request = route.request()
        if (request.method() === 'POST' && request.headers()['content-type']?.includes('multipart/form-data')) {
          rejected++
          await route.fulfill({ status, contentType: 'text/plain', body: 'dato-interno-no-publico' })
        } else {
          await route.continue()
        }
      })
      await submit(page)
      await expect(page.getByRole('heading', { name: 'Algo salió mal' })).toBeVisible()
      expect(rejected).toBe(1)
      const home = page.getByRole('link', { name: 'Volver al inicio' })
      await expect(home).toHaveAttribute('href', '/')
      await expect(page.getByRole('main')).not.toContainText('dato-interno-no-publico')
      await home.click()
      await expect(page).toHaveURL('/')
      await expect(page.getByRole('heading', { level: 1, name: /primera riverada/i })).toBeVisible()
      expect((await context.cookies()).some(c => c.name === 'session_device_id')).toBe(false)
    })
  }
})
