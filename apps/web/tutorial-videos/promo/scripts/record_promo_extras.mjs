// Graba recorridos reales de las páginas públicas actuales (Tutoriales y Reglamento /rules)
// mediante Playwright sobre un servidor Next.js aislado en el worktree.
// Uso: REC_BASE_URL=http://127.0.0.1:3042 node promo/scripts/record_promo_extras.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const mediaDir = path.join(promoDir, 'media')
const tmpDir = path.join(promoDir, 'media', '_raw_extras')
const BASE_URL = process.env.REC_BASE_URL ?? 'http://127.0.0.1:3042'

// Resolver Playwright y ffmpeg-static desde node_modules del repositorio (sin instalar nada).
const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(promoDir, '../../../../..', 'Mesa_primera')
const pwPath = [
  path.resolve(promoDir, '../../node_modules/@playwright/test'),
  path.resolve(promoDir, '../../../../node_modules/@playwright/test'),
  path.join(mainRepoRoot, 'apps/web/node_modules/@playwright/test'),
  path.join(mainRepoRoot, 'node_modules/@playwright/test'),
].find((p) => existsSync(p))
const ffmpegPath = [
  path.resolve(promoDir, '../node_modules/ffmpeg-static'),
  path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static'),
].find((p) => existsSync(p))

if (!pwPath || !ffmpegPath) {
  throw new Error(`No se encontró @playwright/test (${pwPath}) o ffmpeg-static (${ffmpegPath})`)
}

const { chromium } = require(pwPath)
const ffmpeg = require(ffmpegPath)

const tapOverlay = () => {
  const css = `
    nextjs-portal, [data-nextjs-toast], [data-next-badge-root] { display: none !important; }
    ::-webkit-scrollbar { display: none; }
    .rec-tap { position: fixed; z-index: 2147483647; width: 44px; height: 44px; margin: -22px 0 0 -22px;
      border-radius: 50%; pointer-events: none; border: 3px solid rgba(240,215,140,.95);
      background: rgba(226,176,68,.28); box-shadow: 0 0 18px rgba(226,176,68,.55);
      animation: rec-tap 620ms cubic-bezier(.2,.8,.2,1) forwards; }
    @keyframes rec-tap { 0% { transform: scale(.55); opacity: 1 } 70% { opacity: .9 } 100% { transform: scale(1.5); opacity: 0 } }`
  const install = () => {
    if (document.getElementById('rec-style')) return
    const s = document.createElement('style')
    s.id = 'rec-style'
    s.textContent = css
    document.head.appendChild(s)
  }
  const spawn = (x, y) => {
    const d = document.createElement('div')
    d.className = 'rec-tap'
    d.style.left = `${x}px`
    d.style.top = `${y}px`
    document.documentElement.appendChild(d)
    setTimeout(() => d.remove(), 700)
  }
  document.addEventListener('pointerdown', (e) => spawn(e.clientX, e.clientY), true)
  if (document.head) install()
  else document.addEventListener('DOMContentLoaded', install)
}

async function transcodeToMp4(webmPath, mp4Path, fps = 30) {
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-i', webmPath,
    '-vf', `fps=${fps},format=yuv420p`,
    '-c:v', 'libx264', '-crf', '18', '-preset', 'medium',
    '-an', '-movflags', '+faststart',
    mp4Path,
  ])
}

async function recordScenario(browser, name, { viewport, isMobile }) {
  const dir = path.join(tmpDir, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: isMobile ? 2 : 1,
    isMobile,
    hasTouch: isMobile,
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    recordVideo: { dir, size: viewport },
  })
  await context.addInitScript(tapOverlay)
  const page = await context.newPage()

  // 1. Abrir landing y desplazarse directamente a Tutoriales paso a paso
  await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.waitForSelector('#tutoriales', { state: 'attached', timeout: 25000 })
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    document.getElementById('tutoriales')?.scrollIntoView({ behavior: 'instant', block: 'start' })
  })
  await page.waitForTimeout(1800)

  // Desplazar suavemente el carril de tutoriales si existe el botón siguiente
  const nextBtn = page.getByRole('button', { name: /tutoriales siguientes/i }).first()
  if (await nextBtn.isVisible().catch(() => false)) {
    await nextBtn.click()
    await page.waitForTimeout(1400)
  }

  // 2. Abrir el Reglamento Oficial (/rules)
  await page.goto(`${BASE_URL}/rules`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.waitForTimeout(1400)

  // Desplazar suavemente hacia baraja y jerarquía oficial
  await page.evaluate(() => window.scrollBy({ top: 460, behavior: 'smooth' }))
  await page.waitForTimeout(1500)
  await page.evaluate(() => window.scrollBy({ top: 520, behavior: 'smooth' }))
  await page.waitForTimeout(1500)

  const video = page.video()
  await context.close()
  const webm = video ? await video.path() : path.join(dir, readdirSync(dir).find((f) => f.endsWith('.webm')))
  const outMp4 = path.join(mediaDir, `${name}.mp4`)
  await transcodeToMp4(webm, outMp4)
  console.log(`✔ ${outMp4}`)
}

mkdirSync(mediaDir, { recursive: true })
const browser = await chromium.launch()
try {
  await recordScenario(browser, 'tutorials-rules-desktop', { viewport: { width: 1280, height: 720 }, isMobile: false })
  await recordScenario(browser, 'tutorials-rules-mobile', { viewport: { width: 390, height: 844 }, isMobile: true })
} finally {
  await browser.close()
  rmSync(tmpDir, { recursive: true, force: true })
}
