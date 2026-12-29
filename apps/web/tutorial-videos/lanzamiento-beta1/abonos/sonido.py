"""Bienvenida y recarga. Mezcla offline a 48 kHz, con la instrumentación de la entrada."""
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
j,l=leer('Juan1'),leer('Lina1')
dialogo=np.zeros(N)
prev=0
for toma,a,b,t in [
 (l,0,4.55,.37), (j,0,1.42,5.82), (j,1.45,4.32,7.84),
 (j,4.35,7.86,11.92), (l,4.56,10.29,15.96), (j,7.87,13,21.83),
 (l,10.31,14,27.04), (j,13.01,15.75,31.28), (j,15.76,17.60,34.58)]:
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
for t in [12.98,14.24,15.52,17.07,19.24,23.85,30.68]:fx(t,.295)
for t in [5.73,11.57,15.72,17.16,19.32,30.78]:fx(t,.138,'soft-whoosh')
for start in (.93,23.99,27.82):
    for i in range(7):
        fx(start+.105*i,.215-.013*i,'chip-tap')
fx(2.57,.22,'confirm-warm')
fx(24.3,.24,'confirm-warm')
for t,fr in [(2.57,784),(2.75,1046.5),(24.27,659.25),(24.42,784),(24.58,1046.5),(28.74,1046.5),(28.87,1318.5)]:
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
