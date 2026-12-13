# Video Promocional y Shorts — Mesa de Primera V2

Producción audiovisual determinista basada en **HyperFrames 0.8.41**, **GSAP**, **Playwright** y **FFmpeg** (`ffmpeg-static`), diseñada para jugadores tradicionales de Primera Riverada y público adulto no técnico.

## Estructura de la producción

| Carpeta / Archivo | Propósito |
|---|---|
| `BRIEF.md` | Propósito, público objetivo, estado verificado de funcionalidades y especificación V2. |
| `STORYBOARD.md` | Auditoría detallada de V1, concepto creativo y storyboard escena por escena de todos los formatos. |
| `VOICEOVER_SCRIPT.md` | Guion de locución en español colombiano listo para grabación humana o estudio autorizado. |
| `index.html` | Master horizontal 16:9 (`1920×1080`, 92 s). |
| `vertical/index.html` | Master vertical nativo 9:16 (`1080×1920`, 56 s) para móvil y redes sociales. |
| `shorts/presentacion/` | Short 1 — Presentación general (`1080×1920`, 24 s). |
| `shorts/saldo/` | Short 2 — Recargas por Nequi y retiros (`1080×1920`, 26 s). |
| `shorts/como-se-juega/` | Short 3 — Cómo se juega una mano real (`1080×1920`, 28 s). |
| `shorts/manos/` | Short 4 — Las 4 jugadas oficiales con cartas reales del club (`1080×1920`, 24 s). |
| `captions/*.es.vtt` | Subtítulos WebVTT sincronizados en español para cada versión. |
| `scripts/fetch_heygen_music.mjs` | Descarga y masteriza pistas acústicas latinas/colombianas del catálogo gratuito de HeyGen CLI (`-18 LUFS`). |
| `scripts/make_music_v2.py` | Alternativa local sin red para camas musicales + generador de los 6 SFX orgánicos (cartas, fichas, toques). |
| `scripts/generate_voiceover.mjs` | Sintetiza la locución en español colombiano (**Hernando `es-CO`**, ID `808183ead2aa4d57a4b5f432808bc73e`) y aplica ducking + tallado espectral `1–3 kHz` (requiere saldo activo en HeyGen para `heygen-voice-1`). |
| `scripts/record_promo_extras.mjs` | Grabación real por Playwright de la sección de Tutoriales (`/#tutoriales`) y Reglamento (`/rules`). |
| `scripts/record_showdown_redesigned.mjs` | Grabación real por Playwright del componente rediseñado `ShowdownCinematic.tsx` (`844×390`). |
| `scripts/prepare_assets.mjs` | Copia/enlaza localmente tipografías oficiales, logo, cartas y grabaciones verificadas (sin red en render). |
| `scripts/build_all.mjs` | Ejecuta `hyperframes check`, renderiza, optimiza H.264 `+faststart`, extrae pósteres y verifica con `ffprobe`. |
| `redes-en-espera/` | Entregables finales de los 4 Shorts (`.mp4`, `-poster.jpg` y `.es.vtt`), ignorados por git hasta publicar redes sociales. |

## Cómo regenerar desde cero

Todos los comandos se ejecutan desde `apps/web/tutorial-videos/` usando Node 24, Python 3 (`numpy`, `scipy`) y `pnpm`:

```bash
# 1. (Opcional) Regrabar Tutoriales y Reglamento sobre servidor Next.js local aislado
REC_BASE_URL=http://127.0.0.1:3042 node promo/scripts/record_promo_extras.mjs

# 2. Preparar tipografías oficiales, cartas, logo, GSAP y grabaciones verificadas
node promo/scripts/prepare_assets.mjs

# 3. Generar camas musicales y SFX orgánicos
python3 promo/scripts/make_music_v2.py

# 4. Validar todas las composiciones (lint, runtime, layout, motion, contraste WCAG AA)
node promo/scripts/build_all.mjs --check-only

# 5. Renderizar, optimizar (+faststart) y publicar 16:9, 9:16 y los 4 Shorts
node promo/scripts/build_all.mjs
```

También es posible compilar una pieza específica pasando su clave (`16x9`, `9x16`, `presentacion`, `saldo`, `como-se-juega`, `manos`):

```bash
node promo/scripts/build_all.mjs 16x9 9x16
```

## Cómo agregar la locución grabada

1. Grabar el guion de `VOICEOVER_SCRIPT.md` en formato WAV 48 kHz mono/estéreo (`music/vo-16x9.wav`, `music/vo-9x16.wav`).
2. Añadir `<audio id="vo" data-audio-group="voiceover" src="music/vo-16x9.wav" data-start="0" data-duration="92" data-track-index="12" data-volume="1.0"></audio>` a la composición correspondiente.
3. Ejecutar el tallado espectral dinámico (`carve.mjs` de `/hyperframes-audio`) sobre `#bgm` apuntando al grupo `voiceover`, validar con `build_all.mjs --check-only` y volver a renderizar.

## Cómo incorporar transferencias cuando se habiliten en producción

Actualmente `tutorialCatalog.ts` mantiene `transfer` con `hidden: true`. Cuando las transferencias entre jugadores queden habilitadas y verificadas en producción:
1. Reutilizar `apps/web/public/tutorials/transfer-1.mp4` (o regrabar con `scripts/record.mjs transfer`).
2. Insertar una sub-escena de 7 s entre el Paso 07 (Resultado) y el Paso 08 (Retiros) en `index.html`, o crear `shorts/transferencias/` copiando la plantilla de `shorts/saldo/`.
