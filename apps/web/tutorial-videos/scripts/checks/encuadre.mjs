import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ffmpeg from 'ffmpeg-static'
import ffprobe from 'ffprobe-static'

const dir = path.resolve(import.meta.dirname, '../../../public/tutorials')
const segundos = (marca) => marca.split(':').reduce((s, parte) => 60 * s + Number(parte), 0)

// La regresión dejaba gris RGB(128,128,128) en los tres cuadrantes externos.
// Muestreamos el borde derecho e inferior también en fotogramas intermedios.
function comprobarPantalla(file, indices, size) {
  const select = indices.map((n) => `eq(n\\,${n})`).join('+')
  const lado = 64
  const bytes = lado * lado * 3
  const frames = execFileSync(ffmpeg, ['-v', 'error', '-i', file,
    '-vf', `select=${select},scale=${lado}:${lado}:flags=area`, '-fps_mode', 'passthrough',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])
  assert.equal(frames.length, indices.length * bytes)
  indices.forEach((n, i) => {
    for (const borde of ['derecho', 'inferior']) {
      let gris = 0
      for (let k = 0; k < lado; k++) {
        const pixel = borde === 'derecho' ? k * lado + lado - 1 : (lado - 1) * lado + k
        const offset = i * bytes + 3 * pixel
        if (frames.subarray(offset, offset + 3).every((c) => Math.abs(c - 128) < 8)) gris++
      }
      assert.ok(gris < lado * 0.9, `fotograma ${n}: borde ${borde} gris (${gris}/${lado})`)
    }
  })
  assert.deepEqual(dimensions(file).slice(0, 2), size)
}

function dimensions(file) {
  const info = JSON.parse(execFileSync(ffprobe.path, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,nb_frames,avg_frame_rate,duration', '-of', 'json', file]))
  const { width, height, nb_frames, avg_frame_rate, duration } = info.streams[0]
  return [width, height, Number(nb_frames), avg_frame_rate, Number(duration)]
}

for (const name of readdirSync(dir).filter((n) => n.endsWith('.vtt'))) {
  const id = path.basename(name, '.vtt')
  const size = ['first-game-2', 'game-menu-1'].includes(id) ? [844, 390] : [390, 844]
  test(`${id}: pantalla completa al inicio, en cada paso y al final`, () => {
    const file = path.join(dir, `${id}.mp4`)
    const [, , count, fps, duration] = dimensions(file)
    assert.equal(fps, '30/1')
    const cues = Array.from(readFileSync(path.join(dir, name), 'utf8')
      .matchAll(/([\d:.]+) --> ([\d:.]+)/g), ([, de, a]) => [segundos(de), segundos(a)])
    assert.ok(Math.abs(duration - cues.at(-1)[1]) <= 1 / 30)
    const indices = new Set([0, ...cues.map(([a, b]) => Math.floor((a + b) / 2 * 30)), count - 1])
    comprobarPantalla(file, [...indices], size)
  })
  if (id.endsWith('-1')) {
    test(`${id}: póster con el mismo encuadre`, () => {
      comprobarPantalla(path.join(dir, `${id.slice(0, -2)}-poster.jpg`), [0], size)
    })
  }
}
