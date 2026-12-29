"""Control independiente de imágenes, transiciones, silencios largos y picos tras comprimir."""
from pathlib import Path
import re
import subprocess as sp
import sys
import numpy as np
from PIL import Image

base=Path(__file__).resolve().parents[1]
ff=base.parent/'node_modules/ffmpeg-static/ffmpeg'
for fmt in (sys.argv[1:] or ['16x9','9x16']):
    key='mesa-beta1-'+fmt
    movie=base/'entrega'/(key+'.mp4')
    w,h=(384,216) if fmt=='16x9' else (216,384)
    video=sp.Popen([str(ff),'-loglevel','error','-threads','3','-i',str(movie),'-an',
      '-vf',f'scale={w}:{h}:flags=area,format=gray','-pix_fmt','gray','-f','rawvideo','-'],stdout=sp.PIPE)
    refs={int(path.stem[-3:])*30:path for path in (base/'revision').glob(key+'-???.jpg')}
    desviaciones=[]
    for i in range(3600):
        pixels=video.stdout.read(w*h)
        if len(pixels)!=w*h:raise ValueError(f'Falta fotograma {i}')
        if max(pixels)<80:raise ValueError(f'Negro en {i}')
        if i in refs:
            ref=np.asarray(Image.open(refs[i]).convert('L').resize((w,h)),dtype=np.float32)
            frame=np.frombuffer(pixels,dtype=np.uint8).reshape(h,w)
            desviaciones.append((float(np.mean(abs(ref-frame))),i))
    if video.wait()!=0 or len(desviaciones)!=24:raise ValueError('Revisión incompleta')
    print(key, '· 3.600 fotogramas · 24 referencias · mayor desviación media en gris',max(desviaciones))
    if max(desviaciones)[0]>12:raise ValueError('El montaje se aleja de las referencias')
    for suf in ['','-ensayo']:
        target=base/'entrega'/(key+suf+'.mp4')
        if not target.is_file():continue
        media=sp.run([str(ff),'-hide_banner','-nostats','-i',str(target),'-vn','-af',
            'silencedetect=n=-52dB:d=1,ebur128=peak=true:framelog=verbose','-f','null','-'],
            check=True,stderr=sp.PIPE,text=True)
        if 'silence_start' in media.stderr:raise ValueError('Silencio superior a un segundo')
        lufs=float(re.findall(r'I:\s+(-?[\d.]+) LUFS',media.stderr)[-1])
        pico=float(re.findall(r'Peak:\s+(-?[\d.]+) dBFS',media.stderr)[-1])
        print(target.name,lufs,'LUFS · pico',pico,'dBFS')
        if abs(lufs+16)>2 or pico>=0:raise ValueError('Revisar mezcla de sonido')
