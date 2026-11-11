import { expect, type Page } from '@playwright/test'

type PlayerLogin = { phone: string; pin: string; otp: string }

export function requirePlayerQaCredentials(): PlayerLogin {
  const phone = process.env.E2E_PLAYER_PHONE?.trim()
  const pin = process.env.E2E_PLAYER_PIN?.trim()
  const otp = process.env.E2E_PLAYER_OTP?.trim()
  if (!phone || !pin || !otp) {
    throw new Error('E2E_PLAYER_PHONE, E2E_PLAYER_PIN y E2E_PLAYER_OTP son obligatorios para el QA del jugador.')
  }
  return { phone, pin, otp }
}

async function fillOtp(page: Page, otp: string) {
  const single = page.locator('input[name="otp"], input[name="token"], input[name="code"], input[autocomplete="one-time-code"]').first()
  if (await single.isVisible().catch(() => false)) {
    await single.fill(otp)
  } else {
    const boxes = page.locator('input[inputmode="numeric"]')
    const count = await boxes.count()
    for (let i = 0; i < Math.min(count, otp.length); i++) await boxes.nth(i).fill(otp[i])
  }
  const submit = page.getByRole('button', { name: /verificar|confirmar|continuar|entrar/i }).first()
  if (await submit.isEnabled().catch(() => false)) await submit.click().catch(() => undefined)
}

/** Login de jugador por celular + PIN; resuelve el OTP de dispositivo nuevo si aparece. */
export async function loginPlayer(page: Page) {
  const { phone, pin, otp } = requirePlayerQaCredentials()
  await page.goto('/login/player')
  await page.getByPlaceholder('3001234567').fill(phone)
  await page.getByPlaceholder('3001234567').blur()
  const digits = page.getByRole('group', { name: /clave de 6 dígitos/i }).getByRole('textbox')
  await expect(digits.first()).toBeVisible()
  for (let i = 0; i < pin.length; i++) await digits.nth(i).fill(pin[i])
  // Sin TURNSTILE_SECRET_KEY local el servidor omite la verificación; el formulario solo necesita el campo.
  await page.locator('form').first().evaluate((form) => {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'cf-turnstile-response'
    input.value = 'e2e-turnstile-token'
    form.appendChild(input)
  })
  await page.getByRole('button', { name: /entrar a jugar/i }).click()

  await page.waitForURL((url) => !url.pathname.startsWith('/login/player') || /verify/.test(url.pathname), { timeout: 30_000 })
  if (/verify/.test(new URL(page.url()).pathname)) {
    await fillOtp(page, otp)
    await page.waitForURL((url) => !/verify/.test(url.pathname), { timeout: 30_000 })
  }
  await expect(page).not.toHaveURL(/\/login\//)
}
