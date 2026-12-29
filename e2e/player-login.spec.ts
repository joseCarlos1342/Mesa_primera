import { test, expect, type Page } from '@playwright/test'
import { requireE2EPlayerCredentials } from './credentials'
import { enterPlayerCredentials } from './helpers/player-session'

test.describe('Clave del jugador en móvil', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true })

  test('al cambiar el celular descarta la clave visible y puede escribir otra si falla la consulta', async ({ page }) => {
    await page.route('**/login/player*', route =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue())
    await page.goto('/login/player')
    const phone = page.getByLabel('Tu número de celular')
    const pin = page.locator('input[name="pin"]')
    const first = pin
    await phone.fill('3001234567')
    await first.tap()
    await page.keyboard.type('012345')
    await page.getByRole('button', { name: 'Mostrar clave' }).tap()
    await expect(first).toHaveAttribute('type', 'text')
    await expect(pin).toHaveValue('012345')
    await phone.fill('3012345678')
    await expect(first).toHaveAttribute('type', 'password')
    await expect(pin).toHaveValue('')
    await expect(page.getByRole('button', { name: 'Mostrar clave' })).toBeEnabled()
    await first.tap()
    await page.keyboard.type('0')
    await expect(page.getByRole('button', { name: /entrar a jugar/i })).toBeEnabled()
    await expect(page.getByText(/exactamente 6 dígitos numéricos/i)).toHaveCount(0)
  })

  test('corrige una cifra del SMS y conserva el código si el reenvío falla al volver', async ({ page }) => {
    await page.clock.install()
    let requests = 0
    let release!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    await page.route('**/register/player/verify*', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      requests++
      await waiting
      await route.abort('failed')
    })

    await page.goto('/register/player/verify')
    const digits = page.getByLabel(/^Dígito \d de 6$/)
    const confirm = page.getByRole('button', { name: /confirmar código/i })
    const retry = page.getByRole('button', { name: /reintentar envío/i })
    const error = page.locator('form').getByRole('alert')
    const code = page.locator('input[name="token"]')
    await digits.first().tap()
    await page.keyboard.type('039')
    await page.keyboard.press('Tab')
    await expect(confirm).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(digits.nth(3)).toBeFocused()
    await confirm.tap()
    await expect(error).toContainText(/6 dígitos/i)
    await expect(digits.nth(3)).toBeFocused()
    await page.keyboard.type('518')
    await expect(error).toHaveCount(0)
    await expect(code).toHaveValue('039518')
    await expect(retry).toBeDisabled()
    await page.clock.fastForward(61_000)
    await expect(retry).toBeEnabled()
    expect(requests).toBe(0)
    try {
      await retry.tap()
      await expect(confirm).toBeDisabled()
      await expect(digits.last()).toBeDisabled()
      await expect.poll(() => requests).toBe(1)
    } finally {
      release()
    }
    await expect(page.getByText(/no pudimos reenviar/i)).toBeVisible()
    await expect(confirm).toBeEnabled()
    await expect(digits.last()).toBeEnabled()
    await expect(code).toHaveValue('039518')
    expect(requests).toBe(1)
  })

  for (const path of ['/register/player/pin', '/recovery/pin']) {
    test(`corrige una cifra sin desplazar las demás en ${path}`, async ({ page }) => {
      await page.goto(path)
      const form = page.locator('form').filter({ has: page.getByRole('button', { name: /guardar.*clave/i }) })
      const digits = form.getByLabel(/^Dígito \d de 6$/)
      const mismatch = form.getByText('Las claves no coinciden', { exact: true })
      const matches = form.getByText('Las claves coinciden', { exact: true })
      const save = form.getByRole('button', { name: /guardar.*clave/i })
      const savePosition = () => save.evaluate(button => Math.round(button.getBoundingClientRect().top + scrollY))
      await expect(form.locator('input[type=password]')).toHaveCount(12)
      await digits.first().tap()
      await page.keyboard.press('Tab')
      await expect(form.getByRole('button', { name: 'Mostrar confirmación' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(digits.nth(6)).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(save).toBeFocused()
      await expect(form.getByRole('alert')).toHaveCount(0)
      await digits.first().tap()
      await page.keyboard.type('012345')
      await expect(digits.nth(6)).toBeFocused()
      await page.evaluate(async () => { await document.fonts.ready })
      const initialPosition = await savePosition()
      await page.keyboard.type('019345')
      await expect(mismatch).toBeVisible()
      expect(Math.abs(await savePosition() - initialPosition)).toBeLessThanOrEqual(1)
      await save.tap()
      await expect(digits.nth(8)).toBeFocused()
      await expect(mismatch).toBeVisible()
      await form.getByRole('button', { name: 'Mostrar clave' }).tap()
      await expect(digits.first()).toHaveAttribute('type', 'text')
      await expect(digits.nth(8)).toHaveAttribute('type', 'password')
      await form.getByRole('button', { name: 'Ocultar clave' }).tap()
      await form.getByRole('button', { name: 'Mostrar confirmación' }).tap()
      await expect(digits.first()).toHaveAttribute('type', 'password')
      await expect(digits.nth(8)).toHaveAttribute('type', 'text')
      await digits.nth(8).tap()
      await page.keyboard.press('Home')
      await page.keyboard.type('2')
      await expect(digits.nth(9)).toHaveValue('3')
      await expect(mismatch).toHaveCount(0)
      await expect(form.locator('[aria-invalid=true]')).toHaveCount(0)
      await expect(matches).toBeVisible()
      expect(Math.abs(await savePosition() - initialPosition)).toBeLessThanOrEqual(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await form.getByRole('button', { name: 'Ocultar confirmación' }).tap()
      await expect(form.locator('input[type=password]')).toHaveCount(12)

      // También debe actualizarse al corregir la primera fila, sin enviar el formulario.
      await digits.nth(2).fill('8')
      await expect(mismatch).toBeVisible()
      await expect(matches).toHaveCount(0)
      await digits.nth(2).fill('2')
      await expect(mismatch).toHaveCount(0)
      await expect(matches).toBeVisible()
      await expect(page).toHaveURL(new RegExp(path + '$'))
    })
  }
})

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
      await expect(page.getByRole('link', { name: 'Volver al inicio' })).toHaveAttribute('href', '/?portada=1')
      await expect(page.getByRole('main')).not.toContainText('dato-interno-no-publico')
      expect((await context.cookies()).some(c => c.name === 'session_device_id')).toBe(false)
    })
  }
})
