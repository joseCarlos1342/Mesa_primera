// Descarga y masteriza pistas instrumentales acústicas latinas/colombianas del catálogo
// gratuito de HeyGen CLI (requiere `heygen auth login --oauth`). Si no hay sesión, usar
// `python3 promo/scripts/make_music_v2.py` como alternativa local sin red.
// Uso: node promo/scripts/fetch_heygen_music.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const webDir = path.resolve(promoDir, '../..')
const musicDir = path.join(promoDir, 'music')
mkdirSync(musicDir, { recursive: true })

const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(webDir, '../../..', 'Mesa_primera')
const ffmpeg = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffmpeg-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static')].find((p) => existsSync(p)),
)

const raw = execFileSync(
  'heygen',
  ['audio', 'sounds', 'list', '--query', 'warm acoustic latin guitar soft percussion background', '--type', 'music', '--limit', '25'],
  { encoding: 'utf8' },
)
const data = JSON.parse(raw).data ?? []

const picks = [
  { id: '684d8732cfec4b728616fdd633ff7473', out: 'mesa-promo-16x9.wav', dur: 92 },
  { id: 'ac57c9c788f647df876fff752e3b6035', out: 'mesa-promo-9x16.wav', dur: 56 },
  { id: '113fc37f94e24cf6970d0460d54f450d', out: 'short-24.wav', dur: 24 },
  { id: '113fc37f94e24cf6970d0460d54f450d', out: 'short-26.wav', dur: 26 },
  { id: 'b9f9a5362cf54e99854bf28ec0c3142b', out: 'short-28.wav', dur: 28 },
]

for (const p of picks) {
  const item = data.find((x) => x.id === p.id)
  if (!item?.audio_url) throw new Error(`No se encontró la pista ${p.id} en HeyGen`)
  const rawFile = path.join(musicDir, `heygen-${p.id}.raw.wav`)
  if (!existsSync(rawFile)) execFileSync('curl', ['-sfL', item.audio_url, '-o', rawFile])
  const out = path.join(musicDir, p.out)
  const fadeOutStart = (p.dur - 1.8).toFixed(2)
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-i', rawFile,
    '-t', String(p.dur),
    '-af', `afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeOutStart}:d=1.8,loudnorm=I=-18:TP=-1.5:LRA=11`,
    '-ar', '48000', '-ac', '2',
    out,
  ])
  console.log(`✔ ${p.out} (${p.dur}s) <- ${item.description}`)
}
