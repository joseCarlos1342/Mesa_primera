#!/usr/bin/env bash
# Crear los siete videos a partir de una copia limpia del paquete de edición.
set -euo pipefail
cd "$(dirname "$0")"
export pnpm_config_verify_deps_before_run=false
ff=../node_modules/ffmpeg-static/ffmpeg
test -x "$ff" && test -x /usr/bin/chromium || { echo "Falta FFmpeg o Chromium local" >&2; exit 1; }
test -x ../node_modules/ffprobe-static/bin/linux/x64/ffprobe || { echo "Falta FFprobe local" >&2; exit 1; }
# Comprobar los originales antes de crear salidas que impedirían reintentar.
originales=(
  voces/{Juan1,Lina1}.mp3 registro/voces/{Juan2,Lina1}.mp3 assets/diciembre.wav
  registro/capturas/{datos,avatar,foto}.png
  ../lanzamiento-beta1/{voces/Mezcla-29s,abonos/mezcla,amigos/mezcla,campana/Final}.wav
  ../lanzamiento-beta1/campana/Vertical-{voz,base,efectos}.wav
  ../lanzamiento-beta1/entrega/{Lanzamiento-Beta-1,Vertical}.srt
  ../lanzamiento-beta1/entrega/{Entrada,Abonos,Amigos}-Navidad-Juan-Lina.mp4
  ../lanzamiento-beta1/entrega/{Tutorial-Vertical-4min,Vertical,Final}.mp4
  ../lanzamiento-beta1/revision/campana/televisor.mp4
  ../promo-beta1/assets/musica.wav
  ../promo-beta1/entrega/mesa-beta1-{16x9,9x16}.es.vtt
  "../promo-beta1/entrega/Locucion final"/Beta-{9x16,TV-QR}.mp4
)
for f in "${originales[@]}"; do
  [[ -f "$f" && -s "$f" ]] || { echo "Falta el original $f" >&2; exit 1; }
done
if [[ ${1:-} == --verificar ]]; then
  echo "Originales comprobados sin modificar el montaje."
  exit 0
fi
if [[ -e edicion || -e entrega ]]; then
  echo "Use una copia nueva del paquete. Se mantienen los archivos existentes." >&2
  exit 1
fi
mkdir -p edicion entrega revision/{campana,registro}
python3 preparar.py
python3 registro/sonido.py
python3 mezcla.py
pnpm exec node registro/render.mjs
python3 subtitulos.py

if [[ ${1:-} == prueba ]]; then
  pnpm exec node preguntas.mjs fotos 5 18 33 46 60 73
  pnpm exec node campana/cuatro.mjs fotos 44.2 55
  CORTO=1 pnpm exec node campana/cuatro.mjs fotos 22
  pnpm exec node anuncio.mjs
  exit 0
fi
# Reiniciar el navegador a mitad de la escena limita la memoria de las capturas.
for inicio in 0 20; do
  fin=20
  if (( inicio == 20 )); then fin=37; fi
  INICIO=$inicio FIN=$fin pnpm exec node registro/render.mjs --mp4 "edicion/toma$inicio.mp4"
  "$ff" -nostdin -v error -n -i "edicion/toma$inicio.mp4" -map 0:v -c copy "edicion/r$inicio.mp4"
done
printf "file 'r0.mp4'\nfile 'r20.mp4'\n" >edicion/tramos.txt
"$ff" -nostdin -n -v error -f concat -i edicion/tramos.txt -c copy edicion/Registro-entero.mp4
pnpm exec node campana/cuatro.mjs video 28 40
pnpm exec node campana/cuatro.mjs video 40 52
pnpm exec node campana/cuatro.mjs video 52 66
CORTO=1 pnpm exec node campana/cuatro.mjs video 14 24
CORTO=1 pnpm exec node campana/cuatro.mjs video 24 34
pnpm exec node anuncio.mjs --mp4
python3 montar.py
for inicio in 0 15 30 45 60; do pnpm exec node preguntas.mjs video "$inicio"; done
python3 montar.py tv
python3 verificar.py
