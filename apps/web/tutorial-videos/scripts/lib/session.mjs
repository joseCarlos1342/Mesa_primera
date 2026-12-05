// Sesión de jugador para grabar tutoriales con Playwright.
// Lee credenciales de .env.recording (ignorado por git) y reutiliza el
// storageState por cuenta para no repetir el OTP de dispositivo nuevo.
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectDir = path.resolve(here, '../..')
export const authDir = path.join(projectDir, '.auth')

const envFile = path.join(projectDir, '.env.recording')
if (existsSync(envFile)) process.loadEnvFile(envFile)

export const BASE_URL = process.env.REC_BASE_URL ?? 'http://127.0.0.1:3000'
const OTP = process.env.REC_OTP ?? ''
const PIN_FALLBACK = process.env.REC_PIN_FALLBACK ?? ''

export function accounts() {
  const raw = process.env.REC_ACCOUNTS ?? ''
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [phone, pin] = item.split(':')
      return { phone, pin }
    })
  if (list.length === 0) throw new Error('REC_ACCOUNTS vacío: revisa .env.recording')
  return list
}

export function statePath(phone) {
  mkdirSync(authDir, { recursive: true })
  return path.join(authDir, `${phone}.json`)
}

async function typeDigits(page, group, value, { delay = 0 } = {}) {
  const boxes = group.getByRole('textbox')
  await boxes.first().waitFor()
  for (let i = 0; i < value.length; i++) {
    await boxes.nth(i).fill(value[i])
    if (delay) await page.waitForTimeout(delay)
  }
}

async function fillOtp(page, otp, delay) {
  const single = page
    .locator('input[name="otp"], input[name="token"], input[name="code"], input[autocomplete="one-time-code"]')
    .first()
  if (await single.isVisible().catch(() => false)) {
    if (delay) await single.pressSequentially(otp, { delay })
    else await single.fill(otp)
  } else {
    const boxes = page.locator('input[inputmode="numeric"]')
    const count = await boxes.count()
    for (let i = 0; i < Math.min(count, otp.length); i++) {
      await boxes.nth(i).fill(otp[i])
      if (delay) await page.waitForTimeout(delay)
    }
  }
  const submit = page.getByRole('button', { name: /verificar|confirmar|continuar|entrar/i }).first()
  if (await submit.isEnabled().catch(() => false)) await submit.click().catch(() => undefined)
}

export async function injectTurnstile(page) {
  // Sin TURNSTILE_SECRET_KEY local el servidor omite la verificación; el formulario solo necesita el campo.
  await page.locator('form').first().evaluate((form) => {
    if (form.querySelector('input[name="cf-turnstile-response"]')) return
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'cf-turnstile-response'
    input.value = 'rec-turnstile-token'
    form.appendChild(input)
  })
}

/**
 * Login por celular + PIN. Con `human` escribe con pausas para que la
 * grabación se vea como una persona real.
 */
export async function loginPlayer(page, { phone, pin }, { human = false, onStep } = {}) {
  const delay = human ? 140 : 0
  const step = async (id) => onStep?.(id)
  await page.goto(`${BASE_URL}/login/player`)
  const phoneInput = page.getByPlaceholder('3001234567')
  await phoneInput.waitFor()
  await step('phone')
  if (human) await phoneInput.pressSequentially(phone, { delay: 90 })
  else await phoneInput.fill(phone)
  await phoneInput.blur()
  await step('pin')
  const group = page.getByRole('group', { name: /clave de 6 dígitos/i })
  const pins = [...new Set([pin, PIN_FALLBACK].filter(Boolean))]
  let usedPin = null
  for (const candidate of pins) {
    await typeDigits(page, group, candidate, { delay })
    await injectTurnstile(page)
    await step('submit')
    await page.getByRole('button', { name: /entrar a jugar/i }).click()
    const outcome = await Promise.race([
      page
        .waitForURL((url) => !url.pathname.startsWith('/login/player') || /verify/.test(url.pathname), { timeout: 30_000 })
        .then(() => 'moved', () => 'timeout'),
      page
        .getByText(/incorrectos/i)
        .waitFor({ timeout: 30_000 })
        .then(() => 'wrong', () => 'timeout'),
    ])
    if (outcome === 'moved') {
      usedPin = candidate
      break
    }
    if (candidate === pins.at(-1)) throw new Error(`PIN rechazado para ${phone} (${outcome})`)
    await page.reload()
    await phoneInput.fill(phone)
    await phoneInput.blur()
  }
  if (/verify/.test(new URL(page.url()).pathname)) {
    await step('otp')
    await fillOtp(page, OTP, delay)
    await page.waitForURL((url) => !/verify/.test(url.pathname), { timeout: 30_000 })
  }
  if (/\/login\//.test(new URL(page.url()).pathname)) throw new Error(`Login fallido para ${phone}`)
  return usedPin
}

/** Garantiza un storageState válido (cookie de dispositivo confiable + sesión). */
export async function ensureState(browser, account, contextOptions = {}) {
  const file = statePath(account.phone)
  if (existsSync(file)) {
    const ctx = await browser.newContext({ ...contextOptions, storageState: file })
    const page = await ctx.newPage()
    await page.goto(`${BASE_URL}/dashboard`)
    await page.waitForLoadState('networkidle').catch(() => undefined)
    const ok = !/\/login/.test(new URL(page.url()).pathname)
    await ctx.close()
    if (ok) return file
  }
  const ctx = await browser.newContext(contextOptions)
  const page = await ctx.newPage()
  // Recuerda el PIN que funcionó (algunas cuentas usan el PIN alternativo).
  account.pin = (await loginPlayer(page, account)) ?? account.pin
  await ctx.storageState({ path: file })
  await ctx.close()
  return file
}
