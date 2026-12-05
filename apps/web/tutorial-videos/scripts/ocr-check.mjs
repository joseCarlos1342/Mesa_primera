// Verificación textual: OCR (tesseract, español) del fotograma de cada marca.
// Uso: node scripts/ocr-check.mjs <key> [offset_s]
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { projectDir } from './lib/session.mjs'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const key = process.argv[2]
const offset = Number(process.argv[3] ?? 0.9)
const dir = path.join(projectDir, 'recordings', key)
const { marks } = JSON.parse(readFileSync(path.join(dir, 'marks.json'), 'utf8'))
const out = path.join(dir, 'ocr')
mkdirSync(out, { recursive: true })
const seen = new Set()
for (const m of marks) {
  const at = Math.max(0, m.id === 'end' ? m.t - 0.5 : m.t + offset)
  const slot = at.toFixed(1)
  if (seen.has(slot) || m.id === 'action') continue
  seen.add(slot)
  const file = path.join(out, `${slot}.png`)
  try {
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(at), '-i', path.join(dir, 'raw.webm'), '-frames:v', '1', file])
    const text = execFileSync('tesseract', [file, '-', '-l', 'spa+eng', '--psm', '11'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .replace(/\s+/g, ' ')
      .trim()
    console.log(`${slot}s ${m.id}${m.text ? ` «${m.text}»` : ''}: ${text.slice(0, 230)}`)
  } catch (error) {
    console.log(`${slot}s ${m.id}: (sin fotograma) ${error.message.split('\n')[0]}`)
  }
}
