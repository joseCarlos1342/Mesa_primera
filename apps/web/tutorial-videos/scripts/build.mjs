// Genera, a partir de las grabaciones reales, los clips MP4 de trabajo (media/),
// una composición HyperFrames por segmento y sus subtítulos (captions/).
// Cada segmento es solo la pantalla grabada, en su proporción real (vertical 390×844
// u horizontal 844×390, a 2x). Sin teléfono dibujado ni subtítulos incrustados: el marco
// y los subtítulos los pone la landing (TutorialVideoPlayer).
// Un tutorial que cambia de orientación (primera partida) produce un segmento por tramo.
// Uso: node scripts/build.mjs [key,...]
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { projectDir } from './lib/session.mjs'
import { TUTORIALS } from './lib/storyboard.mjs'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const keys = process.argv[2] ? process.argv[2].split(',') : Object.keys(TUTORIALS)

const rel = (...p) => path.join(projectDir, ...p)
for (const dir of ['media', 'captions', 'projects']) mkdirSync(rel(dir), { recursive: true })

function recordingInfo(rec) {
  const meta = JSON.parse(readFileSync(rel('recordings', rec, 'marks.json'), 'utf8'))
  // Las grabaciones salen en píxeles CSS (390×844 o 844×390), sin relleno.
  return { orientation: meta.orientation, width: meta.viewport.width, height: meta.viewport.height }
}

/** Transcodifica la grabación a H.264 con un fotograma clave cada 0,5 s para búsquedas exactas. */
function media(rec) {
  const src = rel('recordings', rec, 'raw.webm')
  const out = rel('media', `${rec}.mp4`)
  if (existsSync(out) && statSync(out).mtimeMs > statSync(src).mtimeMs) return `media/${rec}.mp4`
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error', '-i', src, '-an', '-r', '30',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-g', '15', '-movflags', '+faststart', out,
  ])
  return `media/${rec}.mp4`
}

const fmt = (n) => Number(n.toFixed(3))
const vtt = (t) => {
  const ms = Math.round(t * 1000)
  const h = String(Math.floor(ms / 3_600_000)).padStart(2, '0')
  const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')
  const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')
  return `${h}:${m}:${s}.${String(ms % 1000).padStart(3, '0')}`
}

function composition(id, size, shots, duration) {
  const clips = shots.map((shot) => `<video id="${id}-shot-${shot.index}" class="clip screen" src="${shot.src}" data-start="${shot.start}" data-duration="${shot.duration}" data-media-start="${fmt(shot.from)}"${shot.rate !== 1 ? ` data-playback-rate="${shot.rate}"` : ''} data-track-index="0" muted playsinline></video>`)
  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=${size.width}, height=${size.height}">
    <title>${id}</title>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${size.width}px; height: ${size.height}px; overflow: hidden; background: #0a0a0a; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #0a0a0a; }
      .clip { position: absolute; }
      .screen { inset: 0; width: 100%; height: 100%; object-fit: cover; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${id}" data-no-timeline="" data-start="0" data-duration="${duration}" data-width="${size.width}" data-height="${size.height}">
      ${clips.join('\n      ')}
    </div>
  </body>
</html>
`
}

function build(key) {
  const tut = TUTORIALS[key]
  // Tramos continuos con la misma orientación → un segmento (video) cada uno.
  const segments = []
  for (const [index, shot] of tut.shots.entries()) {
    const info = recordingInfo(shot.rec)
    let seg = segments.at(-1)
    if (!seg || seg.orientation !== info.orientation) {
      seg = { orientation: info.orientation, size: { width: info.width, height: info.height }, shots: [], t: 0 }
      segments.push(seg)
    }
    const rate = shot.rate ?? 1
    const duration = fmt((shot.to - shot.from) / rate)
    seg.shots.push({ ...shot, index, rate, duration, start: fmt(seg.t), src: media(shot.rec) })
    seg.t += duration
  }

  const manifest = { key, title: tut.title, segments: [] }
  let stepNo = 0
  segments.forEach((seg, i) => {
    const id = `${key}-${i + 1}`
    const duration = fmt(seg.t)
    // Pasos = tomas con subtítulo; se extienden por las tomas sin subtítulo que siguen.
    const steps = []
    for (const shot of seg.shots) {
      const end = fmt(shot.start + shot.duration)
      if (shot.cap) steps.push({ start: shot.start, end, text: shot.cap })
      else if (steps.length) steps.at(-1).end = end
    }
    stepNo += steps.length

    const proj = rel('projects', id)
    rmSync(proj, { recursive: true, force: true })
    mkdirSync(path.join(proj, 'media'), { recursive: true })
    for (const src of new Set(seg.shots.map((s) => s.src))) linkSync(rel(src), path.join(proj, src))
    writeFileSync(path.join(proj, 'index.html'), composition(id, seg.size, seg.shots, duration))
    writeFileSync(path.join(proj, 'meta.json'), JSON.stringify({ id, name: `${tut.title} (${i + 1})` }, null, 2))
    copyFileSync(rel('hyperframes.json'), path.join(proj, 'hyperframes.json'))

    const cues = steps.map((s, n) => `${n + 1}\n${vtt(s.start)} --> ${vtt(s.end)}\n${s.text}`).join('\n\n')
    writeFileSync(rel('captions', `${id}.vtt`), `WEBVTT\n\n${cues}\n`)
    manifest.segments.push({ id, orientation: seg.orientation, width: seg.size.width, height: seg.size.height, duration, steps })
  })
  manifest.stepCount = stepNo
  manifest.duration = fmt(manifest.segments.reduce((sum, s) => sum + s.duration, 0))
  writeFileSync(rel('captions', `${key}.json`), JSON.stringify(manifest, null, 2))
  console.log(`${key}: ${manifest.duration}s, ${stepNo} pasos, ${segments.map((s) => `${s.orientation} ${fmt(s.t)}s`).join(' + ')}`)
}

for (const key of keys) build(key)
