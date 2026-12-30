#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p entrega/Drive
../node_modules/ffmpeg-static/ffmpeg -v error -n -threads 2 -i "entrega/$1.mp4" -c:v libx264 -preset veryfast -threads 4 -crf 19 -maxrate "${2}k" -bufsize "$((2*$2))k" -g 60 -pix_fmt yuv420p -c:a copy -movflags +faststart "entrega/Drive/$1.mp4"
python3 campana/verificar.py "Drive/$1"
