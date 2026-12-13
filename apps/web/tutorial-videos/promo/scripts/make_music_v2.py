# Compositor musical y de efectos de sonido orgánicos (determinista) para Mesa de Primera V2.
# Inspiración: club tradicional huilense contemporáneo (guitarra/tiple acústico Karplus-Strong,
# bajo cálido, teclado eléctrico suave, percusión latina moderada y reverberación de sala).
# Genera pistas a medida para 16:9 (92 s), 9:16 (56 s) y los Shorts (24, 26 y 28 s), más SFX de cartas/fichas.
# Uso: python3 promo/scripts/make_music_v2.py

import os
import wave
import numpy as np
from scipy.signal import butter, lfilter

SR = 48000
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MUSIC_DIR = os.path.join(BASE_DIR, "music")
SFX_DIR = os.path.join(BASE_DIR, "media", "sfx")


def lowpass(sig, cutoff, order=2):
    b, a = butter(order, min(cutoff / (SR * 0.5), 0.95), btype="low")
    return lfilter(b, a, sig)


def highpass(sig, cutoff, order=2):
    b, a = butter(order, max(cutoff / (SR * 0.5), 0.001), btype="high")
    return lfilter(b, a, sig)


def bandpass(sig, lo, hi, order=2):
    b, a = butter(order, [lo / (SR * 0.5), min(hi / (SR * 0.5), 0.95)], btype="band")
    return lfilter(b, a, sig)


def karplus_strong(freq, dur, rng, brightness=0.55, decay=0.996):
    """Cuerda pulsada estilo guitarra/tiple acústico."""
    n = int(dur * SR)
    period = max(2, int(round(SR / freq)))
    # Excitación cálida (ruido suavizado)
    burst = rng.standard_normal(period)
    burst = lowpass(burst, 1200 + 2600 * brightness, order=2)
    burst -= np.mean(burst)
    out = np.zeros(n)
    buf = burst.copy()
    idx = 0
    for i in range(n):
        out[i] = buf[idx]
        nxt = (idx + 1) % period
        buf[idx] = decay * (0.5 * (buf[idx] + buf[nxt]))
        idx = nxt
    # Suavizar ataque y cola
    t = np.arange(n) / SR
    att = np.clip(t / 0.006, 0.0, 1.0)
    rel = np.clip((dur - t) / 0.08, 0.0, 1.0)
    return lowpass(out * att * rel, 4200, order=2)


def warm_bass(freq, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    sig = (
        1.00 * np.sin(2 * np.pi * freq * t)
        + 0.42 * np.sin(2 * np.pi * freq * 2 * t)
        + 0.16 * np.sin(2 * np.pi * freq * 3 * t)
    )
    env = np.clip(t / 0.015, 0.0, 1.0) * np.exp(-t * 2.1) * np.clip((dur - t) / 0.05, 0.0, 1.0)
    return lowpass(sig * env, 460, order=2) * 0.65


def rhodes_chord(freqs, dur, gain=0.14):
    n = int(dur * SR)
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for k, f in enumerate(freqs):
        detune = 1.0 + (k - 1) * 0.0008
        sig += (
            0.75 * np.sin(2 * np.pi * f * detune * t)
            + 0.22 * np.sin(2 * np.pi * f * 2 * detune * t) * np.exp(-t * 1.6)
            + 0.08 * np.sin(2 * np.pi * f * 3 * t) * np.exp(-t * 4.5)
        )
    trem = 1.0 + 0.06 * np.sin(2 * np.pi * 2.2 * t)
    env = np.clip(t / 0.18, 0.0, 1.0) * np.exp(-t * 0.32) * np.clip((dur - t) / 0.25, 0.0, 1.0)
    return lowpass(sig * trem * env, 2400, order=2) * gain


def soft_kick():
    n = int(0.26 * SR)
    t = np.arange(n) / SR
    freq = 46.0 + 72.0 * np.exp(-t * 28.0)
    sig = np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.exp(-t * 10.5)
    return lowpass(sig, 220, order=2) * 0.85


def conga_hit(freq=195.0, bend=28.0):
    n = int(0.22 * SR)
    t = np.arange(n) / SR
    f = freq + bend * np.exp(-t * 22.0)
    sig = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 14.0)
    return lowpass(sig, 950, order=2) * 0.55


def shaker_hit(rng):
    n = int(0.08 * SR)
    t = np.arange(n) / SR
    noise = bandpass(rng.standard_normal(n), 3200, 8200, order=2)
    env = np.clip(t / 0.008, 0.0, 1.0) * np.exp(-t * 42.0)
    return noise * env * 0.28


