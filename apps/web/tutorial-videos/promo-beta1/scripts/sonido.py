"""Mezcla local a 48 kHz. El modo de ensayo usa dos voces guía y no requiere conexión."""
import ctypes as c
import json
import subprocess
import sys
from pathlib import Path
import numpy as np
from scipy.io import wavfile

root=Path(__file__).resolve().parents[1]
assets=root/'assets'
ff=root.parent/'node_modules/ffmpeg-static/ffmpeg'
sr=48000
ensayo='--ensayo' in sys.argv
instrumental='--instrumental' in sys.argv
frases=json.loads((assets/'locuciones.json').read_text())
grabaciones={}

def leer(path):
    rate,data=wavfile.read(path)
    assert rate==sr
    return data.astype('float32')/32768

def grabar(path,mix):
    pico=np.max(np.abs(mix))
    wavfile.write(path,sr,(mix*min(.86/pico,1.25)*32767).astype('int16'))

if ensayo:
    # Síntesis síncrona en memoria. No se abre ningún dispositivo de audio.
    motor=c.CDLL('libespeak-ng.so.1')
    origen=motor.espeak_Initialize(2,0,None,0)
    audio=[]
    @c.CFUNCTYPE(c.c_int,c.c_void_p,c.c_int,c.c_void_p)
    def callback(ptr,n,events):
        if ptr and n: audio.append(c.string_at(ptr,2*n))
        return 0
    motor.espeak_SetSynthCallback(callback)

def procesar(f):
    if ensayo:
        audio.clear()
        assert motor.espeak_SetVoiceByName(b'es-419+m3' if f['voz']==1 else b'es-419+f3')==0
        motor.espeak_SetParameter(1,159 if f['id']!='31' else 137,0)
        motor.espeak_SetParameter(3,43 if f['voz']==1 else 55,0)
        texto=f['line'].replace('«','').replace('»','').replace('Quiubo','Quiúbo').encode()
        assert motor.espeak_Synth(texto,len(texto)+1,0,1,0,1,None,None)==0
        entrada=['-f','s16le','-ar',str(origen),'-ac','1','-i','pipe:0']
        muestras=b''.join(audio)
    else:
        path=next((root/'voces'/(f['id']+ext) for ext in ['.wav','.mp3','.m4a'] if (root/'voces'/(f['id']+ext)).is_file()),None)
        if not path: raise SystemExit('Falta la voz '+f['id']+' en voces/. Use --ensayo para revisar tiempos.')
        entrada=['-i',str(path)]
        muestras=None
    def ffvoz(entrada,data,filtro):
        pcm=subprocess.check_output([str(ff),'-loglevel','error',*entrada,'-af',filtro,'-f','f32le','-ar',str(sr),'-ac','1','pipe:1'],input=data)
        return np.frombuffer(pcm,dtype='float32').copy()
    signal=ffvoz(entrada,muestras,'highpass=f=85,lowpass=f=11000')
    activo=np.flatnonzero(np.abs(signal)>.004)
    if not len(activo):raise ValueError('Toma vacía '+f['id'])
    signal=signal[max(0,activo[0]-240):activo[-1]+480]
    limite=round((f['end']-f['start']-.06)*sr)
    ratio=max(.91,len(signal)/(limite*.98))
    signal=ffvoz(['-f','f32le','-ar',str(sr),'-ac','1','-i','pipe:0'],signal.tobytes(),
        'atempo='+str(round(ratio,4))+',acompressor=threshold=0.09:ratio=3:attack=6:release=100')
    if len(signal)>limite+sr*.055:raise ValueError('Duración excesiva '+f['id'])
    signal[:180]*=np.linspace(0,1,180)
    signal[-180:]*=np.linspace(1,0,180)
    return signal*min(.7/max(abs(signal)),.105/np.sqrt(np.mean(signal**2)))

if not instrumental:
    for frase in frases:grabaciones[frase['id']]=procesar(frase)

# Los toques siguen los anillos de la composición. El barajado enlaza los dos extremos.
efectos={'card-fan':[.08,48.96,57.99,111,119.12],
         'ui-tap':[28.95,31.02,36,44.89,46.54,48.57,51.8,76.26,81.55,86.48,92.58,102.44,106.5],
         'card-deal':[.32,.49,49.2,49.53,54.03,54.27,55.92,57.09,111.27,111.56],
         'chip-tap':[5.61,14.41,14.58,14.79,26.1,33.41,52.2,53.05,67.36,69.76],
         'confirm-warm':[14.25,31.52,58.08,70.04,106.96,115.35],
         'soft-whoosh':[6.79,21.62,38.81,46.75,59,72.72,81.8,110.85]}
base=leer(assets/'musica.wav')
for name,tiempos in efectos.items():
    data=leer(assets/(name+'.wav'))
    for t in tiempos:
        i=round(t*sr)
        base[i:i+len(data)]+=data*(.21 if name in ['confirm-warm','ui-tap'] else .37)
for formato in ['16x9','9x16']:
    id='mesa-beta1-'+formato
    mezcla=base.copy()*(.86 if instrumental else .49)
    mezcla[93*sr:100*sr]*=.52
    pista=np.zeros(len(base),dtype='float32')
    for f in json.loads((assets/(id+'.json')).read_text()):
        if instrumental:break
        snd=grabaciones[f['id']]
        i=round(f['start']*sr)
        pista[i:i+len(snd)]=snd
    mezcla+=pista[:,None]
    mezcla[-2400:]*=np.linspace(1,0,2400)[:,None]
    grabar(assets/(id+('-ensayo' if ensayo else '')+'.wav'),mezcla)
