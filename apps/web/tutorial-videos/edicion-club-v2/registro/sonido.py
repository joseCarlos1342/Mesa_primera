"""Segundo bloque. Mezcla offline a 48 kHz, con la instrumentación de la entrada."""
from pathlib import Path
from subprocess import check_output
import numpy as np
from scipy.signal import butter, sosfilt, resample_poly
from scipy.io import wavfile
from scipy.ndimage import maximum_filter1d, gaussian_filter1d

path = Path(__file__).resolve().parent
assets = path.parent/'assets'
ffmpeg = path.parents[1]/'node_modules/ffmpeg-static/ffmpeg'
fs=48000
def ix(s): return round(s*fs)
N=ix(37)
def leer(actor):
    raw = check_output([ffmpeg,'-v','error','-i',path/'voces'/(actor+'.mp3'),'-ac','1','-ar',str(fs),'-f','f32le','-'])
    return sosfilt(butter(2,75,fs=fs,btype='highpass',output='sos'),np.frombuffer(raw,'<f4'))
def wav(nombre):
    rate,a=wavfile.read(assets/(nombre+'.wav'))
    a=a.astype(float)
    if rate!=fs:a=resample_poly(a,fs,rate,axis=0)
    if a.ndim==1:a=a[:,None]
    return a/32768
def guardar(nombre,x):
    a=np.abs(x)
    l=np.sign(x)*(np.minimum(a,.63)+.213*np.tanh(np.maximum(a-.63,0)/.213))
    wavfile.write(path/(nombre+'.wav'),fs,np.int16(np.rint(32767*l)))
j,l=leer('Juan2'),leer('Lina1')
clips=path.parent/'voces'
def nueva(nombre):
    raw=check_output([ffmpeg,'-v','error','-i',clips/(nombre+'.mp3'),'-ac','1','-ar',str(fs),'-f','f32le','-'])
    return sosfilt(butter(2,75,fs=fs,btype='highpass',output='sos'),np.frombuffer(raw,'<f4'))
dialogo=np.zeros(N)
prev=0
for toma,a,b,t in [
 (j,0,2.64,.18), (j,2.69,4.36,3.91), (j,4.38,6.14,6.18),
 (j,6.16,7.13,8.69), (nueva('Lina1'),0,2.30,10.90),
 (nueva('Juan1'),0,3.59,13.32), (j,8.34,11.18,17.25), (j,11.19,13.77,20.12),
 (l,3.72,5.92,23.13), (j,13.78,18.15,26.04), (j,18.18,23.04,30.95)]:
    part=toma[ix(a):ix(b)].copy()
    f=np.sin(np.linspace(0,np.pi/2,ix(.005)))**2
    part[:len(f)]*=f;part[-len(f):]*=f[::-1]
    assert ix(t)>=prev
    prev=ix(t)+len(part)
    dialogo[ix(t):prev]=part
# Doce compases completos y repetición de la cadencia final.
base=wav('diciembre')
musica=np.concatenate([base[:ix(28.8)],base[ix(19.2):ix(27.4)]])
musica*=np.minimum(1,np.arange(N)[::-1]/ix(.65))[:,None]
sonidos=np.zeros((N,2))
def fx(t,nivel,nombre='ui-tap'):
    a=wav(nombre)
    s=ix(t); m=min(len(a),N-s)
    sonidos[s:s+m]+=a[:m]*nivel/np.max(np.abs(a))
for t in [2.61,4.21,6.49,8.82,11.94,15.4,19.27,21.92,25.01,30.16,35.57]:fx(t,.25)
for start,end,count in [(4.5,5.53,9),(6.74,7.82,9),(9.1,10.18,10),(27.12,28.45,6),(31.57,32.75,6),(33.1,34.04,6)]:
    for t in np.linspace(start,end,count):fx(t,.052)
for t in (2.79,10.63,25.36,30.5,35.84):fx(t,.115,'soft-whoosh')
for t in (15.65,22.46,35.97):fx(t,.158,'confirm-warm')
for t,fr in [(25.88,988),(26.04,1318.5)]:
    u=np.arange(ix(.54))/fs
    tono=(np.sin(2*np.pi*fr*u)+.15*np.sin(4*np.pi*fr*u))*(1-np.exp(-490*u))*np.exp(-9*u)
    sonidos[ix(t):ix(t)+len(u)]+=.092*tono[:,None]
rms=np.sqrt(np.mean(dialogo.reshape(-1,480)**2,axis=1))
act=gaussian_filter1d(maximum_filter1d(np.minimum(1,rms/.035),size=35),sigma=11)
nivel=np.interp(np.arange(N)/480,np.arange(len(act)),act)[:,None]
mezcla=dialogo[:,None]*1.35+musica*10**((-4.2-8.5*nivel)/20)+sonidos*10**((-2.5-3.2*nivel)/20)
guardar('dialogo',dialogo*1.35)
guardar('efectos',sonidos)
guardar('musica',musica)
guardar('mezcla',mezcla)
