// Valida (hyperframes check), renderiza, optimiza (H.264 +faststart) y genera pósteres
// para todos los formatos de Mesa de Primera V2: 16:9, 9:16 y 4 Shorts.
// Uso: node promo/scripts/build_all.mjs [--check-only] [targets...]
// Targets disponibles: 16x9, 9x16, presentacion, saldo, como-se-juega, manos
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const webDir = path.resolve(promoDir, '../..')
const publicPromoDir = path.join(webDir, 'public/promo')
const exportsShortsDir = path.join(promoDir, 'redes-en-espera')

const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(webDir, '../../..', 'Mesa_primera')
const ffmpeg = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffmpeg-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static')].find((p) => existsSync(p)),
)
const ffprobe = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffprobe-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffprobe-static')].find((p) => existsSync(p)),
).path

const binPath = `${path.dirname(ffmpeg)}${path.delimiter}${path.dirname(ffprobe)}${path.delimiter}${process.env.PATH ?? ''}`
const hfEnv = { ...process.env, PATH: binPath }

const TARGETS = [
  {
    key: '16x9',
    dir: promoDir,
    rawOut: path.join(promoDir, 'renders/mesa-promo-16x9-raw.mp4'),
    finalOut: path.join(publicPromoDir, 'mesa-promo-16x9.mp4'),
    posterOut: path.join(publicPromoDir, 'mesa-promo-16x9-poster.jpg'),
    posterAt: '2.5',
    captionSrc: path.join(promoDir, 'captions/mesa-promo.es.vtt'),
    captionOut: path.join(publicPromoDir, 'mesa-promo.es.vtt'),
    crf: '23',
    duration: 92,
  },
  {
    key: '9x16',
    dir: path.join(promoDir, 'vertical'),
    rawOut: path.join(promoDir, 'vertical/renders/mesa-promo-9x16-raw.mp4'),
    finalOut: path.join(publicPromoDir, 'mesa-promo-9x16.mp4'),
    posterOut: path.join(publicPromoDir, 'mesa-promo-9x16-poster.jpg'),
    posterAt: '2.5',
    captionSrc: path.join(promoDir, 'captions/mesa-promo-9x16.es.vtt'),
    captionOut: path.join(publicPromoDir, 'mesa-promo-9x16.es.vtt'),
    crf: '23',
    duration: 56,
  },
  {
    key: 'presentacion',
    dir: path.join(promoDir, 'shorts/presentacion'),
    rawOut: path.join(promoDir, 'shorts/presentacion/renders/raw.mp4'),
    finalOut: path.join(exportsShortsDir, 'mesa-short-presentacion.mp4'),
    posterOut: path.join(exportsShortsDir, 'mesa-short-presentacion-poster.jpg'),
    posterAt: '2.2',
    captionSrc: path.join(promoDir, 'captions/mesa-short-presentacion.es.vtt'),
    captionOut: path.join(exportsShortsDir, 'mesa-short-presentacion.es.vtt'),
    crf: '22',
    duration: 24,
  },
  {
    key: 'saldo',
    dir: path.join(promoDir, 'shorts/saldo'),
    rawOut: path.join(promoDir, 'shorts/saldo/renders/raw.mp4'),
    finalOut: path.join(exportsShortsDir, 'mesa-short-saldo.mp4'),
    posterOut: path.join(exportsShortsDir, 'mesa-short-saldo-poster.jpg'),
    posterAt: '2.0',
    captionSrc: path.join(promoDir, 'captions/mesa-short-saldo.es.vtt'),
    captionOut: path.join(exportsShortsDir, 'mesa-short-saldo.es.vtt'),
    crf: '22',
    duration: 26,
  },
  {
    key: 'como-se-juega',
    dir: path.join(promoDir, 'shorts/como-se-juega'),
    rawOut: path.join(promoDir, 'shorts/como-se-juega/renders/raw.mp4'),
    finalOut: path.join(exportsShortsDir, 'mesa-short-como-se-juega.mp4'),
    posterOut: path.join(exportsShortsDir, 'mesa-short-como-se-juega-poster.jpg'),
    posterAt: '2.0',
    captionSrc: path.join(promoDir, 'captions/mesa-short-como-se-juega.es.vtt'),
    captionOut: path.join(exportsShortsDir, 'mesa-short-como-se-juega.es.vtt'),
    crf: '22',
    duration: 28,
  },
  {
    key: 'manos',
    dir: path.join(promoDir, 'shorts/manos'),
    rawOut: path.join(promoDir, 'shorts/manos/renders/raw.mp4'),
    finalOut: path.join(exportsShortsDir, 'mesa-short-manos.mp4'),
    posterOut: path.join(exportsShortsDir, 'mesa-short-manos-poster.jpg'),
    posterAt: '5.5',
    captionSrc: path.join(promoDir, 'captions/mesa-short-manos.es.vtt'),
    captionOut: path.join(exportsShortsDir, 'mesa-short-manos.es.vtt'),
    crf: '22',
    duration: 24,
  },
]

