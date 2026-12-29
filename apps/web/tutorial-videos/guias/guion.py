"""Monta las locuciones locales y los toques. No llama a servicios externos."""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

SALIDA = Path('trabajo')
F = 48000
FPS = 24


def reloj(segundos):
    ms = round(segundos * 1000)
    return f'00:{ms // 60000:02}:{ms // 1000 % 60:02}.{ms % 1000:03}'


def leer(ruta):
    tasa, datos = wavfile.read(ruta)
    entrada = datos.astype(float)
    if datos.dtype.kind == 'i':
        entrada /= 2 ** (datos.dtype.itemsize * 8 - 1)
    if entrada.ndim == 2:
        entrada = entrada.mean(axis=1)
    return resample_poly(entrada, F, tasa)


def montar(nombre, guion, toque):
    escenas, audio = [], []
    cuadros = paso = 0
    titulo = ''
    vtt = 'WEBVTT\n'
    for indice, fila in enumerate(guion, 1):
        if fila['paso']:
            titulo = fila['paso']
            paso += 1
        clip = leer(Path('voces') / (fila['toma'] + '.wav'))
        largo = round(max(1.9, len(clip) / F + .26 + fila['pausa']) * FPS)
        muestra = np.zeros(largo * F // FPS)
        comienzo = round(.21 * F)
        muestra[comienzo:comienzo + len(clip)] = clip
        tiempo = None
        if fila['toque']:
            tiempo = largo / FPS - .45
            pos = round(tiempo * F)
            senal = toque[:len(muestra) - pos]
            muestra[pos:pos + len(senal)] += senal
        inicio = cuadros / FPS
        cuadros += largo
        fin = cuadros / FPS
        frase = fila.get('subtitulo', fila['locucion'])
        vtt += f'\n{paso}.{indice}\n{reloj(inicio)} --> {reloj(fin)}\n{frase}\n'
        escenas.append(dict(titulo=titulo, paso=paso, inicio=inicio, fin=fin, imagen=fila['imagen'],
                            foco=fila['foco'], desp=fila['desplazar'], toque=tiempo, frase=frase))
        audio.append(muestra)
    mezcla = np.concatenate(audio)
    nivel = np.abs(mezcla)
    mezcla = np.sign(mezcla) * (np.minimum(nivel, .58) + .22 * np.tanh(np.maximum(0, nivel - .58) / .22))
    wavfile.write(SALIDA / (nombre + '.wav'), F, np.int16(mezcla * 32767))
    (SALIDA / (nombre + '.json')).write_text(json.dumps(escenas, ensure_ascii=False, indent=2))
    (SALIDA / (nombre + '.vtt')).write_text(vtt)
    print(nombre, reloj(cuadros / FPS), paso, 'pasos')


if __name__ == '__main__':
    guias = json.loads(Path('dialogos.json').read_text())
    efecto = leer(SALIDA / 'recursos/assets/ui-tap.wav')
    efecto *= .061 / np.max(np.abs(efecto))
    for clave in sys.argv[1:] or guias:
        montar(clave, guias[clave], efecto)
