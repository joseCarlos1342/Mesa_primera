#!/usr/bin/env bash
# Ejecutar en el directorio de producción. La CLI se resuelve solo desde la caché.
set -euo pipefail
cd "$(dirname "$0")/.."
export DO_NOT_TRACK=1 HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_OFFLINE=1
export PATH="$PWD/../node_modules/ffmpeg-static:$PWD/../node_modules/ffprobe-static/bin/linux/x64:$PATH"
hf=""
for bin in "${HOME}"/.cache/pnpm/dlx/*/pkg/node_modules/hyperframes; do
  if [[ -f "$bin/package.json" ]] && grep -q '"version": "0.8.41"' "$bin/package.json"; then
    hf="$bin/bin/hyperframes.mjs"
    break
  fi
done
if [[ -z "$hf" ]]; then
  printf '%s\n' 'No se encontró HyperFrames 0.8.41 en la caché local de pnpm.' >&2
  exit 1
fi
mkdir -p assets entrega revision vertical voces captions
opciones=()
if [[ $# -gt 0 ]]; then
  [[ $# == 1 && "$1" == https://* ]] || { printf '%s\n' 'Se admite un único enlace HTTPS público.' >&2; exit 1; }
  opciones+=("--url=$1")
fi
pnpm exec node scripts/capturar.mjs
pnpm exec node scripts/preparar.mjs "${opciones[@]}"
if [[ $# == 1 ]]; then
  python3 scripts/verificar_qr.py entrega/qr-beta1.png "$1"
fi
python3 scripts/musica.py
if [[ -f voces/01.wav || -f voces/01.mp3 || -f voces/01.m4a ]]; then
  python3 scripts/sonido.py
else
  python3 scripts/sonido.py --instrumental
fi
python3 scripts/sonido.py --ensayo
pnpm exec node scripts/revisar.mjs
montage revision/mesa-beta1-16x9-{003,015,052,096}.jpg -tile 2x -geometry 880x495+6+6 -background '#061f15' -quality 93 entrega/escenas-televisor.jpg
montage revision/mesa-beta1-9x16-{003,015,052,096}.jpg -tile 4x -geometry 461x820+5+6 -background '#061f15' -quality 93 entrega/escenas-celular.jpg
for formato in 16x9 9x16; do
  proyecto=.
  [[ "$formato" == 9x16 ]] && proyecto=vertical
  pnpm exec node "$hf" check "$proyecto" --json > "revision/check-$formato.json"
  pnpm exec node "$hf" render "$proyecto" --fps 30 --low-memory-mode --quality looks --output "$PWD/revision/base-$formato.mp4"
done
pnpm exec node scripts/exportar.mjs --ensayo
python3 scripts/auditar.py
pnpm exec node scripts/probar-reproductor.mjs
pnpm exec node scripts/ligero.mjs
(cd entrega && zip -0q ../Beta1-revision.zip ./*)
