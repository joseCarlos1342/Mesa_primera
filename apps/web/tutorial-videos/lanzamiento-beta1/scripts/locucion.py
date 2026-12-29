"""Mezcla local de las voces aprobadas. Conserva el montaje instrumental y sus fuentes."""
import subprocess
from pathlib import Path
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt
from scipy.ndimage import maximum_filter1d, gaussian_filter1d

raiz = Path(__file__).resolve().parents[1]
ffmpeg = raiz.parent / 'node_modules/ffmpeg-static/ffmpeg'
salida = raiz / 'entrega/Entrada-Navidad-Juan-Lina.mp4'
if salida.exists():
    raise FileExistsError('Conserve el corte anterior y use otro nombre de salida.')
fs = 48000
muestras = fs * 29
def indice(t):
    return round(t*fs)

def voz(nombre):
    audio = subprocess.check_output([
        ffmpeg, '-v', 'error', '-i', raiz / f'voces/{nombre}.mp3',
        '-ac', '1', '-ar', str(fs), '-f', 'f32le', '-'
    ])
    return sosfilt(butter(2, 75, btype='highpass', fs=fs, output='sos'), np.frombuffer(audio, '<f4'))

def pista(nombre):
    frecuencia, audio = wavfile.read(raiz / f'assets/{nombre}.wav')
    assert frecuencia == fs and audio.shape == (muestras,2)
    return audio / 32768.

juan, lina = voz('Juan1'), voz('Lina1')
# Cortes en silencios de la toma. Se conserva la velocidad y el tono originales.
# Cada fila indica intérprete, inicio y final en la toma, posición en el video y ajuste en dB.
frases = [
    (lina, 0, 1.34, .34, .2),
    (juan, 0, 2.26, 2.18, 0),
    (juan, 2.31, 4.61, 4.96, .25),
    (juan, 4.67, 6.64, 8.06, 0),
    (lina, 1.36, 2.62, 10.96, .3),
    (juan, 6.69, 8.54, 12.46, .35),
    (juan, 8.57, 10.29, 14.58, .35),
    (juan, 10.31, 11.88, 17.04, -.5),
    (lina, 2.65, 5.60, 18.84, 0),
    (juan, 11.90, 14.47, 22.01, 0),
    (juan, 14.48, 17.76, 24.83, 0),
]
dialogo = np.zeros(muestras)
anterior = 0
for pista_voz, a, b, lugar, db in frases:
    segmento = pista_voz[indice(a):indice(b)].copy()
    transicion = np.sin(np.linspace(0,np.pi/2,indice(.006)))**2
    segmento[:len(transicion)] *= transicion
    segmento[-len(transicion):] *= transicion[::-1]
    inicio = indice(lugar)
    final = inicio + len(segmento)
    assert anterior <= inicio and final <= muestras
    dialogo[inicio:final] = segmento * 10**(db/20)
    anterior = final

# Envolvente de voz cada 10 ms. Anticipar las consonantes y dejar respirar la música entre preguntas.
rms = np.sqrt(np.mean(dialogo.reshape(-1,480)**2, axis=1))
mascara = maximum_filter1d(np.clip(rms/.035,0,1), size=35)
envolvente = gaussian_filter1d(mascara,sigma=11)
curva = np.interp(np.arange(muestras)/480, np.arange(len(envolvente)), envolvente)
musica = pista('diciembre') * (10**((-4.2-8.5*curva)/20))[:,None]
efectos = pista('mesa-sonido') * (10**((-2.5-3.2*curva)/20))[:,None]
def limitar(x):
    # Rodilla suave únicamente para transitorios por encima de -4 dB.
    return np.sign(x)*(np.minimum(np.abs(x),.63) + .238*np.tanh(np.maximum(np.abs(x)-.63,0)/.238))

def guardar(nombre, datos):
    ruta = raiz / 'voces' / nombre
    wavfile.write(ruta,fs,np.rint(datos*32767).astype(np.int16))
    return ruta

guardar('Dialogo-29s.wav',limitar(dialogo*1.35))
mezcla = guardar('Mezcla-29s.wav',limitar(dialogo[:,None]*1.35 + musica + efectos))
subprocess.run([
    ffmpeg, '-v','error','-n','-i',raiz/'entrega/Entrada-Navidad.mp4','-i',mezcla,
    '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','224k',
    '-movflags','+faststart','-t','29',salida
],check=True)
