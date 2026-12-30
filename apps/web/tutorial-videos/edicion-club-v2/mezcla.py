"""Mezclar diálogo con la instrumentación original y los efectos sincronizados."""
import numpy as np, json, subprocess as sp
from pathlib import Path
from scipy.io import wavfile
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
from scipy.signal import butter,sosfilt,resample_poly
F=Path('../node_modules/ffmpeg-static/ffmpeg')
L=Path('../lanzamiento-beta1');P=Path('../promo-beta1/assets')
fs=48000
def ix(t):return round(t*fs)
def raw(name):
 r,x=wavfile.read(name)
 if x.ndim==1:x=x[:,None]
 return resample_poly(x.astype('float32')/32768,fs,r,axis=0)
def save(name,x):
 wavfile.write('edicion/'+name+'.wav',fs,np.int16(np.clip(x,-.98,.98)*32767))
def tempo(x,ratio):
 return np.frombuffer(sp.check_output([F,'-v','error','-f','f32le','-ar','48000','-ac','1','-i','-','-af','atempo='+str(ratio),'-f','f32le','-'],input=x.astype('float32').tobytes()),'float32').copy()
lines=json.load(open('voces/libreto.json'))
takes={}
for who in ['Juan','Lina']:
 name='voces/'+who+'1'
 x=np.frombuffer(sp.check_output([F,'-v','error','-i',name+'.mp3','-ac','1','-ar','48000','-f','f32le','-']),'float32')
 x=sosfilt(butter(2,75,fs=fs,btype='highpass',output='sos'),x).astype('float32')
 words=json.load(open(name+'.json'))
 count=[len(l.split()) for l in lines[who]]
 assert len(words)==sum(count)
 energy=gaussian_filter1d(np.mean(x[:len(x)//240*240].reshape(-1,240)**2,axis=1),2)
 edges=[0]
 for i in np.cumsum(count)[:-1]:
  t=(words[i-1]['end']+words[i]['start'])/2
  a=int((t-.19)*200);b=int((t+.13)*200)
  scores=np.log10(energy[a:b]+1e-10)+4*np.abs(np.arange(a,b)/200-t)
  edges.append((a+np.argmin(scores))*240)
 edges.append(len(x))
 for j,(a,b) in enumerate(zip(edges,edges[1:])):
  z=x[a:b].copy()
  idx=np.flatnonzero(abs(z)>.004)
  z=z[max(0,idx[0]-480):idx[-1]+580]
  z[:240]*=np.linspace(0,1,240);z[-240:]*=np.linspace(1,0,240)
  takes[who[0],j]=z
def get(k,i,level=.109,speed=1):
 z=takes[k,i]
 if speed!=1:z=tempo(z,speed)
 return z*min(.81/np.max(abs(z)),level/np.sqrt(np.mean(z*z)))
def mix(d,music,fx):
 rms=np.sqrt(np.mean(d.reshape(-1,480)**2,axis=1))
 active=gaussian_filter1d(maximum_filter1d(np.minimum(1,rms/.032),size=35),sigma=11)
 m=np.interp(np.arange(len(d))/480,np.arange(len(active)),active)[:,None]
 y=d[:,None]*1.33+music*10**((-4.2-8.65*m)/20)+fx*10**((-2.9-3.15*m)/20)
 return .965*np.sign(y)*(np.minimum(abs(y),.61)+.211*np.tanh(np.maximum(abs(y)-.61,0)/.211))
def redes():
 def src(stem):return raw(L/'campana'/('Vertical-'+stem+'.wav'))
 d=src('voz')[:,0].copy();d[ix(20.1):ix(28.2)]=0
 z=get('L',1,level=.098);d[ix(20.18):ix(20.18)+len(z)]=z
 save('redes',mix(d,src('base'),src('efectos')))
def promo():
 for key in ['16x9','9x16']:
  fn=P.parent/'entrega/Locucion final'/('Beta-TV-QR.mp4' if key=='16x9' else 'Beta-9x16.mp4')
  base=np.frombuffer(sp.check_output([F,'-v','error','-i',fn,'-vn','-ar','48000','-ac','2','-f','f32le','-']),'float32').copy().reshape(-1,2)[:ix(120)]
  i=ix(10.955);j=ix(14.174)
  music=raw(P/'musica.wav')
  scale=np.median([np.sum(base[ix(t):ix(t+.075)]*music[ix(t):ix(t+.075)])/np.sum(music[ix(t):ix(t+.075)]**2) for t in (10.82,10.91,13.85,13.98,14.05)])
  print('Música',key,scale)
  patch=music[i:j]*np.clip(scale,.42,.96)
  old=base[i:j]
  z=get('J',1,level=.132,speed=1.03)
  offset=ix(.055)
  assert offset+len(z)<len(patch)
  patch[offset:offset+len(z)]+=z[:,None]
  p=np.ones((j-i,1));p[:950,0]=np.linspace(0,1,950);p[-950:,0]=np.linspace(1,0,950)
  base[i:j]=patch*p+old*(1-p)
  save(key,base)
def preguntas():
 n=ix(75)
 d=np.zeros(n,'float32')
 caps=[]
 def say(t,actor,num,chunks,end,speed=.954):
  z=get(actor,num,.096,speed)
  a=ix(t);b=a+len(z);assert b<=ix(end),(t,b/fs,end)
  print(actor,num,t,round(b/fs,2))
  d[a:b]+=z
  texts=lines['Juan' if actor=='J' else 'Lina'][num]
  parts=chunks or [texts]
  assert ' '.join(parts)==texts
  dur=min(end,b/fs+.65)-t
  for l in parts:
   until=t+dur*len(l)/sum(map(len,parts))
   caps.append([round(t,3),round(until,3),'Luna' if actor=='L' else 'Toño',l]);t=until
 say(.48,'L',2,[],3.66)
 say(3.85,'J',2,['¡Ni un peso!','La beta es gratis y las fichas son de prueba.'],9.85)
 say(10.41,'L',3,[],13.2)
 say(13.52,'J',3,['Entre a «Conoce Mesa Primera».','Ahí puede practicar paso a paso, sin gastar fichas.'],23.9,.93)
 say(24.34,'L',4,[],27.84)
 say(28.1,'J',4,['En Inicio, busque «Últimos movimientos»,','toque «Ver todo»','y abra el movimiento que quiera consultar.'],38.87,.93)
 say(39.35,'L',5,[],43.57)
 say(43.81,'J',5,['Hasta veinte mil, si tiene saldo.','Recuerde que el límite es de cien mil','por jugador y por mano.'],52.8,.94)
 say(53.3,'L',6,[],57.21)
 say(57.27,'J',6,['Guarde la referencia.','Entre a Soporte y consulte «Mis reclamos».'],64.8,.92)
 say(65.21,'J',7,[],67.8,1)
 say(67.93,'L',7,[],70.44,.98)
 j=get('J',8,.067,.97);l=get('L',8,.069,1)
 for z in (j,l):d[ix(70.68):ix(70.68)+len(z)]+=z
 caps.extend([[70.62,72.34,'Ambos','¡La Primera de siempre!'],[72.34,74.74,'Ambos','Ahora en su celular.']])
 Path('edicion/dudas.json').write_text(json.dumps(caps,ensure_ascii=False,indent=2))
 melody=raw('assets/diciembre.wav')[:ix(28.8)]
 music=np.concatenate([melody,melody[:,::-1],melody[ix(12):],np.zeros((ix(.6),2))])
 music[:ix(.4)]*=np.linspace(.12,1,ix(.4))[:,None]
 music[-ix(1.3):]*=np.linspace(1,0,ix(1.3))[:,None]
 fx=np.zeros((n,2),'float32')
 for name,times,volume in [('card-fan',[.08,65.04,74.28],.175),('soft-whoosh',[9.92,23.92,38.92,52.9,64.92],.11),('ui-tap',[15.48,20.76,30.96,33.48,60.81],.175),('chip-tap',[4.16,4.38,4.6,40.82,41.17,44.22],.19),('confirm-warm',[7.06,18.3,34.29,46.3,61.4,70.54],.14)]:
  effect=raw('assets/'+name+'.wav');effect*=volume/np.max(abs(effect))
  for t in times:
   a=ix(t);z=effect[:n-a];fx[a:a+len(z)]+=z
 save('preguntas',mix(d,music,fx))
 save('dialogos',d)
preguntas()
redes()
promo()