const args = process.argv.slice(2)
const checkOnly = args.includes('--check-only')
const requested = args.filter((a) => !a.startsWith('--'))
const selected = requested.length > 0 ? TARGETS.filter((t) => requested.includes(t.key)) : TARGETS

if (selected.length === 0) {
  throw new Error(`Targets desconocidos: ${requested.join(', ')}`)
}

mkdirSync(publicPromoDir, { recursive: true })
mkdirSync(exportsShortsDir, { recursive: true })

function resolveHyperframesBin() {
  if (process.env.HYPERFRAMES_BIN && existsSync(process.env.HYPERFRAMES_BIN)) return process.env.HYPERFRAMES_BIN
  const dlxRoot = path.join(os.homedir(), '.cache/pnpm/dlx')
  if (existsSync(dlxRoot)) {
    for (const hash of readdirSync(dlxRoot)) {
      const hashDir = path.join(dlxRoot, hash)
      try {
        for (const sub of readdirSync(hashDir)) {
          const bin = path.join(hashDir, sub, 'node_modules/.bin/hyperframes')
          if (existsSync(bin)) return bin
        }
      } catch { /* ignore */ }
    }
  }
  return null
}

const cachedHfBin = resolveHyperframesBin()

function runHf(cwd, hfArgs) {
  const cmd = cachedHfBin ?? 'pnpm'
  const fullArgs = cachedHfBin ? hfArgs : ['dlx', 'hyperframes@0.8.41', ...hfArgs]
  const res = spawnSync(cmd, fullArgs, {
    cwd,
    env: hfEnv,
    stdio: 'inherit',
  })
  if (res.status !== 0) {
    throw new Error(`hyperframes ${hfArgs.join(' ')} falló en ${cwd} (exit ${res.status})`)
  }
}

for (const t of selected) {
  console.log(`\n══════════════════════════════════════════════`)
  console.log(`▶ [${t.key}] Validando composición HyperFrames...`)
  runHf(t.dir, ['check'])

  if (checkOnly) continue

  mkdirSync(path.dirname(t.rawOut), { recursive: true })
  console.log(`▶ [${t.key}] Renderizando video...`)
  runHf(t.dir, ['render', '--quality', 'looks', '--output', t.rawOut])

  console.log(`▶ [${t.key}] Optimizando H.264 +faststart (CRF ${t.crf})...`)
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-i', t.rawOut,
    '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
    '-crf', t.crf, '-preset', 'medium',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    t.finalOut,
  ])

  console.log(`▶ [${t.key}] Extrayendo póster representativo (t=${t.posterAt}s)...`)
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-ss', t.posterAt,
    '-i', t.finalOut,
    '-frames:v', '1',
    '-q:v', '2',
    t.posterOut,
  ])

  copyFileSync(t.captionSrc, t.captionOut)

  const probe = JSON.parse(
    execFileSync(ffprobe, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', t.finalOut], { encoding: 'utf8' }),
  )
  const v = probe.streams.find((s) => s.codec_type === 'video')
  const a = probe.streams.find((s) => s.codec_type === 'audio')
  const mb = (statSync(t.finalOut).size / (1024 * 1024)).toFixed(2)
  console.log(
    `✔ [${t.key}] ${path.relative(webDir, t.finalOut)} · ${Number(probe.format.duration).toFixed(2)}s · ${v.width}x${v.height} · ${mb} MB · audio=${a ? `${a.codec_name} ${a.sample_rate}Hz` : 'none'}`,
  )
}
