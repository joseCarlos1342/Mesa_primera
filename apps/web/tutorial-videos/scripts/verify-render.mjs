// Verifica un render: duración y OCR del subtítulo y de la pantalla grabada a mitad de cada paso.
// Uso: node scripts/verify-render.mjs <key> <mp4>
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { projectDir } from './lib/session.mjs'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const ffprobe = require('ffprobe-static').path
const [key, file] = process.argv.slice(2)
const spec = JSON.parse(readFileSync(path.join(projectDir, 'captions', `${key}.json`), 'utf8'))
const probe = JSON.parse(
  execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,r_frame_rate,codec_name', '-of', 'json', file]).toString(),
)
const s = probe.streams[0]
console.log(`${key}: ${Number(probe.format.duration).toFixed(2)}s (esperado ${spec.duration}s) ${s.codec_name} ${s.width}x${s.height} ${s.r_frame_rate}`)
const out = path.join(projectDir, 'renders', 'verify', key)
mkdirSync(out, { recursive: true })
const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w ]/g, ' ').replace(/\s+/g, ' ').toLowerCase().trim()
let ok = 0
spec.steps.forEach((step, i) => {
  const at = Math.min(step.end - 0.15, step.start + Math.max(0.7, (step.end - step.start) * 0.6))
  const png = path.join(out, `${String(i).padStart(2, '0')}.png`)
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', png])
  const text = execFileSync('tesseract', [png, '-', '-l', 'spa', '--psm', '11'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  const words = norm(step.text).split(' ').filter((w) => w.length > 3)
  const found = words.filter((w) => norm(text).includes(w)).length
  const pass = found >= Math.ceil(words.length * 0.6)
  if (pass) ok++
  console.log(`  ${pass ? 'OK ' : 'NO '} ${at.toFixed(1)}s «${step.text}» (${found}/${words.length}) :: ${norm(text).slice(0, 150)}`)
})
console.log(`  subtítulos legibles: ${ok}/${spec.steps.length}`)
