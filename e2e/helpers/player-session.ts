import { expect, type Page } from '@playwright/test'

type PlayerLogin = { phone: string; pin: string; otp: string }

export function requirePlayerQaCredentials(): PlayerLogin {
  const phone = process.env.E2E_PLAYER_PHONE?.trim()
  const pin = process.env.E2E_PLAYER_PIN?.trim()
  const otp = process.env.E2E_PLAYER_OTP?.trim() ?? ''
  if (!phone || !pin || (!otp && !process.env.E2E_TRUSTED_DEVICE_ID?.trim())) {
    throw new Error('Faltan teléfono, PIN o dispositivo de confianza / OTP para el jugador de prueba.')
  }
  return { phone, pin, otp }
}

async function fillOtp(page: Page, otp: string) {
  if (!/^\d{6}$/.test(otp)) throw new Error('Se necesitan seis cifras para verificar el dispositivo')
  const digits = page.getByLabel(/^Dígito [1-6] de 6$/)
  await expect(digits).toHaveCount(6)
  for (let i = 0; i < otp.length; i++) await digits.nth(i).fill(otp[i])
  await page.getByRole('button', { name: /^Confirmar (dispositivo|código)$/ }).click()
}

export async function enterPlayerCredentials(page: Page, phone: string, pin: string) {
  await page.getByPlaceholder('3001234567').fill(phone)
  await page.getByPlaceholder('3001234567').blur()
  const digits = page.getByRole('group', { name: /clave de 6 dígitos/i }).getByLabel(/^Dígito [1-6] de 6$/)
  await expect(digits.first()).toBeVisible()
  for (let i = 0; i < pin.length; i++) await digits.nth(i).fill(pin[i])
  // Únicamente el clon de desarrollo permite enviar el formulario sin el proveedor externo.
  if (!['localhost', '127.0.0.1'].includes(new URL(page.url()).hostname)) return
  await page.locator('form').first().evaluate((form) => {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'cf-turnstile-response'
    input.value = 'e2e-turnstile-token'
    form.appendChild(input)
  })
}

/** Login de jugador por celular + PIN y verificación del dispositivo si se solicita. */
export async function loginPlayer(page: Page, account?: PlayerLogin & { device: string }) {
  const { phone, pin, otp } = account ?? requirePlayerQaCredentials()
  await page.goto('/login/player')
  const device = account?.device ?? process.env.E2E_TRUSTED_DEVICE_ID?.trim()
  if (device) {
    await page.context().addCookies([{
      name: 'device_trusted_id', value: device, url: new URL(page.url()).origin, httpOnly: true, sameSite: 'Lax',
    }])
  }
  await enterPlayerCredentials(page, phone, pin)
  await page.getByRole('button', { name: /entrar a jugar/i }).click()

  await page.waitForURL((url) => !url.pathname.startsWith('/login/player') || /verify/.test(url.pathname), { timeout: 30_000 })
  if (/verify/.test(new URL(page.url()).pathname)) {
    if (!otp) throw new Error('El dispositivo de prueba no fue reconocido y falta E2E_PLAYER_OTP')
    await fillOtp(page, otp)
    await page.waitForURL((url) => !/verify/.test(url.pathname), { timeout: 30_000 })
  }
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/)
}
