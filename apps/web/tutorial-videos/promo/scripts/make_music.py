# Cama musical determinista de 48 s para el promo de Mesa Primera.
# Sabor club de cartas colombiano: percusión latina + bajo + pad en La menor.
# Uso: python3 scripts/make_music.py → music/mesa-promo.wav
import wave
import numpy as np

SR = 48000
DUR = 48.0
N = int(SR * DUR)
t = np.arange(N) / SR
BPM = 96.0
beat = 60.0 / BPM
rng = np.random.default_rng(4)  # determinista

mix = np.zeros((N, 2))

def place(signal, start, gain=1.0, pan=0.0):
    i0 = int(start * SR)
    if i0 >= N:
        return
    seg = signal[: N - i0]
    left, right = gain * (1 - max(pan, 0)), gain * (1 + min(pan, 0))
    mix[i0 : i0 + len(seg), 0] += seg * left
    mix[i0 : i0 + len(seg), 1] += seg * right

def env(n, attack=0.002, decay=8.0):
    tt = np.arange(n) / SR
    a = np.clip(tt / attack, 0, 1)
    return a * np.exp(-tt * decay)

def kick():
    n = int(0.30 * SR)
    tt = np.arange(n) / SR
    freq = 48 + 90 * np.exp(-tt * 26)
    sig = np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.exp(-tt * 9)
    return sig

def shaker():
    n = int(0.09 * SR)
    noise = rng.standard_normal(n)
    hp = np.diff(noise, prepend=0)  # paso alto crudo
    return hp * env(n, 0.001, 45)

def conga(freq=220):
    n = int(0.18 * SR)
    tt = np.arange(n) / SR
    return np.sin(2 * np.pi * freq * tt) * np.exp(-tt * 18)

def clave():
    n = int(0.06 * SR)
    tt = np.arange(n) / SR
    return np.sin(2 * np.pi * 950 * tt) * np.exp(-tt * 70)

def bass(freq, dur):
    n = int(dur * SR)
    tt = np.arange(n) / SR
    sig = sum(np.sin(2 * np.pi * freq * k * tt) / k for k in range(1, 5))
    sig *= np.exp(-tt * 2.2) * np.clip(tt / 0.01, 0, 1)
    return sig * 0.55

def pad(freqs, dur, gain=0.16):
    n = int(dur * SR)
    tt = np.arange(n) / SR
    sig = sum(
        np.sin(2 * np.pi * f * tt + d) + 0.35 * np.sin(2 * np.pi * f * 2.001 * tt)
        for f, d in freqs
    )
    trem = 1 + 0.12 * np.sin(2 * np.pi * 0.35 * tt)
    return sig * env(n, attack=0.8, decay=0.55) * trem * gain

def pluck(freq, dur=0.5):
    n = int(dur * SR)
    tt = np.arange(n) / SR
    sig = np.sin(2 * np.pi * freq * tt) + 0.4 * np.sin(2 * np.pi * freq * 2 * tt)
    return sig * np.exp(-tt * 9) * np.clip(tt / 0.004, 0, 1)

def riser(dur):
    n = int(dur * SR)
    tt = np.arange(n) / SR
    noise = rng.standard_normal(n)
    # sweep de brillo: mezcla de ruido filtrado con cada vez menos suavizado
    out = np.zeros(n)
    for k, cut in enumerate(np.linspace(40, 4, 8)):
        lo, hi = int(k * n / 8), int((k + 1) * n / 8)
        smooth = np.convolve(noise, np.ones(int(cut)) / cut, mode="same")
        out[lo:hi] = smooth[lo:hi]
    return out * (tt / dur) ** 2.4 * 0.5

def hit():
    n = int(0.6 * SR)
    tt = np.arange(n) / SR
    return (np.sin(2 * np.pi * 70 * tt) * np.exp(-tt * 6) + 0.4 * rng.standard_normal(n) * np.exp(-tt * 22)) * 0.6

# ── Estructura (segundos): intro 0-5 · lobby 5-11.5 · mesa 11.5-20
#    fases 20-33 · showdown 33-42 · cierre 42-48
A2, C3, E3, F2, G2, A3 = 110.0, 130.81, 164.81, 87.31, 98.0, 220.0
prog = [(A2, [A2, C3, E3]), (F2, [F2, A3, C3 * 2]), (130.81, [130.81, E3, A3]), (G2, [G2, 98.0 * 2, 246.94])]

# Pad continuo por secciones
for start, end, gain in [(0, 11.5, 0.10), (11.5, 33, 0.13), (33, 42, 0.15), (42, 48, 0.18)]:
    seg = end - start
    idx = int(start / 5) % 4
    root, chord = prog[idx]
    place(pad([(f, 0.3 * k) for k, f in enumerate(chord)], seg, gain), start)

# Patrón de percusión
def groove(start, end, intensity=1.0):
    b = start
    step = 0
    while b < end:
        if step % 4 == 0:
            place(kick(), b, 0.9 * intensity, 0.0)
        place(shaker(), b, 0.16 * intensity * (1.3 if step % 2 else 0.7), 0.25)
        if step % 8 == 4:
            place(conga(196), b, 0.5 * intensity, -0.2)
        if step % 8 == 6:
            place(conga(246), b, 0.42 * intensity, 0.2)
        if step % 16 == 10:
            place(clave(), b, 0.25 * intensity, -0.1)
        b += beat / 4
        step += 1

groove(5.0, 11.5, 0.45)
groove(11.5, 20.0, 0.7)
groove(20.0, 33.0, 0.95)
groove(33.0, 42.0, 0.85)
groove(42.0, 46.5, 0.5)

# Bajo: raíz por compás de 4 tiempos
for start, end in [(5, 11.5), (11.5, 20), (20, 33), (33, 42), (42, 46.5)]:
    b = start
    i = int(start / 5) % 4
    while b < end - 0.2:
        root, _ = prog[i % 4]
        place(bass(root, min(beat * 1.8, end - b)), b, 0.35, 0.0)
        b += beat * 2
        i += 1

# Melodía de pluck en las fases y el showdown
melody = [A3, E3 * 2, C3 * 4, A3 * 2, F2 * 4, A3, G2 * 2, 246.94]
for k, start in enumerate(np.arange(20.0, 41.0, beat)):
    place(pluck(melody[k % len(melody)], 0.45), start, 0.10, 0.15 if k % 2 else -0.15)

# Transiciones
place(riser(3.0), 2.0)
place(riser(2.5), 17.5)
place(riser(2.0), 31.0)
place(hit(), 33.0, 1.0)
place(hit(), 37.2, 0.9)
place(riser(1.2), 40.8)
place(hit(), 42.0, 0.7)

# Fade out final
fade = np.clip((DUR - t) / 1.6, 0, 1)[:, None]
mix *= fade
peak = np.max(np.abs(mix))
mix = mix / peak * 0.72
data = (mix * 32767).astype(np.int16)

import os
os.makedirs("music", exist_ok=True)
with wave.open("music/mesa-promo.wav", "wb") as f:
    f.setnchannels(2)
    f.setsampwidth(2)
    f.setframerate(SR)
    f.writeframes(data.tobytes())
print(f"OK music/mesa-promo.wav {DUR}s {SR}Hz estéreo pico={peak:.2f}")
