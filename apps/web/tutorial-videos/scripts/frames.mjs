// Extrae fotogramas de una grabación en cada marca y arma una hoja de contacto.
// Uso: node scripts/frames.mjs <key> [offset_s]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { projectDir } from './lib/session.mjs'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const key = process.argv[2]
const offset = Number(process.argv[3] ?? 0.4)
const dir = path.join(projectDir, 'recordings', key)
const { marks } = JSON.parse(readFileSync(path.join(dir, 'marks.json'), 'utf8'))
const out = path.join(dir, 'frames')
mkdirSync(out, { recursive: true })
const files = []
marks.forEach((m, i) => {
  const file = path.join(out, `${String(i).padStart(2, '0')}-${m.id}.png`)
  const at = Math.max(0, m.id === 'end' ? m.t - 0.6 : m.t + offset)
  try {
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(at), '-i', path.join(dir, 'raw.webm'), '-frames:v', '1', file])
  } catch {
    return
  }
  if (!existsSync(file)) return
  files.push(file)
  console.log(`${m.t.toFixed(2)}s ${m.id}${m.text ? ` (${m.text})` : ''}${m.label ? ` [${m.label}]` : ''}`)
})
execFileSync('montage', [...files, '-tile', '6x', '-geometry', '+4+4', '-resize', '260x', '-background', '#222', path.join(dir, 'sheet.jpg')])
console.log(path.join(dir, 'sheet.jpg'))
