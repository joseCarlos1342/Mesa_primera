// Genera locución profesional en español colombiano (voz Hernando es-CO vía HeyGen CLI)
// alineada escena por escena para los masters 16:9, 9:16 y los 4 Shorts, y crea pistas
// musicales con atenuación dinámica (ducking + recorte en 1–3 kHz) para máxima claridad.
// Uso: node promo/scripts/generate_voiceover.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const promoDir = path.resolve(here, '..')
const webDir = path.resolve(promoDir, '../..')
const musicDir = path.join(promoDir, 'music')
const voCacheDir = path.join(musicDir, 'vo_segments')
mkdirSync(voCacheDir, { recursive: true })

const require = createRequire(import.meta.url)
const mainRepoRoot = process.env.MAIN_REPO_ROOT ?? path.resolve(webDir, '../../..', 'Mesa_primera')
const ffmpeg = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffmpeg-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffmpeg-static')].find((p) => existsSync(p)),
)
const ffprobe = require(
  [path.join(webDir, 'tutorial-videos/node_modules/ffprobe-static'), path.join(mainRepoRoot, 'apps/web/tutorial-videos/node_modules/ffprobe-static')].find((p) => existsSync(p)),
).path

const VOICE_ID = '808183ead2aa4d57a4b5f432808bc73e' // Hernando - Clear & Measured (es-CO)
const MODEL = 'heygen-voice-1-turbo-free'

