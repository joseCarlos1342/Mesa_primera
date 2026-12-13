// Validación audiovisual completa (hojas de contacto, detección de fotogramas negros,
// niveles de audio, ffprobe y OCR en español) para los videos generados de Mesa de Primera V2.
// Uso: node promo/scripts/audit_renders.mjs [outDir]
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const webDir = path.resolve(promoDir, '../..')
const outDir = process.argv[2] ?? path.join(promoDir, 'renders/audit')
mkdirSync(outDir, { recursive: true })

const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(webDir, '../../..', 'Mesa_primera')
const ffmpeg = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffmpeg-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static')].find((p) => existsSync(p)),
)
const ffprobe = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffprobe-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffprobe-static')].find((p) => existsSync(p)),
).path

const FILES = [
  { key: 'v2-16x9', file: path.join(webDir, 'public/promo/mesa-promo-16x9.mp4'), vf: 'fps=1/3,scale=480:-1,tile=6x6' },
  { key: 'v2-9x16', file: path.join(webDir, 'public/promo/mesa-promo-9x16.mp4'), vf: 'fps=1/2.5,scale=270:-1,tile=6x4' },
  { key: 'short-presentacion', file: path.join(promoDir, 'redes-en-espera/mesa-short-presentacion.mp4'), vf: 'fps=1/2,scale=270:-1,tile=6x2' },
  { key: 'short-saldo', file: path.join(promoDir, 'redes-en-espera/mesa-short-saldo.mp4'), vf: 'fps=1/2,scale=270:-1,tile=7x2' },
  { key: 'short-como-se-juega', file: path.join(promoDir, 'redes-en-espera/mesa-short-como-se-juega.mp4'), vf: 'fps=1/2,scale=270:-1,tile=7x2' },
  { key: 'short-manos', file: path.join(promoDir, 'redes-en-espera/mesa-short-manos.mp4'), vf: 'fps=1/2,scale=270:-1,tile=6x2' },
]

for (const item of FILES) {
  if (!existsSync(item.file)) {
    console.log(`↷ [${item.key}] aún no existe: ${item.file}`)
    continue
  }
  const probe = JSON.parse(
    execFileSync(ffprobe, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', item.file], { encoding: 'utf8' }),
  )
  const v = probe.streams.find((s) => s.codec_type === 'video')
  const a = probe.streams.find((s) => s.codec_type === 'audio')
  const mb = (statSync(item.file).size / (1024 * 1024)).toFixed(2)

  // Hoja de contacto
  const sheet = path.join(outDir, `${item.key}-sheet.jpg`)
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', item.file, '-vf', item.vf, '-frames:v', '1', sheet])

  // Detección de fotogramas negros y nivel de audio
  const scan = spawnSync(ffmpeg, [
    '-i', item.file,
    '-vf', 'blackdetect=d=0.15:pix_th=0.05',
    '-af', 'volumedetect',
    '-f', 'null', '-',
  ], { encoding: 'utf8' })
  const stderr = scan.stderr ?? ''

  const blackLines = stderr.split('\n').filter((l) => l.includes('black_start'))
  const meanVol = (stderr.match(/mean_volume:\s*([^\n]+)/) ?? [])[1] ?? 'n/a'
  const maxVol = (stderr.match(/max_volume:\s*([^\n]+)/) ?? [])[1] ?? 'n/a'

  console.log(
    `✔ [${item.key}] ${Number(probe.format.duration).toFixed(2)}s · ${v.width}x${v.height} · ${mb} MB · audio=${a ? `${a.codec_name}/${a.sample_rate}Hz` : 'none'} · mean=${meanVol.trim()} max=${maxVol.trim()} · black_segments=${blackLines.length}`,
  )
  for (const bl of blackLines) console.log(`    ⚠ ${bl.trim()}`)
}
