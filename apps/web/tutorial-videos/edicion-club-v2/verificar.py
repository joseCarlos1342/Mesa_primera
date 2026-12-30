"""Validar tiempos, formatos, subtítulos y códigos desde los MP4 finales."""
from pathlib import Path
import json,subprocess as sp,io,re,sys
from PIL import Image
probe=Path('../node_modules/ffprobe-static/bin/linux/x64/ffprobe');ff=Path('../node_modules/ffmpeg-static/ffmpeg')
from scripts.validar import leer
def run(args):return sp.check_output([ff,'-v','error','-threads','2',*args])
def frame(f,t):
 return Image.open(io.BytesIO(run(['-ss',str(t),'-i',f,'-frames:v','1','-c:v','png','-f','image2pipe','-'])))
files=sorted(Path('entrega').glob('*.mp4'))
if '--drive' in sys.argv:
 files=[(f.parent/'Drive'/f.name) if i in (0,6) else f for i,f in enumerate(files)]
 sys.argv[1:]=['1','7']
assert len(files)==7
for i,(f,seconds) in enumerate(zip(files,[240,240,114,120,120,120,315]),1):
 if sys.argv[1:] and str(i) not in sys.argv[1:]:continue
 print(f,flush=True)
 v,a=json.loads(sp.check_output([probe,'-v','error','-show_streams','-of','json',f]))['streams']
 assert (v['width'],v['height'])==((720,1280) if i==6 else (1080,1920) if i in (2,3,5) else (1920,1080))
 assert v['codec_name']=='h264' and a['codec_name']=='aac' and a['sample_rate']=='48000' and a['channels']==2
 assert v['pix_fmt']=='yuv420p' and v['r_frame_rate']=='30/1' and int(v['nb_frames'])==seconds*30
 assert abs(float(v['duration'])-seconds)<.005 and abs(float(a['duration'])-seconds)<.031 and float(a['start_time'])==0
 srt=f.with_suffix('.srt').read_text();vtt=f.with_suffix('.vtt').read_text()
 assert 'código de invitación' not in (srt+vtt).lower() and 'huella' not in (srt+vtt).lower()
 assert 'foto' in srt and srt.count('-->')==vtt.count('-->') and 'WEBVTT' in vtt
 def sec(h):
  h,m,s=h.split(':');return int(h)*3600+int(m)*60+float(s.replace(',','.'))
 end=0
 for start,b in re.findall(r'(\d\d:\d\d:\d\d,\d+) --> (\d\d:\d\d:\d\d,\d+)',srt):
  assert end<=sec(start)<sec(b)<=seconds;end=sec(b)
 assert end>seconds-3
 pts=sp.check_output([probe,'-v','error','-select_streams','v','-show_entries','packet=pts_time','-of','csv=p=0',f]).splitlines()
 times=sorted(float(x.split(b',')[0]) for x in pts if x)
 assert len(times)==seconds*30 and max(abs(t-k/30) for k,t in enumerate(times))<.001
 if i==6:assert f.stat().st_size<16000000
 tests={1:[13,226,233,239],2:[13,229,239],3:[104,110,113],4:[3,6.4,9,12.5,15.6,17,53,116],7:[13,226,239.9,240,241,245,250,260,271,283,298,309,314.88]}
 for t in tests.get(i,[]):
  img=frame(f,t)
  areas=[img]
  if t==13 and i in (1,7):areas=[img.crop((0,0,1110,1080)),img.crop((1110,0,1920,1080))]
  for ar in areas:
   for sf in (1,2/3,4/9):
    im=ar.resize((round(ar.width*sf),round(ar.height*sf)),Image.Resampling.LANCZOS)
    try:valid=leer(im)==b'https://primerariveradalos4ases.com/'
    except ValueError:valid=False
    assert valid,(i,t,ar.size,sf)
 print('Formato, reloj y subtítulos OK',srt.count('-->'),len(times),flush=True)
