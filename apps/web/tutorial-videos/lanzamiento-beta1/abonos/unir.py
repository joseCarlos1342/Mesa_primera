"""Unir sin recodificar la imagen. Evitar el retardo de AAC entre bloques."""
import json
import re
import subprocess as sp
from pathlib import Path
from tempfile import TemporaryDirectory

raiz=Path(__file__).resolve().parents[1]
entrega=raiz/'entrega'
binarios=raiz.parent/'node_modules'
ff=binarios/'ffmpeg-static/ffmpeg'
probe=binarios/'ffprobe-static/bin/linux/x64/ffprobe'
clips=[entrega/(n+'-Navidad-Juan-Lina.mp4') for n in ('Entrada','Registro','Abonos')]
final=entrega/'Entrada-Registro-y-Abonos.mp4'

def verificar(path, seg):
    v,a=json.loads(sp.check_output([probe,'-v','error','-show_streams','-of','json',path]))['streams']
    assert (v['width'],v['height'],v['codec_name'],v['r_frame_rate'],int(v['nb_frames']))==(1920,1080,'h264','30/1',seg*30)
    assert a['codec_name']=='aac' and a['channels']==2 and a['sample_rate']=='48000'
    assert abs(float(v['duration'])-seg)<.0001 and abs(float(a['duration'])-seg)<.025
    assert abs(float(v['start_time']))<.001 and abs(float(a['start_time']))<.001
    print(path.name,seg,'s',v['nb_frames'],'fotogramas')

def ejecutar(*args):
    sp.run([ff,'-v','error','-n',*args],check=True)

for path,seg in zip(clips,(29,37,37)):
    verificar(path,seg)
with TemporaryDirectory() as tmp:
    carpeta=Path(tmp)
    for i,video in enumerate(clips):
        ejecutar('-i',video,'-map','0:v:0','-c:v','copy',carpeta/f'{i}.mp4')
    lista=carpeta/'unir.txt'
    lista.write_text("file '0.mp4'\nfile '1.mp4'\nfile '2.mp4'\n")
    ejecutar('-f','concat','-safe','1','-i',lista,'-i',raiz/'voces/Mezcla-29s.wav','-i',raiz/'registro/mezcla.wav','-i',raiz/'abonos/mezcla.wav',
        '-filter_complex','[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]','-map','0:v:0','-map','[a]','-c:v','copy',
        '-c:a','aac','-ar','48000','-b:a','224k','-movflags','+faststart',final)
verificar(final,103)

def desplazar(m):
    h,minuto,s,ms=map(int,m.groups())
    n=3600*h+minuto*60+s+66
    return f'{n//3600:02}:{(n//60)%60:02}:{n%60:02},{ms:03}'
anterior=(entrega/'Entrada-y-Registro-Navidad.srt').read_text().strip().split('\n\n')
for item in (entrega/'Abonos.srt').read_text().strip().split('\n\n'):
    tiempos,texto=item.splitlines()[1:]
    tiempos=re.sub(r'(\d+):(\d+):(\d+),(\d+)',desplazar,tiempos)
    anterior.append(f'{len(anterior)+1}\n{tiempos}\n{texto}')
with final.with_suffix('.srt').open('x') as archivo:
    archivo.write('\n\n'.join(anterior)+'\n')
