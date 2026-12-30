"""Ensamblar la versión 9:16 con el audio y los tiempos de la horizontal."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import subprocess as sp, json, io, hashlib
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from validar import leer

tmp=Path('revision/largo')
out=Path('entrega')
src=out/'Lanzamiento-Beta-1.mp4'
dst=out/'Tutorial-Vertical-4min.mp4'
ff='../node_modules/ffmpeg-static/ffmpeg'
probe='../node_modules/ffprobe-static/bin/linux/x64/ffprobe'
def streams(p):
    return json.loads(sp.check_output([probe,'-v','error','-show_streams','-of','json',p]))['streams']
def sonido(p):
    return hashlib.sha256(sp.check_output([ff,'-v','error','-i',p,'-map','0:a:0','-c','copy','-f','adts','-'])).hexdigest()
if not dst.exists():
    lista=tmp/'partes.txt'
    for inicio,fin in [(0,123),(123,240)]:
        assert int(streams(tmp/f'{inicio}.mp4')[0]['nb_frames'])==30*(fin-inicio)
    lista.write_text("file '0.mp4'\nfile '123.mp4'\n")
    sp.run([ff,'-v','error','-n','-f','concat','-safe','1','-i',lista,'-i',src,'-map','0:v','-map','1:a','-c','copy','-movflags','+faststart',dst],check=True)
v,a=streams(dst)
assert (v['width'],v['height'],v['nb_frames'],v['r_frame_rate'],v['codec_name'])==(1080,1920,'7200','30/1','h264')
assert float(v['duration'])==240 and abs(float(a['duration'])-240)<.025 and a['channels']==2
assert sonido(src)==sonido(dst)
for t in (11.5,13,15.6,16.71,225.6,232,239.9):
    raw=sp.check_output([ff,'-v','error','-ss',str(t),'-i',dst,'-frames:v','1','-f','image2pipe','-c:v','png','-'])
    im=Image.open(io.BytesIO(raw))
    for w in (1080,720,480):
        assert leer(im.resize((w,round(w*16/9)),Image.Resampling.LANCZOS))==b'https://primerariveradalos4ases.com/',(t,w)
print(dst.stat().st_size,'bytes · 7200 cuadros · 240 s · audio idéntico · 21 controles QR')
with ZipFile(out/'Vertical-4min-recursos.zip','x',ZIP_DEFLATED) as z:
    for ext in ('srt','vtt'):
        z.write(src.with_suffix('.'+ext),'Vertical-4min.'+ext)
    for name in ['campana/cuatro.js','campana/cuatro.mjs','campana/entregar-cuatro.py']:
        z.write(name,name)
    z.write('entrega/Portada-Largo.jpg','Miniatura-Vertical-4min.jpg')
    z.writestr('LEEME.txt','''Complemento de Fuentes editables · Lanzamiento. Incluye los subtítulos y la miniatura para el tutorial vertical de cuatro minutos.
Extraiga campana dentro de lanzamiento-beta1. Use el entorno de la campaña descrito en Campana.md. En entrega deben estar el tutorial horizontal Lanzamiento-Beta-1.mp4 y sus archivos SRT y VTT con el mismo nombre base. Use una carpeta de salida limpia.
Desde lanzamiento-beta1 ejecute
pnpm exec node campana/cuatro.mjs video 0 123
pnpm exec node campana/cuatro.mjs video 123 240
pnpm exec node campana/cuatro.mjs portada
python3 campana/entregar-cuatro.py
El montaje copia el audio AAC original. No requiere nuevas locuciones.''')
