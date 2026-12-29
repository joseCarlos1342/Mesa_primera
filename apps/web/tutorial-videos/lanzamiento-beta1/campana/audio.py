"""Montaje por tiempo, con cortes en silencio entre frases, sin llamadas a la nube."""
from pathlib import Path
from subprocess import check_output
import json,re,textwrap
import numpy as np
from scipy.signal import butter,sosfilt,resample_poly
from scipy.io import wavfile
from scipy.ndimage import maximum_filter1d,gaussian_filter1d
base=Path(__file__).resolve().parents[1]
root=base/'campana'
ff=base.parent/'node_modules/ffmpeg-static/ffmpeg'
fs=48000
def ix(s):return round(s*fs)
def load(p):
    raw=check_output([ff,'-v','error','-i',p,'-ac','1','-ar',str(fs),'-f','f32le','-'])
    return sosfilt(butter(2,74,fs=fs,btype='highpass',output='sos'),np.frombuffer(raw,'<f4'))
def save(p,x):wavfile.write(p,fs,np.int16(np.clip(x,-1,1)*32767))
def wav(p):
    r,x=wavfile.read(p)
    if x.ndim==1:x=x[:,None]
    return resample_poly(x.astype(np.float32)/32768,fs,r,axis=0)
def stem(name):return wav(base/'assets'/(name+'.wav'))
def timecode(t):return f'00:{int(t//60):02}:{int(t%60):02},{round((t-int(t))*1000):03}'
def cutmarks(x,words,counts):
    energy=np.mean(x[:len(x)//240*240].reshape(-1,240)**2,axis=1)
    energy=gaussian_filter1d(energy,2)
    edges=[0]
    for i in np.cumsum(counts)[:-1]:
        t=(words[i-1]['end']+words[i]['start'])/2
        a=int((t-.226)*200);b=int((t+.16)*200)
        scores=np.log10(energy[a:b]+1e-10)+4*np.abs(np.arange(a,b)/200-t)
        edges.append((a+np.argmin(scores))*240)
    return edges+[len(x)]
lines={}
for n in (6,7):
    for name,rows in json.loads((root/f'lineas{n}.json').read_text()).items():
        ruta=root/'voces'/f'{n}{name}1'
        x=load(ruta.with_suffix('.mp3'))
        words=json.loads(ruta.with_suffix('.json').read_text())
        counts=[len(row.split()) for row in rows]
        assert sum(counts)==len(words)
        edges=cutmarks(x,words,counts)
        for i,phrase in enumerate(rows):
            k=f'{n}{name[0]}{i}'
            lines[k]=(x[edges[i]:edges[i+1]],phrase)
def extra(k,nombre,a,b,texto):lines[k]=(load(base/'voces'/(nombre+'1.mp3'))[ix(a):ix(b)],texto)
extra('0J','Juan',11.9,17.76,'Dieciséis millones al completar su registro y otros dieciséis con una sola recarga gratis.')
extra('0L','Lina',2.65,5.6,'¿Treinta y dos millones de fichas de prueba?')
lines['va']=(lines['6J3'][0][ix(1.07):],'¿Va o pasa?')
lines['gano']=(lines['6L6'][0][ix(1.53):],'¡Tengo Primera!')
# segundo, frase, fin máximo del subtítulo
cortes={
 'Final':(117,[(.05,'6J0',5),(5.36,'6J1',11.8),(12.23,'6L0',17.83),(18.25,'6J2',22.35),(23.12,'6L1',27.73),(28.12,'6J3',31.1),(31.22,'6L2',32.9),(34.07,'6J4',40.98),(41.46,'6J5',46.83),(47.06,'6L3',52.95),(53,'6L4',54.72),(54.77,'6J6',56.32),(56.52,'6L5',57.97),(58.42,'6L6',62.79),(63.15,'6J7',65.81),(66.14,'6J8',73.94),(74.28,'6L7',81.83),(82.02,'6J9',87.94),(88.02,'6L8',93.95),(94.14,'6L9',97.75),(98,'6J10',101.93),(102.22,'6J11',111.9),(112.15,'6L10',116.15)]),
 'Vertical':(114,[(.21,'7L0',5.84),(6.06,'0J',12.86),(13.29,'7J0',19.83),(20.19,'7L1',27.97),(28.42,'7J1',35.88),(36.14,'7L2',44.76),(45.22,'7L3',52.6),(54.22,'7J2',60.63),(61.39,'7L4',69.35),(70.39,'7J3',74.08),(74.59,'7L5',78.96),(79.27,'7L6',82.73),(82.93,'7J4',84.82),(85.64,'7J5',91.48),(92.29,'7L7',101.45),(102.28,'7J6',107.81),(108.15,'7L8',112.83)]),
 'Anuncio':(30,[(.24,'0L',3.88),(4.19,'7J7',10),(10.19,'7L9',15.54),(16.08,'va',17.86),(18.01,'6L2',19.28),(19.48,'gano',20.91),(21,'7J8',25.65),(26,'7L8',29.69)]),
 'Teaser':(15,[(.26,'0L',3.91),(4.14,'7J9',10.18),(10.94,'6L10',14.6)])}
sfx={'Final':{'ui-tap':[2.78,16.86,20.84,31.59,38.1,39.1,40.2,51.1,52.45,57.25,61.13,68.94,71.3,72.73,76.55,78.87,80.48,83.41,86.12,88.54,91.64,92.96,98.85,99.7,101.03],'card-deal':[23.23,23.69,26.35,26.65,32.45,32.8,52.9,62.82,102.32,102.45,102.58,102.71],'chip-tap':[16.77,28.63,31.65,38.12,39.19,40.27,40.42,63.4,63.54,63.68,115.59],'soft-whoosh':[17.7,22.7,45.8,65.65,73.61,81.66,101.62],'confirm-warm':[25.68,53.28,61.58,72.81,80.7,101.36,104.15]},
 'Vertical':{'ui-tap':[1.8,13.94,20.84,26.55,29.82,34.16,36.78,39.84,42.12,46.52,50.47,52.59,55.32,59.43,62.27,67,76.16,96.2,100.7],'card-deal':[64.55,64.84,68.11,68.35,76.93,102.31,102.5],'confirm-warm':[5.48,35.08,43.02,53.59,81.42,101.36],'chip-tap':[7.14,10.18,72.43,83.27]},
 'Anuncio':{'chip-tap':[4.53,7.79,13.15,14.63,29.56],'card-deal':[16,17.43,18.54,19.46],'confirm-warm':[20.14]},
 'Teaser':{'card-deal':[.22,.37,.52,.67],'chip-tap':[4.37,7.43,14.32],'confirm-warm':[10.87]}}
def subtitulos(t,end,name,txt):
    parts=[]
    for sentence in re.split(r'(?<=[.!?]) +',txt):
        if len(sentence)<16 and parts and len(parts[-1])+len(sentence)<48:parts[-1]+=' '+sentence
        else:parts.append(sentence)
    chunks=[]
    for part in parts:
        if len(part)>51:
            mid=len(part)//2
            choices=[i for i,ch in enumerate(part) if ch==' ' and 15<i<len(part)-15]
            split=min(choices,key=lambda i:abs(i-mid)-(13 if part[i-1]==',' else 0))
            chunks.extend([part[:split],part[split+1:]])
        else:chunks.append(part)
    if len(chunks)>1 and len(chunks[0])<13 and len(chunks[1])<38: chunks[:2]=[' '.join(chunks[:2])]
    if txt.startswith('Ahora sí, reúna'):chunks=['Ahora sí, reúna a sus amigos,','prepare su mejor jugada y venga a disfrutar','de la Primera Riverada de siempre,','desde donde esté.']
    weights=[max(len(c),16) for c in chunks]
    for i,c in enumerate(chunks):
        yield [round(t+(end-t)*sum(weights[:i])/sum(weights),3),round(t+(end-t)*sum(weights[:i+1])/sum(weights),3),name,c]
def preparar(titulo,duracion,frases):
    N=ix(duracion)
    dialogo=np.zeros(N,np.float32);captions=[];prev=0
    for t,k,b in frases:
        a,txt=lines[k];a=a.copy()
        ramp=np.sin(np.linspace(0,np.pi/2,ix(.005)))**2
        a[:len(ramp)]*=ramp;a[-len(ramp):]*=ramp[::-1]
        assert prev<=ix(t),(k,t,prev/fs)
        prev=ix(t)+len(a)
        if k=='6L9':a=sosfilt(butter(2,[180,5800],fs=fs,btype='bandpass',output='sos'),a)
        dialogo[ix(t):prev]=a
        captions.extend(subtitulos(t,min(b,prev/fs+.73),'Luna' if 'L' in k or k=='gano' else 'Toño',txt))
    fx=np.zeros((N,2),np.float32)
    for name,times in sfx[titulo].items():
        x=stem(name);x=x/np.max(np.abs(x))*(.139 if name=='soft-whoosh' else .225)
        for t in times:
            i=ix(t);fx[i:i+len(x)]+=x[:N-i]
    # Variar las respuestas de acordeón cada 12 compases y conservar el cierre en do.
    melodia=stem('diciembre')[:ix(28.8)]
    pista=np.tile(melodia,(1+N//len(melodia),1))[:N].copy()
    if titulo=='Final':
        for start in (28.8,86.4):pista[ix(start):ix(start+28.8)]=melodia[:,::-1]
        pista[ix(115.2):]=0
        pista[ix(115):ix(115.63)]+=stem('mesa-sonido')[ix(.14):ix(.77)]*.53
        pista[ix(52.48):ix(53.03)]*=.20
    elif titulo=='Vertical':pista[-ix(28.8):]=melodia
    elif titulo=='Anuncio':pista[ix(28.8):]=0
    else:pista[ix(9.6):]=np.concatenate([melodia[ix(24):],np.zeros((ix(.6),2))])
    pista*=np.minimum(1,np.arange(N)[::-1]/ix(.8))[:,None]
    rms=np.sqrt(np.mean(dialogo.reshape(-1,480)**2,axis=1))
    mask=gaussian_filter1d(maximum_filter1d(np.minimum(1,rms/.032),size=35),sigma=11)
    m=np.interp(np.arange(N)/480,np.arange(len(mask)),mask)[:,None]
    mix=dialogo[:,None]*1.33+pista*10**((-4.2-8.65*m)/20)+fx*10**((-2.9-3.15*m)/20)
    save(root/(titulo+'.wav'),.965*np.sign(mix)*(np.minimum(abs(mix),.61)+.211*np.tanh(np.maximum(abs(mix)-.61,0)/.211)))
    save(root/(titulo+'-voz.wav'),dialogo)
    save(root/(titulo+'-base.wav'),pista)
    save(root/(titulo+'-efectos.wav'),fx)
    return captions
allc={k:preparar(k,*v) for k,v in cortes.items()}
(root/'subtitulos.json').write_text(json.dumps(allc,ensure_ascii=False,indent=2))
