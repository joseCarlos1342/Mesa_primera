// Genera, a partir de las grabaciones reales, los clips MP4 de trabajo (media/),
// una composición HyperFrames por tutorial (<key>.html) y sus subtítulos (captions/<key>.vtt).
// Uso: node scripts/build.mjs [key,...]
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { projectDir } from './lib/session.mjs'
import { TUTORIALS } from './lib/storyboard.mjs'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
const W = 1920
const H = 1080
const keys = process.argv[2] ? process.argv[2].split(',') : Object.keys(TUTORIALS)

const rel = (...p) => path.join(projectDir, ...p)
for (const dir of ['media', 'captions', 'vendor', 'assets/fonts']) mkdirSync(rel(dir), { recursive: true })

// Dependencias locales: GSAP y las fuentes de la app (OFL), sin red durante el render.
copyFileSync(rel('../node_modules/gsap/dist/gsap.min.js'), rel('vendor/gsap.min.js'))
for (const font of ['alegreya-normal.woff2', 'alegreya-italic.woff2', 'source-sans-3-normal.woff2', 'OFL.txt']) {
  copyFileSync(rel('../src/app/fonts', font), rel('assets/fonts', font))
}

function orientationOf(rec) {
  return JSON.parse(readFileSync(rel('recordings', rec, 'marks.json'), 'utf8')).orientation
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
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const vtt = (t) => {
  const ms = Math.round(t * 1000)
  const h = String(Math.floor(ms / 3_600_000)).padStart(2, '0')
  const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')
  const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')
  return `${h}:${m}:${s}.${String(ms % 1000).padStart(3, '0')}`
}

// Geometría del teléfono en el lienzo 1920×1080.
const FRAME = {
  portrait: { video: { left: 1166, top: 68, width: 436, height: 944 }, pad: 12, radius: 46 },
  landscape: { video: { left: 190, top: 50, width: 1540, height: 712 }, pad: 12, radius: 40 },
}

function build(key) {
  const tut = TUTORIALS[key]
  let t = 0
  const shots = tut.shots.map((shot, index) => {
    const rate = shot.rate ?? 1
    const duration = fmt((shot.to - shot.from) / rate)
    const item = { ...shot, index, rate, start: fmt(t), duration, orientation: orientationOf(shot.rec), src: media(shot.rec) }
    t += duration
    return item
  })
  const total = fmt(t)

  // Pasos = tomas con subtítulo; se extienden por las tomas sin subtítulo que siguen.
  const steps = []
  let device = null
  for (const shot of shots) {
    if (shot.device) device = shot.device
    if (shot.cap) steps.push({ cap: shot.cap, start: shot.start, end: fmt(shot.start + shot.duration), orientation: shot.orientation, device })
    else steps.at(-1).end = fmt(shot.start + shot.duration)
  }

  // Tramos continuos por orientación (marco del teléfono y título lateral).
  const spans = []
  for (const shot of shots) {
    const last = spans.at(-1)
    if (last && last.orientation === shot.orientation) last.end = fmt(shot.start + shot.duration)
    else spans.push({ orientation: shot.orientation, start: shot.start, end: fmt(shot.start + shot.duration) })
  }

  const parts = []
  spans.forEach((span, i) => {
    const g = FRAME[span.orientation]
    const box = {
      left: g.video.left - g.pad,
      top: g.video.top - g.pad,
      width: g.video.width + g.pad * 2,
      height: g.video.height + g.pad * 2,
    }
    const dur = fmt(span.end - span.start)
    parts.push(
      `<div id="${key}-frame-${i}" class="clip phone" data-start="${span.start}" data-duration="${dur}" data-track-index="1" data-layout-allow-overlap="" style="left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;border-radius:${g.radius + g.pad}px"></div>`,
    )
    if (span.orientation === 'portrait') {
      parts.push(
        `<div id="${key}-title-${i}" class="clip side-title" data-start="${span.start}" data-duration="${dur}" data-track-index="3"><p class="brand">Primera Riverada los 4 Ases · Tutorial</p><h1>${esc(tut.title)}</h1></div>`,
      )
    }
  })

  for (const shot of shots) {
    const g = FRAME[shot.orientation].video
    parts.push(
      `<video id="${key}-shot-${shot.index}" class="clip screen" src="${shot.src}" data-start="${shot.start}" data-duration="${shot.duration}" data-media-start="${fmt(shot.from)}"${shot.rate !== 1 ? ` data-playback-rate="${shot.rate}"` : ''} data-track-index="2" muted playsinline data-layout-allow-overlap="" style="left:${g.left}px;top:${g.top}px;width:${g.width}px;height:${g.height}px;border-radius:${FRAME[shot.orientation].radius}px"></video>`,
    )
    if (shot.rate !== 1) {
      parts.push(
        `<div id="${key}-speed-${shot.index}" class="clip speed" data-start="${shot.start}" data-duration="${shot.duration}" data-track-index="4" data-layout-allow-overlap="" style="left:${g.left + g.width - 236}px;top:${g.top + 18}px">Acelerado ×${shot.rate}</div>`,
      )
    }
  }

  steps.forEach((step, i) => {
    const label = `Paso ${i + 1} de ${steps.length}${step.device ? ` · ${step.device}` : ''}`
    const cls = step.orientation === 'portrait' ? 'cap cap-portrait' : 'cap cap-landscape'
    const eyebrow = step.orientation === 'portrait' ? label : `${esc(tut.title)} · ${label}`
    parts.push(
      `<div id="${key}-step-${i}" class="clip ${cls}" data-start="${step.start}" data-duration="${fmt(step.end - step.start)}" data-track-index="5"><div class="cap-inner"><p class="eyebrow">${eyebrow}</p><h2>${esc(step.cap)}</h2></div></div>`,
    )
  })

  const segs = steps.map((step, i) => `<span class="seg"><span id="${key}-fill-${i}" class="seg-fill"></span></span>`).join('')
  const progress = spans
    .map((span, i) => {
      const style = span.orientation === 'portrait' ? 'left:140px;top:930px;width:820px' : 'left:178px;top:1036px;width:1564px'
      return `<div id="${key}-progress-${i}" class="clip progress" data-start="${span.start}" data-duration="${fmt(span.end - span.start)}" data-track-index="6" data-layout-ignore="" style="${style}">${segs}</div>`
    })
    .join('\n      ')

  const tweens = steps
    .map(
      (step, i) => `      tl.fromTo('#${key}-step-${i} .cap-inner', { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.45, ease: 'power3.out' }, ${step.start});
      tl.fromTo('.progress #${key}-fill-${i}', { scaleX: 0 }, { scaleX: 1, duration: ${fmt(step.end - step.start)}, ease: 'none' }, ${step.start});`,
    )
    .join('\n')

  // El relleno de progreso se repite por tramo; se anima por clase para que todos los tramos coincidan.
  const fillTweens = tweens.replace(/'\.progress #([\w-]+)-fill-(\d+)'/g, "'.fill-$2'")
  const progressHtml = progress.replace(/id="[\w-]+-fill-(\d+)" class="seg-fill"/g, 'class="seg-fill fill-$1"')

  const html = `<!DOCTYPE html>
<html lang="es" data-resolution="landscape">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=${W}, height=${H}">
    <title>${esc(tut.title)} · Mesa Primera</title>
    <script src="vendor/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Alegreya"; src: url("assets/fonts/alegreya-normal.woff2") format("woff2"); font-weight: 400 900; font-style: normal; }
      @font-face { font-family: "Alegreya"; src: url("assets/fonts/alegreya-italic.woff2") format("woff2"); font-weight: 400 900; font-style: italic; }
      @font-face { font-family: "Source Sans 3"; src: url("assets/fonts/source-sans-3-normal.woff2") format("woff2"); font-weight: 200 900; font-style: normal; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #0a0a0a; }
      #root {
        position: relative; width: 100%; height: 100%; overflow: hidden; color: #f3edd7;
        font-family: "Source Sans 3", sans-serif;
        background:
          radial-gradient(ellipse at 72% 50%, rgba(10, 44, 32, 0.95), transparent 62%),
          radial-gradient(ellipse at 10% 100%, rgba(139, 107, 46, 0.16), transparent 45%),
          #0a0a0a;
      }
      .clip { position: absolute; }
      .phone {
        background: #120806;
        border: 2px solid #8b6b2e;
        box-shadow: 0 34px 90px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(240, 170, 105, 0.28);
      }
      .screen { object-fit: cover; background: #0a0a0a; }
      .side-title { left: 140px; top: 110px; width: 820px; }
      .brand { color: #e2b044; font-size: 26px; font-weight: 700; letter-spacing: 0.04em; }
      .side-title h1 { margin-top: 14px; font-family: "Alegreya", serif; font-weight: 800; font-size: 76px; line-height: 1.02; color: #f3edd7; }
      .cap-portrait { left: 140px; top: 430px; width: 820px; }
      .cap-landscape { left: 178px; top: 800px; width: 1564px; text-align: center; }
      .eyebrow { color: #e2b044; font-size: 28px; font-weight: 700; }
      .cap h2 { margin-top: 18px; font-family: "Alegreya", serif; font-weight: 700; color: #f3edd7; }
      .cap-portrait h2 { font-size: 64px; line-height: 1.1; }
      .cap-landscape .eyebrow { font-size: 26px; }
      .cap-landscape h2 { margin-top: 10px; font-size: 54px; line-height: 1.12; }
      .speed {
        width: 220px; padding: 8px 0; text-align: center; border-radius: 999px;
        background: rgba(18, 8, 6, 0.88); border: 1px solid #8b6b2e; color: #f0d78c; font-size: 24px; font-weight: 700;
      }
      .progress { display: flex; gap: 10px; height: 8px; }
      .seg { position: relative; flex: 1; height: 100%; overflow: hidden; border-radius: 999px; background: rgba(243, 237, 215, 0.16); }
      .seg-fill { position: absolute; inset: 0; border-radius: inherit; background: #e2b044; transform-origin: left center; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${key}-tutorial" data-start="0" data-duration="${total}" data-width="${W}" data-height="${H}">
      ${parts.join('\n      ')}
      ${progressHtml}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.set('.seg-fill', { scaleX: 0 }, 0);
${fillTweens}
      window.__timelines["${key}-tutorial"] = tl;
    </script>
  </body>
</html>
`
  // Proyecto HyperFrames independiente por tutorial (check/render trabajan sobre index.html).
  const proj = rel('projects', key)
  rmSync(proj, { recursive: true, force: true })
  for (const dir of ['media', 'vendor', 'assets/fonts']) mkdirSync(path.join(proj, dir), { recursive: true })
  const link = (from, to) => linkSync(rel(from), path.join(proj, to ?? from))
  for (const src of new Set(shots.map((s) => s.src))) link(src)
  link('vendor/gsap.min.js')
  for (const font of ['alegreya-normal.woff2', 'alegreya-italic.woff2', 'source-sans-3-normal.woff2', 'OFL.txt']) link(`assets/fonts/${font}`)
  writeFileSync(path.join(proj, 'index.html'), html)
  writeFileSync(path.join(proj, 'meta.json'), JSON.stringify({ id: `${key}-tutorial`, name: tut.title }, null, 2))
  copyFileSync(rel('hyperframes.json'), path.join(proj, 'hyperframes.json'))

  const cues = steps.map((step, i) => `${i + 1}\n${vtt(step.start)} --> ${vtt(step.end)}\n${step.cap}`).join('\n\n')
  writeFileSync(rel('captions', `${key}.vtt`), `WEBVTT\n\n${cues}\n`)
  writeFileSync(
    rel('captions', `${key}.json`),
    JSON.stringify({ key, title: tut.title, duration: total, steps: steps.map((s) => ({ start: s.start, end: s.end, text: s.cap })) }, null, 2),
  )
  console.log(`${key}: ${total}s, ${steps.length} pasos, ${shots.length} tomas`)
}

for (const key of keys) build(key)
