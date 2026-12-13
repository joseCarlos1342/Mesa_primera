// Graba el componente REAL rediseñado ShowdownCinematic.tsx mediante Playwright (844x390 @30fps)
// usando las cartas y puntajes reales de la partida grabada (first-game-2.mp4).
// Monta una ruta temporal únicamente durante la grabación y la elimina automáticamente al terminar.
// Uso: REC_BASE_URL=http://127.0.0.1:3042 node promo/scripts/record_showdown_redesigned.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const mediaDir = path.join(promoDir, 'media')
const tmpDir = path.join(mediaDir, '_raw_showdown')
const BASE_URL = process.env.REC_BASE_URL ?? 'http://127.0.0.1:3042'

const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(promoDir, '../../../../..', 'Mesa_primera')
const pwPath = [
  path.resolve(promoDir, '../../node_modules/@playwright/test'),
  path.join(mainRepoRoot, 'apps/web/node_modules/@playwright/test'),
].find((p) => existsSync(p))
const ffmpeg = require(
  [
    path.resolve(promoDir, '../node_modules/ffmpeg-static'),
    path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static'),
  ].find((p) => existsSync(p)),
)

const { chromium } = require(pwPath)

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
  window.__recTap = spawn
  if (document.head) install()
  else document.addEventListener('DOMContentLoaded', install)
}

rmSync(tmpDir, { recursive: true, force: true })
mkdirSync(tmpDir, { recursive: true })

const browser = await chromium.launch()
try {
  const context = await browser.newContext({
    viewport: { width: 844, height: 390 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    recordVideo: { dir: tmpDir, size: { width: 844, height: 390 } },
  })
  await context.addInitScript(tapOverlay)
  const page = await context.newPage()

  await page.goto(`${BASE_URL}/rules`, { waitUntil: 'networkidle', timeout: 45000 })
  await page.getByRole('heading', { name: 'Mostrando cartas' }).waitFor({ timeout: 20000 })

  // 4.2s estables mostrando las dos manos completas, puntajes y Bono Mano +1
  await page.waitForTimeout(4200)

  // Desplazar suavemente para mostrar el Reparto de pozos del nuevo componente
  await page.evaluate(() => {
    const scroller = document.querySelector('[aria-label="Detalle de la mano"]')
    scroller?.scrollTo({ top: 180, behavior: 'smooth' })
  })
  await page.waitForTimeout(2400)

  // Regresar arriba suavemente y mostrar toque visual sobre «Cerrar»
  await page.evaluate(() => {
    const scroller = document.querySelector('[aria-label="Detalle de la mano"]')
    scroller?.scrollTo({ top: 0, behavior: 'smooth' })
  })
  await page.waitForTimeout(1100)

  const closeBtn = page.getByRole('button', { name: 'Cerrar' })
  const box = await closeBtn.boundingBox()
  if (box) {
    await page.evaluate(([x, y]) => window.__recTap?.(x, y), [box.x + box.width / 2, box.y + box.height / 2])
  }
  await page.waitForTimeout(1100)

  const video = page.video()
  await context.close()
  const webm = video ? await video.path() : path.join(tmpDir, readdirSync(tmpDir).find((f) => f.endsWith('.webm')))
  const outMp4 = path.join(mediaDir, 'showdown-redesigned.mp4')

  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-i', webm,
    '-vf', 'fps=30,format=yuv420p',
    '-c:v', 'libx264', '-crf', '18', '-preset', 'medium',
    '-an', '-movflags', '+faststart',
    outMp4,
  ])
  console.log(`✔ ${outMp4}`)
} finally {
  await browser.close()
  rmSync(tmpDir, { recursive: true, force: true })
}