const TRACKS = {
  '16x9': {
    duration: 92,
    bgmIn: 'mesa-promo-16x9.wav',
    voOut: 'vo-16x9.wav',
    bgmDuckedOut: 'mesa-promo-16x9-ducked.wav',
    segments: [
      { id: '16x9-01', start: 0.35, maxDur: 5.3, text: 'La Primera Riverada de siempre, ahora desde tu celular. Club Los Cuatro Ases de Neiva.' },
      { id: '16x9-02', start: 6.3, maxDur: 9.2, text: 'Ingresa con tu número de celular y tu clave de seis dígitos. En Inicio ves de inmediato tu saldo, las mesas y tus movimientos.' },
      { id: '16x9-03', start: 16.3, maxDur: 11.2, text: 'Para recargar, toca Cargar saldo, envía por Nequi, escribe el monto y sube la captura del comprobante. El saldo se acredita cuando el equipo revisa tu pago.' },
      { id: '16x9-04', start: 28.3, maxDur: 9.2, text: 'En Mesas revisas la entrada mínima, el pique y los lugares libres. Toca Entrar y gira el celular en horizontal para ver toda la mesa.' },
      { id: '16x9-05', start: 38.3, maxDur: 7.3, text: 'En la sala de espera todos confirman Estoy listo. El primer Oro define quién es La Mano y arranca el reparto oficial.' },
      { id: '16x9-06', start: 46.3, maxDur: 10.2, text: 'Primero recibes dos cartas para el pique: elige tus fichas y decide ir o pasar. Luego completas cuatro cartas para igualar, subir o pasar.' },
      { id: '16x9-07', start: 57.3, maxDur: 9.2, text: 'En La Bajada cambias las cartas que no te sirven. Sale la carta del fondo, informativa, y llega Guerra, la ronda final de apuestas.' },
      { id: '16x9-08', start: 67.3, maxDur: 7.3, text: 'Al final todos muestran sus cuatro cartas. Gana Segunda, Chivo, Primera o el mayor puntaje, y el pozo pasa al ganador.' },
      { id: '16x9-09', start: 75.3, maxDur: 8.3, text: 'Desde Billetera revisas tus movimientos y solicitas retiros desde diez mil pesos a tu cuenta propia, en una a doce horas hábiles.' },
      { id: '16x9-10', start: 84.2, maxDur: 7.5, text: 'Consulta los tutoriales y el reglamento en primerariveradalos4ases punto com. Exclusivo para mayores de dieciocho años. Juega responsablemente.' },
    ],
  },
  '9x16': {
    duration: 56,
    bgmIn: 'mesa-promo-9x16.wav',
    voOut: 'vo-9x16.wav',
    bgmDuckedOut: 'mesa-promo-9x16-ducked.wav',
    segments: [
      { id: '9x16-01', start: 0.3, maxDur: 4.4, text: 'La Primera Riverada de siempre, ahora desde tu celular.' },
      { id: '9x16-02', start: 5.25, maxDur: 5.4, text: 'Ingresa con tu celular y tu clave. En Inicio ves tu saldo y tus movimientos.' },
      { id: '9x16-03', start: 11.25, maxDur: 6.4, text: 'Carga saldo por Nequi subiendo el comprobante. Se acredita cuando el equipo revisa tu pago.' },
      { id: '9x16-04', start: 18.25, maxDur: 5.4, text: 'En Mesas ves la entrada mínima, el pique y los lugares disponibles antes de entrar.' },
      { id: '9x16-05', start: 24.25, maxDur: 9.6, text: 'Juega con reglas tradicionales: primero el pique con dos cartas, luego cuatro cartas y La Bajada para cambiar las que quieras.' },
      { id: '9x16-06', start: 34.4, maxDur: 6.2, text: 'Al final todos muestran sus cuatro cartas y gana Segunda, Chivo, Primera o el mayor puntaje.' },
      { id: '9x16-07', start: 41.25, maxDur: 6.4, text: 'Solicita retiros desde diez mil pesos a tu cuenta propia, en una a doce horas hábiles.' },
      { id: '9x16-08', start: 48.2, maxDur: 7.4, text: 'Mira los tutoriales y el reglamento en primerariveradalos4ases punto com. Mayores de dieciocho años. Juega responsablemente.' },
    ],
  },
  presentacion: {
    duration: 24,
    bgmIn: 'short-24.wav',
    voOut: 'vo-short-presentacion.wav',
    bgmDuckedOut: 'short-24-presentacion-ducked.wav',
    segments: [
      { id: 'sp-01', start: 0.25, maxDur: 4.0, text: 'La Primera Riverada de siempre, ahora desde tu celular.' },
      { id: 'sp-02', start: 4.6, maxDur: 4.7, text: 'Consulta tu saldo y elige una mesa con condiciones claras desde el inicio.' },
      { id: 'sp-03', start: 9.65, maxDur: 7.5, text: 'Juega cada fase como en el club: pique, cuatro cartas, La Bajada y cartas sobre la mesa.' },
      { id: 'sp-04', start: 17.6, maxDur: 6.1, text: 'Tutoriales y reglamento en primerariveradalos4ases punto com. Mayores de dieciocho años. Juega responsablemente.' },
    ],
  },
  saldo: {
    duration: 26,
    bgmIn: 'short-26.wav',
    voOut: 'vo-short-saldo.wav',
    bgmDuckedOut: 'short-26-saldo-ducked.wav',
    segments: [
      { id: 'ss-01', start: 0.25, maxDur: 3.1, text: 'Así manejas tu saldo en Mesa de Primera, sin enredos.' },
      { id: 'ss-02', start: 3.65, maxDur: 8.5, text: 'Para recargar, toca Cargar saldo, envía por Nequi, escribe el monto y sube la captura. Se acredita al revisar tu pago.' },
      { id: 'ss-03', start: 12.65, maxDur: 8.0, text: 'Para retirar, indica un monto desde diez mil pesos y una cuenta a tu nombre. Se procesa en una a doce horas hábiles.' },
      { id: 'ss-04', start: 21.1, maxDur: 4.6, text: 'Guías completas en primerariveradalos4ases punto com. Mayores de dieciocho años.' },
    ],
  },
  'como-se-juega': {
    duration: 28,
    bgmIn: 'short-28.wav',
    voOut: 'vo-short-como-se-juega.wav',
    bgmDuckedOut: 'short-28-juega-ducked.wav',
    segments: [
      { id: 'sj-01', start: 0.25, maxDur: 3.1, text: 'Así se juega una mano real en Mesa de Primera.' },
      { id: 'sj-02', start: 3.65, maxDur: 5.1, text: 'Primero el pique con dos cartas: elige tus fichas y toca ir o paso.' },
      { id: 'sj-03', start: 9.15, maxDur: 5.1, text: 'Luego recibes dos cartas más para igualar, subir o pasar con cuatro cartas.' },
      { id: 'sj-04', start: 14.65, maxDur: 4.1, text: 'En La Bajada cambias las cartas que quieras y sigue Guerra.' },
      { id: 'sj-05', start: 19.15, maxDur: 4.6, text: 'Al final todos muestran sus cartas y gana la mejor combinación o puntaje.' },
      { id: 'sj-06', start: 24.1, maxDur: 3.7, text: 'Reglamento en primerariveradalos4ases punto com. Mayores de dieciocho años.' },
    ],
  },
  manos: {
    duration: 24,
    bgmIn: 'short-24.wav',
    voOut: 'vo-short-manos.wav',
    bgmDuckedOut: 'short-24-manos-ducked.wav',
    segments: [
      { id: 'sm-01', start: 0.25, maxDur: 3.1, text: 'Las cuatro jugadas oficiales de Primera Riverada.' },
      { id: 'sm-02', start: 3.6, maxDur: 3.7, text: 'Primera en jerarquía: Segunda, cuatro cartas del mismo palo.' },
      { id: 'sm-03', start: 7.6, maxDur: 3.7, text: 'Sigue el Chivo: As, seis y siete del mismo palo, más otra carta.' },
      { id: 'sm-04', start: 11.6, maxDur: 3.7, text: 'Después va Primera: una carta de cada palo.' },
      { id: 'sm-05', start: 15.6, maxDur: 3.7, text: 'Si nadie forma jugada, ganan los puntos del mismo palo: el As vale dieciséis.' },
      { id: 'sm-06', start: 19.65, maxDur: 4.1, text: 'Reglamento en primerariveradalos4ases punto com. Mayores de dieciocho años.' },
    ],
  },
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function synthesizeSegment(seg) {
  const outWav = path.join(voCacheDir, `${seg.id}.wav`)
  if (existsSync(outWav)) return outWav

  let resJson = null
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const raw = execFileSync(
        'heygen',
        ['model', 'audio', 'tts', 'create', '--voice-id', VOICE_ID, '--model', MODEL, '--language', 'es', '--text', seg.text],
        { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      )
      resJson = JSON.parse(raw)
      break
    } catch (err) {
      const msg = String(err.stderr || err.message || '')
      if (attempt === 4) throw new Error(`TTS falló para ${seg.id}: ${msg.slice(0, 300)}`)
      console.log(`  reintento ${attempt}/4 para ${seg.id}...`)
      await sleep(2500 * attempt)
    }
  }

  const audioUrl = resJson?.data?.audio_url
  if (!audioUrl) throw new Error(`Sin audio_url para ${seg.id}: ${JSON.stringify(resJson).slice(0, 200)}`)

  const rawFile = path.join(voCacheDir, `${seg.id}.raw.wav`)
  execFileSync('curl', ['-sfL', audioUrl, '-o', rawFile])

  // Normalizar a 48 kHz mono y recortar silencios de borde; si excede ligeramente maxDur, acelerar suavemente (máx 1.18x)
  const trimmed = path.join(voCacheDir, `${seg.id}.trim.wav`)
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-i', rawFile,
    '-af', 'silenceremove=start_periods=1:start_silence=0.04:start_threshold=-42dB,areverse,silenceremove=start_periods=1:start_silence=0.06:start_threshold=-42dB,areverse,highpass=f=85,acompressor=threshold=-18dB:ratio=2.5:attack=10:release=120',
    '-ar', '48000', '-ac', '1',
    trimmed,
  ])

  // Medir duración real con ffprobe
  const probe = JSON.parse(execFileSync(ffprobe, ['-v', 'quiet', '-print_format', 'json', '-show_format', trimmed], { encoding: 'utf8' }))
  const dur = Number(probe?.format?.duration ?? seg.maxDur)

  let atempo = 1.0
  if (dur > seg.maxDur) {
    atempo = Math.min(1.22, +(dur / seg.maxDur).toFixed(3))
  }
  const af = atempo > 1.01 ? `atempo=${atempo},loudnorm=I=-16:TP=-1.5:LRA=9` : 'loudnorm=I=-16:TP=-1.5:LRA=9'
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', trimmed, '-af', af, '-ar', '48000', '-ac', '2', outWav])
  console.log(`  ✔ ${seg.id}: ${dur.toFixed(2)}s -> ${(dur / atempo).toFixed(2)}s (slot ${seg.maxDur}s, tempo ${atempo}x)`)
  return outWav
}