def wood_clave():
    n = int(0.065 * SR)
    t = np.arange(n) / SR
    sig = np.sin(2 * np.pi * 1180 * t) + 0.35 * np.sin(2 * np.pi * 2420 * t)
    return sig * np.exp(-t * 62.0) * 0.22


def add_room_reverb(stereo, wet=0.14):
    """Reverberación sutil multi-tap de sala de madera cálida."""
    taps = [(0.023, 0.38, 0.26), (0.041, 0.25, 0.34), (0.067, 0.20, 0.18), (0.098, 0.14, 0.16)]
    rev = np.zeros_like(stereo)
    for delay_s, gL, gR in taps:
        d = int(delay_s * SR)
        if d < len(stereo):
            rev[d:, 0] += stereo[:-d, 0] * gL + stereo[:-d, 1] * (gR * 0.35)
            rev[d:, 1] += stereo[:-d, 1] * gR + stereo[:-d, 0] * (gL * 0.35)
    rev[:, 0] = lowpass(rev[:, 0], 2600, order=2)
    rev[:, 1] = lowpass(rev[:, 1], 2600, order=2)
    return stereo * (1.0 - wet) + rev * wet


def place(mix, sig, start_s, gain=1.0, pan=0.0):
    i0 = int(start_s * SR)
    if i0 >= len(mix) or i0 < 0:
        return
    seg = sig[: len(mix) - i0]
    left = gain * (1.0 - max(pan, 0.0))
    right = gain * (1.0 + min(pan, 0.0))
    mix[i0 : i0 + len(seg), 0] += seg * left
    mix[i0 : i0 + len(seg), 1] += seg * right


