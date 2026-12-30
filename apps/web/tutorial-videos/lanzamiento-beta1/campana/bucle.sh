#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ff=../node_modules/ffmpeg-static/ffmpeg
previo="../promo-beta1/entrega/Locucion final/Beta-TV-QR.mp4"
if [[ ! -e revision/campana/televisor.mp4 ]]; then
 "$ff" -v error -n -i "$previo" -i assets/qr.png -filter_complex "[1:v]scale=354:354:flags=neighbor,format=yuv420p[qr];[0:v][qr]overlay=x=1516:y=452:repeatlast=1,format=yuv420p[video]" -map '[video]' -map 0:a -threads 4 -c:v libx264 -preset veryfast -crf 17 -g 60 -c:a copy -t 120 revision/campana/televisor.mp4
fi
if [[ "${1:-}" == "preparar" ]];then exit 0;fi
"$ff" -v error -n -i entrega/Lanzamiento-Beta-1.mp4 -map 0:v -c:v copy revision/campana/base-v.mp4
"$ff" -v error -n -i revision/campana/televisor.mp4 -map 0:v -c:v copy revision/campana/tv-v.mp4
printf "file 'base-v.mp4'\nfile 'tv-v.mp4'\n" >revision/campana/tv.txt
"$ff" -v error -n -f concat -safe 0 -i revision/campana/tv.txt -i entrega/Lanzamiento-Beta-1.mp4 -i revision/campana/televisor.mp4 -filter_complex '[1:a]atrim=duration=240,asetpts=PTS-STARTPTS,afade=t=out:st=239.72:d=0.28[a];[2:a]aresample=48000,atrim=duration=120,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.08,afade=t=out:st=119.82:d=0.18[b];[a][b]concat=n=2:v=0:a=1[mezcla]' -map 0:v:0 -map '[mezcla]' -c:v copy -c:a aac -b:a 224k -movflags +faststart -t 360 entrega/TV-Los-4-Ases.mp4
