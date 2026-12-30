"""Contrasta el montaje, los subtítulos y las pistas de todas las entregas."""
import json
import sys
import subprocess
from pathlib import Path

web = Path(sys.argv[1] if len(sys.argv) > 1 else '../../public/noprecache/guias')
probe = '../node_modules/ffprobe-static/bin/linux/x64/ffprobe'
ffmpeg = '../node_modules/ffmpeg-static/ffmpeg'

def inspeccionar(ruta, duracion, horizontal=False, movil=False):
    pistas = json.loads(subprocess.check_output([
        probe, '-v', 'error', '-show_streams', '-of', 'json', ruta
    ]))['streams']
    video, audio = pistas
    assert video['codec_name'] == 'h264' and audio['codec_name'] == 'aac', ruta
    assert video['pix_fmt'] == 'yuv420p' and video['r_frame_rate'] == '24/1', ruta
    esperado = (1080, 1920) if movil else (1326, 630) if horizontal else (618, 1074)
    assert (video['width'], video['height']) == esperado, ruta
    for pista in pistas:
        assert abs(float(pista['duration']) - duracion) < .045, ruta
    with ruta.open('rb') as f:
        inicio = f.read(512)
    assert b'moov' in inicio, ruta
    subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-xerror', '-threads', '2',
                    '-i', ruta, '-f', 'null', '-'], check=True)

duraciones = {}
for archivo in sorted(Path('trabajo').glob('*-?.json')):
    nombre = archivo.stem
    clave = nombre[:-2]
    planos = json.loads(archivo.read_text())
    duracion = planos[-1]['fin']
    etiqueta = nombre if clave != 'first-game' else clave
    duraciones[etiqueta] = duraciones.get(etiqueta, 0) + duracion
    vtt = Path(nombre + '.vtt')
    assert (web / vtt).read_bytes() == (Path('trabajo') / vtt).read_bytes()
    assert (web / vtt).read_text().count('-->') == len(planos)
    for nombre_imagen in [nombre, clave + '-poster']:
        assert (web / (nombre_imagen + '.jpg')).stat().st_size > 5000
    inspeccionar(web / (nombre + '.mp4'), duracion, nombre in ('game-menu-1', 'first-game-2'))
assert len(duraciones) == 8
for nombre, duracion in duraciones.items():
    inspeccionar(Path('entrega') / (nombre + '.mp4'), duracion, movil=True)
    print(nombre, round(duracion, 2), flush=True)
print('Duración total', round(sum(duraciones.values()), 2))
