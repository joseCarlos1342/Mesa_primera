"""Ensamblar solo los tramos modificados. Nunca reemplazar un MP4 entregado."""
from pathlib import Path
import subprocess as sp, json,sys,tempfile
F=Path('../node_modules/ffmpeg-static/ffmpeg')
probe=Path('../node_modules/ffprobe-static/bin/linux/x64/ffprobe')
L=Path('../lanzamiento-beta1');P=Path('../promo-beta1/entrega/Locucion final')
D=Path('entrega');E=Path('edicion')
def ff(*args):sp.run([F,'-nostdin','-v','error','-n',*map(str,args)],check=True)
def probev(f):
 v=json.loads(sp.check_output([probe,'-v','error','-show_streams','-select_streams','v:0','-of','json',f]))['streams'][0]
 assert v['r_frame_rate']=='30/1' and v['codec_name']=='h264',f
 return int(v['nb_frames'])
def montar(nombre,piezas,audio,seg,extra=None):
 dst=D/(nombre+'.mp4')
 if dst.exists():assert probev(dst)==30*seg;return
 with tempfile.TemporaryDirectory(dir=E) as t:
  lista=Path(t)/'unir.txt';parts=[]
  for i,(video,start,dur) in enumerate(piezas):
   f=Path(t)/f'{i}.mp4'
   ff('-ss',start,'-i',video,'-map','0:v','-frames:v',30*dur,'-c','copy','-video_track_timescale','15360',f)
   assert probev(f)==dur*30,(video,probev(f),dur)
   parts.append(f"file '{i}.mp4'")
  lista.write_text('\n'.join(parts)+'\n')
  tmp=Path(t)/'listo.mp4'
  ff('-f','concat','-safe','1','-i',lista,'-i',audio,'-map','0:v','-map','1:a','-c:v','copy',*(extra or ['-c:a','aac','-b:a','224k','-ar','48000','-ac','2']),'-movflags','+faststart',tmp)
  assert probev(tmp)==seg*30
  tmp.rename(dst)
  print(dst,seg,flush=True)
if 'tv' not in sys.argv:
 if not (E/'cuatro.wav').exists():
  ff('-i',L/'voces/Mezcla-29s.wav','-i','registro/mezcla.wav','-i',L/'abonos/mezcla.wav','-i',L/'amigos/mezcla.wav','-i',L/'campana/Final.wav','-filter_complex','[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1,volume=-1dB','-ar',48000,E/'cuatro.wav')
 # Los originales por capítulo tienen un fotograma clave en el corte exacto.
 piezas=[(L/'entrega/Entrada-Navidad-Juan-Lina.mp4',0,29),(E/'Registro-entero.mp4',0,37),(L/'entrega/Abonos-Navidad-Juan-Lina.mp4',0,37),(L/'entrega/Amigos-Navidad-Juan-Lina.mp4',0,20),(L/'entrega/Final.mp4',0,117)]
 montar('01-Tutorial-HD',piezas,E/'cuatro.wav',240)
 v=L/'entrega/Tutorial-Vertical-4min.mp4'
 # El último tramo proviene de una secuencia independiente a partir de 123.
 montar('02-Tutorial-vertical',[(v,0,28),(E/'v28.mp4',0,12),(E/'v40.mp4',0,12),(E/'v52.mp4',0,14),(v,66,174)],D/'01-Tutorial-HD.mp4',240,['-c:a','copy'])
 v=L/'entrega/Vertical.mp4'
 montar('03-Redes',[(v,0,14),(E/'v14.mp4',0,10),(E/'v24.mp4',0,10),(v,34,80)],E/'redes.wav',114)
 for k,nom,src,patch in [('16x9','04-Anuncio-TV',L/'revision/campana/televisor.mp4','club'),('9x16','05-Anuncio-vertical',P/'Beta-9x16.mp4','movil')]:
  montar(nom,[(src,0,6),(E/(patch+'.mp4'),0,10),(src,16,104)],E/(k+'.wav'),120)
 lite=D/'06-WhatsApp.mp4'
 if not lite.exists():
  ff('-i',D/'05-Anuncio-vertical.mp4','-vf','scale=720:1280:flags=lanczos','-c:v','libx264','-preset','veryfast','-threads',3,'-b:v','840k','-maxrate','980k','-bufsize','1680k','-pix_fmt','yuv420p','-g',60,'-c:a','aac','-b:a','96k','-movflags','+faststart',lite)
else:
 ff('-i',E/'cuatro.wav','-i',E/'preguntas.wav','-i','assets/soft-whoosh.wav','-filter_complex','[1:a]volume=-1dB[tail];[0:a][tail]concat=n=2:v=0:a=1[all];[2:a]aresample=48000,adelay=239750:all=1,volume=0.18[fx];[all][fx]amix=duration=first:normalize=0[a]','-map','[a]','-ar','48000',E/'televisor.wav')
 montar('07-TV-Los-4-Ases',[(D/'01-Tutorial-HD.mp4',0,240)]+[(E/f'q{i}.mp4',0,15) for i in range(0,75,15)],E/'televisor.wav',315)
