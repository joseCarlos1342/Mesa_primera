// Grabación real con Playwright: contexto móvil, toques visibles y marcas de tiempo
// que luego alimentan la composición HyperFrames y los subtítulos.
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projectDir } from './session.mjs'

export const PORTRAIT = { width: 390, height: 844 }
export const activePages = new Set()

/** Captura de diagnóstico de las páginas abiertas cuando un guion falla. */
export async function captureFailure(key) {
  let i = 0
  for (const page of activePages) {
    const file = path.join(projectDir, 'recordings', `${key}-fallo-${i++}.png`)
    await page.screenshot({ path: file }).catch(() => undefined)
    console.log(`  captura: ${file} (${page.url()})`)
  }
}
export const LANDSCAPE = { width: 844, height: 390 }
const SCALE = 2
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

// Clave pública de prueba de Cloudflare (invisible, siempre aprueba): evita
// el aviso de "sin clave" del entorno local sin mostrar el banner de pruebas.
const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000BB'

function overlayScript({ turnstileKey }) {
  // El layout reemplaza el objeto completo; se intercepta para conservar la clave de prueba.
  let runtimeEnv = { NEXT_PUBLIC_TURNSTILE_SITE_KEY: turnstileKey }
  Object.defineProperty(window, '__MESA_PRIMERA_RUNTIME_ENV__', {
    configurable: true,
    get: () => runtimeEnv,
    set: (value) => {
      runtimeEnv = { ...value, NEXT_PUBLIC_TURNSTILE_SITE_KEY: turnstileKey }
    },
  })
  const css = `
    nextjs-portal, [data-nextjs-toast], [data-next-badge-root] { display: none !important; }
    ::-webkit-scrollbar { display: none; }
    .rec-tap { position: fixed; z-index: 2147483647; width: 46px; height: 46px; margin: -23px 0 0 -23px;
      border-radius: 50%; pointer-events: none; border: 3px solid rgba(240,215,140,.95);
      background: rgba(226,176,68,.28); box-shadow: 0 0 18px rgba(226,176,68,.55);
      animation: rec-tap 620ms cubic-bezier(.2,.8,.2,1) forwards; }
    @keyframes rec-tap { 0% { transform: scale(.55); opacity: 1 } 70% { opacity: .9 } 100% { transform: scale(1.5); opacity: 0 } }`
  const install = () => {
    if (document.getElementById('rec-style')) return
    const style = document.createElement('style')
    style.id = 'rec-style'
    style.textContent = css
    document.head.appendChild(style)
  }
  const spawn = (x, y) => {
    const dot = document.createElement('div')
    dot.className = 'rec-tap'
    dot.style.left = `${x}px`
    dot.style.top = `${y}px`
    document.documentElement.appendChild(dot)
    setTimeout(() => dot.remove(), 700)
  }
  window.__recTap = spawn
  document.addEventListener('pointerdown', (event) => spawn(event.clientX, event.clientY), true)
  if (document.head) install()
  else document.addEventListener('DOMContentLoaded', install)
}

export async function startRecording(browser, key, { orientation = 'portrait', storageState, ios = false, permissions = true } = {}) {
  const viewport = orientation === 'landscape' ? LANDSCAPE : PORTRAIT
  const dir = path.join(projectDir, 'recordings', key)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: SCALE,
    isMobile: true,
    hasTouch: true,
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    userAgent: ios ? IPHONE_UA : ANDROID_UA,
    storageState,
    // El video de Chromium se dibuja a tamaño CSS aunque el contexto use DPR 2:
    // pedir viewport × SCALE dejaba la app en la esquina y rellenaba el resto de gris.
    recordVideo: { dir, size: viewport },
  })
  if (permissions) {
    const origin = new URL(process.env.REC_BASE_URL ?? 'http://127.0.0.1:3000').origin
    await context.grantPermissions(['microphone', 'notifications'], { origin })
  }
  await context.addInitScript(overlayScript, { turnstileKey: TURNSTILE_TEST_SITE_KEY })
  const page = await context.newPage()
  activePages.add(page)
  page.on('close', () => activePages.delete(page))
  const t0 = Date.now()
  const marks = []
  const mark = (id, extra = {}) => {
    marks.push({ id, t: (Date.now() - t0) / 1000, ...extra })
  }

  const human = {
    async tap(locator, { hold = 450, before = 350 } = {}) {
      await locator.scrollIntoViewIfNeeded().catch(() => undefined)
      await page.waitForTimeout(before)
      await locator.click()
      await page.waitForTimeout(hold)
    },
    /** Muestra el toque sobre el botón sin pulsarlo (pasos que no deben enviarse). */
    async ghostTap(locator, { hold = 900 } = {}) {
      await locator.scrollIntoViewIfNeeded()
      await page.waitForTimeout(350)
      const box = await locator.boundingBox()
      if (box) await page.evaluate(([x, y]) => window.__recTap?.(x, y), [box.x + box.width / 2, box.y + box.height / 2])
      await page.waitForTimeout(hold)
    },
    async type(locator, text, { delay = 110 } = {}) {
      await locator.scrollIntoViewIfNeeded().catch(() => undefined)
      await locator.click()
      await page.waitForTimeout(250)
      await locator.pressSequentially(text, { delay })
      await page.waitForTimeout(300)
    },
    async digits(group, value, { delay = 170 } = {}) {
      const boxes = group.getByRole('textbox')
      await boxes.first().click()
      for (let i = 0; i < value.length; i++) {
        await boxes.nth(i).fill(value[i])
        await page.waitForTimeout(delay)
      }
    },
    async scrollTo(locator, { settle = 600 } = {}) {
      await locator.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      await page.waitForTimeout(settle)
    },
    async settle(ms = 1200) {
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined)
      await page.waitForTimeout(ms)
    },
  }

  async function stop() {
    mark('end')
    const video = page.video()
    await context.close()
    const source = video ? await video.path() : readdirSync(dir).find((f) => f.endsWith('.webm'))
    const raw = path.join(dir, 'raw.webm')
    if (source && source !== raw) renameSync(path.isAbsolute(source) ? source : path.join(dir, source), raw)
    writeFileSync(path.join(dir, 'marks.json'), JSON.stringify({ key, orientation, viewport, scale: SCALE, marks }, null, 2))
    return { raw, marks }
  }

  return { context, page, mark, human, stop }
}
