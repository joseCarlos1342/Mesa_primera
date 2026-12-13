// Prepara de forma determinista y sin red todos los activos locales para las composiciones
// HyperFrames de Mesa de Primera V2 (16:9, 9:16 y los 4 Shorts).
// Uso: node promo/scripts/prepare_assets.mjs
import { copyFileSync, existsSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const webDir = path.resolve(promoDir, '../..')

const mediaDir = path.join(promoDir, 'media')
const assetsDir = path.join(promoDir, 'assets')
const fontsDir = path.join(assetsDir, 'fonts')
const cardsDir = path.join(assetsDir, 'cards')
const brandDir = path.join(assetsDir, 'brand')
const vendorDir = path.join(promoDir, 'vendor')

for (const dir of [mediaDir, fontsDir, cardsDir, brandDir, vendorDir]) {
  mkdirSync(dir, { recursive: true })
}

function copyChecked(src, dest) {
  if (!existsSync(src)) throw new Error(`Activo faltante: ${src}`)
  copyFileSync(src, dest)
}

// 1. Tipografías oficiales del Design System de Jugadores (DESIGN-player.md)
const fontFiles = [
  'alegreya-normal.woff2',
  'alegreya-italic.woff2',
  'source-sans-3-normal.woff2',
  'source-sans-3-italic.woff2',
  'geist-mono-normal.woff2',
]
for (const f of fontFiles) {
  copyChecked(path.join(webDir, 'src/app/fonts', f), path.join(fontsDir, f))
}

// 2. Identidad oficial del club y cartas reales de Primera Riverada (baraja española)
copyChecked(path.join(webDir, 'public/brand/logo-transparent.svg'), path.join(brandDir, 'logo-transparent.svg'))
const cardFiles = [
  '01-oros.webp', '05-oros.webp', '06-oros.webp', '07-oros.webp',
  '01-copas.webp', '04-copas.webp', '06-copas.webp', '07-copas.webp',
  '01-espadas.webp', '05-espadas.webp', '06-espadas.webp', '07-espadas.webp',
  '01-bastos.webp', '05-bastos.webp', '06-bastos.webp', '07-bastos.webp',
  'dorso.svg',
]
for (const c of cardFiles) {
  copyChecked(path.join(webDir, 'public/cards', c), path.join(cardsDir, c))
}

// 3. Grabaciones reales verificadas de la aplicación (apps/web/public/tutorials/)
const tutorialClips = [
  ['login-1.mp4', 'login-1.mp4'],
  ['wallet-1.mp4', 'wallet-1.mp4'],
  ['withdraw-1.mp4', 'withdraw-1.mp4'],
  ['first-game-1.mp4', 'first-game-1.mp4'],
  ['first-game-2.mp4', 'first-game-2.mp4'],
  ['game-menu-1.mp4', 'game-menu-1.mp4'],
]
for (const [srcName, dstName] of tutorialClips) {
  copyChecked(path.join(webDir, 'public/tutorials', srcName), path.join(mediaDir, dstName))
}

// 4. GSAP local (sin red en tiempo de render)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(webDir, '../../..', 'Mesa_primera')
const gsapCandidates = [
  path.join(webDir, 'node_modules/gsap/dist/gsap.min.js'),
  path.join(webDir, 'tutorial-videos/vendor/gsap.min.js'),
  path.join(mainRepoRoot, 'apps/web/tutorial-videos/vendor/gsap.min.js'),
  path.join(mainRepoRoot, 'apps/web/node_modules/gsap/dist/gsap.min.js'),
]
const gsapSrc = gsapCandidates.find((p) => existsSync(p))
if (!gsapSrc) throw new Error('No se encontró gsap.min.js en el entorno local')
copyChecked(gsapSrc, path.join(vendorDir, 'gsap.min.js'))

// 5. Enlazar directorios compartidos en subproyectos (vertical y shorts) para que cada proyecto
// HyperFrames sirva sus activos desde su propia raíz local sin duplicar gigabytes.
const subprojects = [
  path.join(promoDir, 'vertical'),
  path.join(promoDir, 'shorts/presentacion'),
  path.join(promoDir, 'shorts/saldo'),
  path.join(promoDir, 'shorts/como-se-juega'),
  path.join(promoDir, 'shorts/manos'),
]

for (const sub of subprojects) {
  mkdirSync(sub, { recursive: true })
  const relBack = path.relative(sub, promoDir)
  for (const folder of ['media', 'music', 'assets', 'vendor']) {
    const linkPath = path.join(sub, folder)
    if (existsSync(linkPath)) {
      try { unlinkSync(linkPath) } catch { /* directorio real: mantener */ }
    }
    if (!existsSync(linkPath)) {
      symlinkSync(path.join(relBack, folder), linkPath)
    }
  }
}

console.log('✔ Activos preparados para master 16:9, vertical 9:16 y 4 Shorts')
