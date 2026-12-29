"""Controlar formatos y decodificar el QR de los MP4 ya comprimidos."""
import json, sys, subprocess as sp, io
from pathlib import Path
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from validar import leer

ff='../node_modules/ffmpeg-static/ffmpeg'
probe='../node_modules/ffprobe-static/bin/linux/x64/ffprobe'
cortes={'Final':(117,[103,110,116.7]),'Lanzamiento-Beta-1':(240,[13,225.5,232,239]),'TV-Los-4-Ases':(360,[13,225.5,239,241,300,359]),'Vertical':(114,[103,108,113]),'Teaser':(15,[10,12,14.8]),'Anuncio':(30,[22,26,29.75])}
for name in sys.argv[1:] or cortes:
    n,times=cortes[Path(name).name]
    dst=Path('entrega')/(name+'.mp4')
    v,a=json.loads(sp.check_output([probe,'-v','error','-show_streams','-of','json',dst]))['streams']
    vert=n in (114,15,30)
    print(name,v['nb_frames'],v['duration'],a['duration'],flush=True)
    assert (v['width'],v['height'])==((1080,1920) if vert else (1920,1080))
    assert int(v['nb_frames'])==30*n and abs(float(v['duration'])-n)<.01 and abs(float(a['duration'])-n)<.03
    assert v['codec_name']=='h264' and a['codec_name']=='aac' and a['sample_rate']=='48000' and a['channels']==2
    for t in times:
        raw=sp.check_output([ff,'-v','error','-threads','2','-ss',str(t),'-i',dst,'-frames:v','1','-f','image2pipe','-c:v','png','-'])
        img=Image.open(io.BytesIO(raw))
        if t==13:img.paste('black',(1110,0,1920,1080))
        for w in (1080,720,480):
            scaled=img.resize((w,round(w*16/9)) if vert else (round(w*16/9),w),Image.Resampling.LANCZOS)
            assert leer(scaled)==b'https://primerariveradalos4ases.com/',(name,t,w)
    print('QR correcto en',times,flush=True)