const manifest = {}
for (const [key, cfg] of Object.entries(TRACKS)) {
  console.log(`\n▶ Generando locución Hernando (es-CO) para [${key}]...`)
  const placed = []
  for (const seg of cfg.segments) {
    const file = await synthesizeSegment(seg)
    placed.push({ ...seg, file })
    await sleep(300)
  }
  manifest[key] = { ...cfg, placed }
}

const manifestPath = path.join(voCacheDir, 'manifest.json')
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

// Ensamblar cada pista de voz y generar la música con ducking + recorte espectral (1-3 kHz)
const pyScript = `
import json, os, wave
import numpy as np
from scipy.signal import butter, lfilter

SR = 48000
with open(${JSON.stringify(manifestPath)}) as f:
    manifest = json.load(f)

def read_wav(p):
    with wave.open(p, "rb") as w:
        ch = w.getnchannels()
        raw = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    if ch == 1:
        return np.column_stack([raw, raw])
    return raw.reshape(-1, 2)

def write_wav(p, arr):
    pcm = (np.clip(arr, -0.98, 0.98) * 32767).astype(np.int16)
    with wave.open(p, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())

def bandpass(sig, lo, hi):
    b, a = butter(2, [lo / (SR * 0.5), hi / (SR * 0.5)], btype="band")
    return lfilter(b, a, sig, axis=0)

music_dir = ${JSON.stringify(musicDir)}
for key, cfg in manifest.items():
    dur = cfg["duration"]
    n = int(dur * SR)
    vo = np.zeros((n, 2), dtype=np.float32)
    mask = np.zeros(n, dtype=np.float32)
    for seg in cfg["placed"]:
        s = read_wav(seg["file"])
        i0 = int(seg["start"] * SR)
        end = min(n, i0 + len(s))
        if end > i0:
            vo[i0:end] += s[:end - i0]
            # Detectar presencia de voz con envolvente RMS suave
            env = np.abs(s[:end - i0]).mean(axis=1)
            mask[i0:end] = np.maximum(mask[i0:end], (env > 0.015).astype(np.float32))

    # Suavizar la máscara (ataque 180 ms, recuperación 420 ms)
    k_len = int(0.32 * SR)
    kernel = np.hanning(k_len).astype(np.float32)
    kernel /= kernel.sum()
    smooth = np.convolve(mask, kernel, mode="same")
    smooth = np.clip(smooth * 1.45, 0.0, 1.0)

    vo_path = os.path.join(music_dir, cfg["voOut"])
    write_wav(vo_path, vo * 0.92)

    bgm_path = os.path.join(music_dir, cfg["bgmIn"])
    bgm = read_wav(bgm_path)
    if len(bgm) < n:
        bgm = np.pad(bgm, ((0, n - len(bgm)), (0, 0)))
    bgm = bgm[:n]

    # Tallado espectral (1–3 kHz) + atenuación de nivel dinámica bajo la voz
    mid = bandpass(bgm, 900.0, 3200.0)
    bgm_carved = bgm - mid * (0.62 * smooth[:, None])
    gain = 1.0 - 0.58 * smooth[:, None]
    bgm_ducked = bgm_carved * gain

    duck_path = os.path.join(music_dir, cfg["bgmDuckedOut"])
    write_wav(duck_path, bgm_ducked)
    print(f"✔ [{key}] VO={cfg['voOut']} + BGM={cfg['bgmDuckedOut']}")
`

execFileSync('python3', ['-c', pyScript], { stdio: 'inherit' })