def write_wav(path, stereo, target_peak=0.74):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    peak = float(np.max(np.abs(stereo))) or 1.0
    norm = np.tanh((stereo / peak) * 1.15) * (target_peak / np.tanh(1.15))
    pcm = (np.clip(norm, -0.99, 0.99) * 32767).astype(np.int16)
    with wave.open(path, "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes(pcm.tobytes())
    print(f"✔ {os.path.relpath(path, BASE_DIR)} ({len(stereo)/SR:.2f}s, peak={peak:.2f})")


def build_music_track(filename, duration_s, sections, seed=42, bpm=92.0):
    """
    sections: lista de (start_s, end_s, groove_level, guitar_level, pad_level)
    Progresión cálida en Re menor (Dm7 -> Bbmaj7 -> Gm7 -> A7sus4/A7).
    """
    rng = np.random.default_rng(seed)
    n = int(duration_s * SR)
    mix = np.zeros((n, 2))
    beat = 60.0 / bpm
    bar = beat * 4.0

    # Notas en Hz: Dm7, Bbmaj7, Gm7, A7
    chords = [
        (73.42, [293.66, 349.23, 440.00, 523.25]),  # Dm7
        (58.27, [233.08, 293.66, 349.23, 440.00]),  # Bbmaj7
        (98.00, [196.00, 293.66, 349.23, 466.16]),  # Gm7
        (110.00, [220.00, 277.18, 329.63, 392.00]), # A7
    ]

    def section_levels(t_s):
        for s0, s1, g_lvl, gt_lvl, p_lvl in sections:
            if s0 <= t_s < s1:
                return g_lvl, gt_lvl, p_lvl
        return 0.25, 0.35, 0.35

    # Recorrer compás por compás
    t_bar = 0.0
    bar_idx = 0
    while t_bar < duration_s - 0.15:
        root, notes = chords[bar_idx % len(chords)]
        g_lvl, gt_lvl, p_lvl = section_levels(t_bar)
        seg_dur = min(bar, duration_s - t_bar)

        # Pad / Rhodes suave
        if p_lvl > 0:
            place(mix, rhodes_chord(notes, seg_dur + 0.35, gain=0.14 * p_lvl), t_bar, 1.0, 0.0)

        # Bajo cálido con síncopa latina suave (pulso 1 y 3.5)
        if g_lvl > 0.15:
            place(mix, warm_bass(root, min(beat * 2.2, seg_dur)), t_bar, 0.52 * max(0.55, g_lvl), 0.0)
            if t_bar + beat * 2.5 < duration_s - 0.25:
                place(mix, warm_bass(root * 1.5 if bar_idx % 2 == 0 else root, beat * 1.4), t_bar + beat * 2.5, 0.38 * g_lvl, 0.0)

        # Arpegio de guitarra/tiple acústico (sabor andino/latino sutil)
        if gt_lvl > 0:
            pattern = [0, 2, 1, 3, 2, 1, 3, 2]
            for step, n_idx in enumerate(pattern):
                t_note = t_bar + step * (beat * 0.5)
                if t_note >= duration_s - 0.25:
                    break
                freq = notes[n_idx]
                if step in (3, 7):
                    freq *= 1.0
                pan = -0.22 if step % 2 == 0 else 0.22
                str_sig = karplus_strong(freq, min(1.05, duration_s - t_note), rng, brightness=0.45 + 0.15 * gt_lvl)
                place(mix, str_sig, t_note, 0.22 * gt_lvl * (1.0 if step % 2 == 0 else 0.78), pan)

        # Percusión latina discreta (16 pasos por compás)
        if g_lvl > 0.05:
            for step in range(16):
                t_step = t_bar + step * (beat * 0.25)
                if t_step >= duration_s - 0.5:
                    break
                if step in (0, 8):
                    place(mix, soft_kick(), t_step, 0.58 * g_lvl, 0.0)
                if step in (4, 12):
                    place(mix, conga_hit(185.0), t_step, 0.36 * g_lvl, -0.24)
                if step in (6, 14):
                    place(mix, conga_hit(242.0), t_step, 0.30 * g_lvl, 0.24)
                if step % 2 == 0:
                    accent = 1.0 if step % 4 == 2 else 0.55
                    place(mix, shaker_hit(rng), t_step, 0.30 * g_lvl * accent, 0.28)
                if step in (10,):
                    place(mix, wood_clave(), t_step, 0.24 * g_lvl, -0.15)

        t_bar += bar
        bar_idx += 1

    # Acorde final acústico resonante
    if duration_s > 6:
        t_end = max(0.0, duration_s - 2.4)
        for k, f in enumerate([293.66, 349.23, 440.00, 587.33]):
            place(mix, karplus_strong(f, min(2.3, duration_s - t_end), rng, brightness=0.42, decay=0.9975), t_end + k * 0.045, 0.22, (k - 1.5) * 0.15)

    # Mezcla con sala cálida y fundidos limpios
    mix = add_room_reverb(mix, wet=0.14)
    t = np.arange(n) / SR
    fade_in = np.clip(t / 0.45, 0.0, 1.0)[:, None]
    fade_out = np.clip((duration_s - t) / 1.8, 0.0, 1.0)[:, None]
    mix = mix * fade_in * fade_out
    write_wav(os.path.join(MUSIC_DIR, filename), mix, target_peak=0.72)


def build_sfx():
    """Efectos de sonido orgánicos: cartas, fichas de madera, toques suaves, confirmación."""
    rng = np.random.default_rng(104)

    # 1. card-deal.wav: reparto suave de carta sobre tapete
    n = int(0.32 * SR)
    t = np.arange(n) / SR
    swish = bandpass(rng.standard_normal(n), 900, 4800, order=2) * np.exp(-((t - 0.055) / 0.032) ** 2)
    snap = bandpass(rng.standard_normal(n), 1800, 6500, order=2) * np.exp(-t * 55.0) * 0.45
    felt = lowpass(rng.standard_normal(n), 380, order=2) * np.exp(-((t - 0.11) / 0.022) ** 2) * 0.55
    sig = swish * 0.8 + snap + felt
    write_wav(os.path.join(SFX_DIR, "card-deal.wav"), np.column_stack([sig, sig * 0.96]), target_peak=0.70)

    # 2. card-fan.wav: abanico elegante de 4 cartas en apertura/cierre
    n = int(0.85 * SR)
    fan = np.zeros((n, 2))
    for k in range(4):
        st = 0.06 + k * 0.11
        sub_n = int(0.24 * SR)
        tt = np.arange(sub_n) / SR
        c = bandpass(rng.standard_normal(sub_n), 1100 + k * 140, 5200, order=2) * np.exp(-((tt - 0.04) / 0.025) ** 2)
        place(fan, c, st, 0.65, -0.3 + k * 0.2)
    write_wav(os.path.join(SFX_DIR, "card-fan.wav"), add_room_reverb(fan, 0.15), target_peak=0.68)

    # 3. chip-tap.wav: ficha/madera sobria (sin sonido de casino estridente)
    n = int(0.22 * SR)
    t = np.arange(n) / SR
    body = (
        np.sin(2 * np.pi * 640 * t) * np.exp(-t * 36.0)
        + 0.45 * np.sin(2 * np.pi * 1580 * t) * np.exp(-t * 58.0)
        + 0.25 * bandpass(rng.standard_normal(n), 2200, 5500, order=2) * np.exp(-t * 90.0)
    )
    write_wav(os.path.join(SFX_DIR, "chip-tap.wav"), np.column_stack([body, body]), target_peak=0.68)

    # 4. ui-tap.wav: toque táctil suave
    n = int(0.14 * SR)
    t = np.arange(n) / SR
    tap = np.sin(2 * np.pi * 520 * np.exp(-t * 14.0) * t) * np.exp(-t * 48.0)
    write_wav(os.path.join(SFX_DIR, "ui-tap.wav"), np.column_stack([tap, tap]), target_peak=0.62)

    # 5. confirm-warm.wav: acorde acústico cálido de cierre de mano/confirmación (sin jackpot)
    n = int(1.4 * SR)
    conf = np.zeros((n, 2))
    for k, freq in enumerate([293.66, 440.00, 587.33]):
        s = karplus_strong(freq, 1.25 - k * 0.08, rng, brightness=0.5, decay=0.997)
        place(conf, s, k * 0.075, 0.45, -0.2 + k * 0.2)
    write_wav(os.path.join(SFX_DIR, "confirm-warm.wav"), add_room_reverb(conf, 0.2), target_peak=0.68)

    # 6. soft-whoosh.wav: transición aireada muy discreta
    n = int(0.55 * SR)
    t = np.arange(n) / SR
    noise = bandpass(rng.standard_normal(n), 240, 1400, order=2)
    env = np.sin(np.pi * t / 0.55) ** 1.8
    w = noise * env
    write_wav(os.path.join(SFX_DIR, "soft-whoosh.wav"), np.column_stack([w, w * 0.95]), target_peak=0.55)


if __name__ == "__main__":
    # 1. Master 16:9 (92 s)
    build_music_track(
        "mesa-promo-16x9.wav",
        92.0,
        sections=[
            (0.0, 6.0, 0.0, 0.65, 0.65),    # Apertura acústica cálida
            (6.0, 16.0, 0.42, 0.60, 0.55),  # Ingreso y saldo
            (16.0, 28.0, 0.50, 0.58, 0.52), # Recarga Nequi
            (28.0, 38.0, 0.62, 0.68, 0.55), # Mesas disponibles
            (38.0, 46.0, 0.72, 0.76, 0.58), # Inicio de partida
            (46.0, 67.0, 0.85, 0.84, 0.62), # Pique, 4 cartas, Bajada y Guerra
            (67.0, 75.0, 0.68, 0.78, 0.70), # Resultado / Cartas sobre la mesa
            (75.0, 84.0, 0.45, 0.60, 0.58), # Movimientos y Retiros
            (84.0, 92.0, 0.22, 0.68, 0.66), # Tutoriales y cierre
        ],
        seed=42,
        bpm=92.0,
    )

    # 2. Master 9:16 (56 s)
    build_music_track(
        "mesa-promo-9x16.wav",
        56.0,
        sections=[
            (0.0, 5.0, 0.0, 0.68, 0.62),    # Apertura
            (5.0, 18.0, 0.52, 0.64, 0.54),  # Ingreso y recarga
            (18.0, 24.0, 0.66, 0.72, 0.56), # Mesas
            (24.0, 41.0, 0.85, 0.84, 0.62), # Mano real
            (41.0, 48.0, 0.48, 0.62, 0.56), # Retiro
            (48.0, 56.0, 0.20, 0.68, 0.66), # Tutoriales y cierre
        ],
        seed=44,
        bpm=94.0,
    )

    # 3. Shorts (24 s, 26 s, 28 s)
    build_music_track(
        "short-24.wav",
        24.0,
        sections=[(0.0, 3.5, 0.25, 0.72, 0.60), (3.5, 19.5, 0.80, 0.82, 0.58), (19.5, 24.0, 0.25, 0.68, 0.65)],
        seed=51,
        bpm=96.0,
    )
    build_music_track(
        "short-26.wav",
        26.0,
        sections=[(0.0, 3.5, 0.25, 0.68, 0.60), (3.5, 21.0, 0.62, 0.74, 0.58), (21.0, 26.0, 0.22, 0.65, 0.64)],
        seed=52,
        bpm=92.0,
    )
    build_music_track(
        "short-28.wav",
        28.0,
        sections=[(0.0, 3.5, 0.25, 0.72, 0.60), (3.5, 23.5, 0.86, 0.85, 0.60), (23.5, 28.0, 0.25, 0.68, 0.66)],
        seed=53,
        bpm=96.0,
    )

    build_sfx()
