"""Composes the music of the film and writes audio/music.wav.

Everything is computed here: no samples, no recordings, no melody taken from elsewhere. D minor turning to F major,
120 beats a minute, so a beat is half a second and a bar two. The picture is cut to the same grid: the coin lands at 26,
the four spans lock at 32, 33, 34 and 35, the new coin rises at 36.5, the four checks tick at 39.5, 40, 40.5 and 41.
"""
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile
from scipy.ndimage import maximum_filter1d

ROOT = Path(__file__).resolve().parent.parent
RATE, BEAT, SECONDS = 48000, 0.5, 60.0
N, ROOM = int(SECONDS * RATE), int((SECONDS + 8) * RATE)
rng = np.random.default_rng(19480)
clock = np.arange(ROOM) / RATE

hz = lambda note: 440 * 2 ** ((note - 69) / 12)
curve = lambda *points: np.interp(clock, *zip(*points)).astype(np.float32)
seconds = lambda length: np.arange(int(length * RATE)) / RATE
bus = lambda: np.zeros((2, ROOM), np.float32)


def band(x, low=None, high=None, order=2):
    kind, edge = ("bandpass", [low, high]) if low and high else ("highpass", low) if low else ("lowpass", high)
    return signal.sosfilt(signal.butter(order, edge, kind, fs=RATE, output="sos"), x)


def put(target, at, sound, gain=1.0, pan=0.0):
    start = int(round(at * RATE))
    if start < 0:
        sound, start = sound[..., -start:], 0
    sound = np.atleast_2d(sound)[..., : ROOM - start]
    turn = (pan + 1) * np.pi / 4
    target[0, start:start + sound.shape[1]] += (sound[0] * gain * np.cos(turn) * 1.414).astype(np.float32)
    target[1, start:start + sound.shape[1]] += (sound[-1] * gain * np.sin(turn) * 1.414).astype(np.float32)


# ---------------------------------------------------------------- harmony: from, to, bass note, chord
D, Bb, F, C = (38, (62, 65, 69, 72, 76)), (34, (62, 65, 69, 70, 74)), (41, (60, 65, 67, 69, 72)), (36, (60, 64, 67, 69, 74))
Fa, G = (33, (60, 65, 67, 69, 72)), (43, (62, 65, 67, 70, 74))
SONG = [(0, 4, D), (4, 8, Bb), (8, 10, C), (10, 12, D), (12, 14, Bb), (14, 16, Fa), (16, 18, C), (18, 20, D), (20, 22, Bb), (22, 24, G), (24, 26, C),
        (26, 28, D), (28, 30, Bb), (30, 32, F), (32, 34, C), (34, 36, Bb), (36, 38, F), (38, 40, Bb), (40, 42, C), (42, 44, D), (44, 46, Bb), (46, 48, F), (48, 50, C), (50, 52, G), (52, 56, F), (56, 60, Bb), (60, 64, F)]
chord = lambda at: next(c for a, b, c in SONG if a <= at + 1e-6 < b)

# ---------------------------------------------------------------- instruments
tables = {}


def saw(note, length, cents=0.0, phase=0.0):
    """A saw wave without aliasing, from a table that holds only the harmonics that fit."""
    if note not in tables:
        spectrum, k = np.zeros(2049, complex), np.arange(1, min(2048, int(16000 / hz(note))) + 1)
        spectrum[k] = -0.5j / k * 4096 * 0.6
        tables[note] = np.fft.irfft(spectrum, 4096).astype(np.float32)
    place = (phase + hz(note + cents / 100) * seconds(length)) % 1 * 4096
    low = place.astype(np.int32) % 4096
    return tables[note][low] + (tables[note][(low + 1) % 4096] - tables[note][low]) * (place % 1).astype(np.float32)


plucks = {}


def pluck(note, bright=5.0, decay=3.0, length=1.2):
    key = (note, round(bright, 1), decay, length)
    if key not in plucks:
        t, sides = seconds(length), []
        for cents in (-4, 4):
            f, x = hz(note + cents / 100), 0
            for k in range(1, max(2, min(30, int(15000 / f)))):
                x = x + np.sin(2 * np.pi * k * f * t + k * k * 0.7) * np.exp(-k / bright) / k ** 0.45 * np.exp(-t * decay * (0.7 + 0.42 * k))
            sides.append(x)
        x = np.stack(sides) * np.minimum(1, t / 0.0015) * np.minimum(1, (length - t) / 0.05)
        plucks[key] = (x / np.abs(x).max()).astype(np.float32)
    return plucks[key]


def bell(note, length=2.8):
    t, f = seconds(length), hz(note)
    x = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t * d) for r, a, d in ((1, 1, 1.7), (2.0, 0.38, 2.8), (3.01, 0.17, 5), (5.4, 0.07, 9)))
    return (x * np.minimum(1, t / 0.003) * np.minimum(1, (length - t) / 0.2) * 0.6).astype(np.float32)


def kick(length=0.42, low=47.0, click=1.0):
    t = seconds(length)
    turn = 2 * np.pi * np.cumsum(low + 175 * np.exp(-t * 38) + 900 * np.exp(-t * 420) * click) / RATE
    x = np.sin(turn) * np.exp(-t * 8.5) + click * 0.18 * band(rng.standard_normal(len(t)), 2200, 9000) * np.exp(-t * 320)
    return np.tanh(1.9 * x * np.minimum(1, (length - t) / 0.05)).astype(np.float32)


def clap(length=0.5):
    t = seconds(length)
    burst = sum(np.where(t >= d, np.exp(-np.maximum(0, t - d) * r), 0) * g for d, r, g in ((0, 210, 0.7), (0.010, 210, 0.75), (0.021, 19, 1)))
    x = np.stack([band(rng.standard_normal(len(t)), 1000, 7500) * burst for _ in range(2)]) * 0.8
    return ((x + np.sin(2 * np.pi * 196 * t) * np.exp(-t * 30) * 0.3) * np.minimum(1, (length - t) / 0.1)).astype(np.float32)


def hat(length=0.05):
    t = seconds(length * 4)
    return (np.stack([band(rng.standard_normal(len(t)), 8200, 16500) * np.exp(-t / length * 2.2) for _ in range(2)]) * 0.5).astype(np.float32)


def shaker():
    t = seconds(0.11)
    return (np.stack([band(rng.standard_normal(len(t)), 5200, 12000) * np.sin(np.pi * np.minimum(1, t / 0.1)) ** 2 for _ in range(2)]) * 0.4).astype(np.float32)


def whoosh(length=1.6, peak=0.62):
    t, out = seconds(length), 0
    for i, (low, high) in enumerate(((180, 420), (420, 900), (900, 1900), (1900, 4000), (4000, 9000))):
        centre = length * (peak - 0.16 + 0.05 * i)
        shape = np.exp(-(((t - centre) / (length * np.where(t < centre, 0.17, 0.11))) ** 2)) * 0.62 ** i
        out = out + np.stack([band(rng.standard_normal(len(t)), low, high) * shape for _ in range(2)])
    return (out * np.minimum(1, (length - t) / 0.05)).astype(np.float32)


def riser(length, note=50):
    t = seconds(length)
    u, out = t / length, 0
    for i, (low, high) in enumerate(((250, 600), (600, 1300), (1300, 2800), (2800, 6000), (6000, 13000))):
        shape = np.exp(-(((u - (0.35 + 0.16 * i)) / 0.3) ** 2)) * 0.75 ** i
        out = out + np.stack([band(rng.standard_normal(len(t)), low, high) * shape for _ in range(2)])
    tone = 0
    for cents in (-9, 0, 9):
        turn = 2 * np.pi * np.cumsum(hz(note + cents / 100) * 2 ** (u ** 1.6)) / RATE
        tone = tone + sum(np.sin(k * turn) / k for k in range(1, 8))
    return ((out + 0.07 * tone) * u ** 2.1 * np.minimum(1, (length - t) / 0.012)).astype(np.float32)


def impact(note=26, length=3.4, weight=1.0):
    t = seconds(length)
    turn = 2 * np.pi * np.cumsum(hz(note) + 110 * np.exp(-t * 18)) / RATE
    deep = np.tanh(1.6 * np.sin(turn) * np.exp(-t * 1.5)) * weight
    dust = np.stack([band(rng.standard_normal(len(t)), 90, 1600) * np.exp(-t * 7) + 0.4 * band(rng.standard_normal(len(t)), 1600, 11000) * np.exp(-t * 3.6) for _ in range(2)])
    return ((deep + 0.8 * dust) * np.minimum(1, t / 0.002) * np.minimum(1, (length - t) / 0.4)).astype(np.float32)


# ---------------------------------------------------------------- parts
pads, sub, bass, arps, lead, drums, tops, effects = (bus() for _ in range(8))
beaten = []


def beat_kick(at, gain, click=1.0):
    put(drums, at, kick(click=click), gain)
    beaten.append((at, gain))


for start, end, (low, notes) in SONG:  # a wide pad
    length = min(end - start, 8) + 0.5
    t = seconds(length)
    shape = np.minimum(1, t / 0.12) * np.minimum(1, (length - t) / 0.5)
    for note in notes:
        for octave, gain in ((0, 0.062), (12, 0.022)):
            sound = np.stack([sum(saw(note + octave, length, side * c + d, rng.random()) for c, d in ((5, -2), (11, 1), (17, 3))) for side in (-1, 1)])
            put(pads, start - 0.02, sound * shape, gain)
    t = seconds(length)
    root = low if low >= 33 else low + 12
    shape = np.minimum(1, t / 0.02) * np.minimum(1, (length - t) / 0.5)
    put(sub, start, (np.sin(2 * np.pi * hz(root) * t) + 0.12 * np.sin(4 * np.pi * hz(root) * t)) * shape, 0.42)

# The bass talks between the kicks.
for start, end, gain, bright in ((10, 24, 0.34, 3.2), (24, 25, 0.24, 2.4), (26, 38, 0.52, 5.4), (38, 44, 0.2, 2.6), (44, 50, 0.5, 5.4), (52, 56, 0.36, 4.2)):
    for step in range(int((end - start) / 0.125)):
        at = start + step * 0.125
        k = step % 16
        if k not in (0, 3, 6, 10, 11, 14):
            continue
        low, _ = chord(at)
        note = (low if low >= 36 else low + 12) + (12 if k in (11,) else 7 if k == 14 else 0)
        put(bass, at, pluck(note, bright, 3.2, 0.5), gain * (1 if k in (0, 6, 10) else 0.7))

# Sixteenth notes that run through the chord.
RUN = [0, 2, 4, 1, 3, 5, 2, 4, 6, 3, 5, 2, 4, 1, 3, 5]
level = [(0.4, 0), (1, 0.05), (3.6, 0.13), (3.95, 0), (4, 0.12), (8, 0.14), (9.8, 0.24), (10, 0.2), (18, 0.22), (22, 0.26), (25.4, 0.36), (25.5, 0), (25.99, 0), (26, 0.32), (38, 0.32), (38.1, 0.12), (43.5, 0.2), (44, 0.32), (50, 0.32), (51.7, 0.44), (51.75, 0), (52, 0.22), (56, 0.17), (59, 0.03), (60, 0)]
for step in range(int(SECONDS / 0.125)):
    at = step * 0.125
    gain = np.interp(at, *zip(*level))
    if gain < 0.01:
        continue
    _, notes = chord(at)
    ladder = sorted({n + 12 for n in notes} | {n + 24 for n in notes[:3]})
    accent = 1 if step % 16 in (0, 3, 6, 10, 13) else 0.5
    bright = np.interp(at, [0, 4, 10, 25, 26, 38, 39, 44, 52, 60], [1.6, 2.4, 2.8, 6.0, 5.2, 5.0, 2.6, 5.2, 3.4, 1.8])
    put(arps, at, pluck(ladder[RUN[step % 16] % len(ladder)], bright, 5.5, 0.6), gain * accent, 0.5 * (-1) ** step)

# The tune: (bar second, beat offsets, notes). It answers itself in the second bar.
TUNE = {D: [(0, 81), (0.75, 77), (1.5, 76)], Bb: [(0, 77), (0.75, 74), (1.25, 76), (1.5, 77)], F: [(0, 81), (0.5, 79), (1.0, 77), (1.5, 72)], C: [(0, 79), (0.75, 76), (1.5, 74)], G: [(0, 77), (0.75, 74), (1.5, 70)], Fa: [(0, 77), (0.75, 76), (1.5, 72)]}
for start, end, gain in ((4, 8, 0.2), (18, 24, 0.15), (26, 36, 0.36), (36, 38, 0.44), (44, 50, 0.4), (52, 58, 0.3)):
    for a, _, c in SONG:
        for repeat in range(0, 4 if a in (4, 52, 56) else 2, 2):
            for offset, note in TUNE[c]:
                at = a + repeat + offset
                if start <= at < end:
                    put(lead, at, pluck(note, 4.6, 1.5, 2.2), gain, -0.12)
                    put(lead, at, bell(note + 12, 1.8), gain * 0.22, 0.25)

# Drums.
for beat in range(120):
    at = beat * BEAT
    if 10 <= at < 24:
        beat_kick(at, 0.62 if at < 18 else 0.7, 0.7)
    elif at in (24.0, 24.5, 25.0):
        beat_kick(at, 0.6, 0.5)
    elif 26 <= at < 37.9 or 44 <= at < 50:
        beat_kick(at, 0.95)
    elif 38 <= at < 44 and beat % 4 in (0, 3):
        beat_kick(at, 0.5, 0.3)
    elif 52 <= at < 57 and beat % 2 == 0:
        beat_kick(at, 0.62, 0.5)
    if beat % 2 == 1:
        gain = 0.2 if 14 <= at < 18 else 0.27 if 18 <= at < 24 else 0.44 if 26 <= at < 38 or 44 <= at < 50 else 0.16 if 41 <= at < 44 else 0.2 if 52 <= at < 57 else 0
        if gain:
            put(drums, at, clap(), gain)
for step in range(int(SECONDS / 0.125)):
    at = step * 0.125
    full = 26 <= at < 38 or 44 <= at < 50
    if 10 <= at < 24 or full or 41 <= at < 44 or 52 <= at < 57:
        swing = 0.012 if step % 2 else 0
        if step % 4 == 2:
            put(tops, at, hat(0.085 if full else 0.05), 0.4 if full else 0.24, 0.1)
        elif full or at >= 18:
            put(tops, at + swing, hat(0.03), (0.17 if full else 0.09) * rng.uniform(0.75, 1), 0.3 * (-1) ** step)
        if full or 14 <= at < 24:
            put(tops, at + swing, shaker(), 0.2 * (1 if step % 4 == 0 else 0.6), -0.3)
for start, end in ((25.0, 25.5), (51.0, 51.75), (43.5, 44.0), (9.5, 10.0)):  # rolls before something new
    n = int((end - start) / 0.0625)
    for i in range(n):
        put(drums, start + i * 0.0625, clap(0.2), 0.07 + 0.2 * (i / n) ** 1.4, 0.25 * (-1) ** i)

# What belongs to the picture, always in the key of the moment.
for end, length, gain in ((4.0, 1.7, 0.42), (10.0, 1.9, 0.34), (18.0, 1.0, 0.14), (25.5, 3.4, 0.62), (32.0, 1.0, 0.2), (38.0, 1.0, 0.2), (44.0, 1.8, 0.32), (51.75, 2.0, 0.6)):
    put(effects, end - length, riser(length), gain)
for at, gain, weight in ((4.0, 0.72, 1.0), (10.0, 0.34, 0.6), (26.0, 0.95, 1.1), (36.5, 0.42, 0.5), (38.0, 0.3, 0.7), (44.5, 0.36, 0.5), (52.0, 0.95, 1.1)):
    put(effects, at, impact(26, weight=weight), gain)
    beaten.append((at, gain))
for at, gain in ((7.3, 0.34), (9.4, 0.4), (13.5, 0.2), (17.4, 0.14), (24.9, 0.3), (36.2, 0.24), (43.9, 0.3), (46.1, 0.22)):
    put(effects, at - 1.0, whoosh(), gain)


def chime(at, gain, count=2, spread=0.055, up=24):
    notes = sorted(chord(at)[1])
    for i in range(count):
        put(effects, at + i * spread, bell(notes[(i * 2 + 1) % len(notes)] + up, 1.8), gain, -0.35 + 0.7 * (i % 2))


for at in (11.0, 12.0, 14.25, 15.25, 16.75, 18.5):
    chime(at, 0.13)
chime(12.75, 0.13, 3); chime(22.5, 0.2, 3); chime(24.0, 0.16, 4)
for i in range(6):                                     # QMS blocks become final
    put(effects, 28.5 + i * 0.25, bell([74, 77, 81, 82, 86, 89][i], 1.4), 0.13, -0.5 + 0.2 * i)
for at, note, pan in ((30.5, 72, -0.6), (30.75, 77, -0.6), (31.25, 79, 0.6), (31.5, 84, 0.6)):   # signatures
    put(effects, at, bell(note, 2.2), 0.28, pan); put(effects, at, pluck(note - 12, 6, 2.2, 1.4), 0.2, pan)
for i, at in enumerate((32.0, 33.0, 34.0, 35.0)):      # four spans, each one higher
    notes = sorted(chord(at)[1])
    for j, note in enumerate(notes[1:4]):
        put(effects, at, pluck(note + 12, 7.0 + i, 2.0, 1.8), 0.22 + 0.02 * i, -0.4 + 0.4 * j)
    put(effects, at, bell(notes[i % 5] + 24), 0.2); put(effects, at, impact(38, 0.9, 0.35), 0.3)
for i, note in enumerate((77, 81, 84, 89, 93)):        # the new coin
    put(effects, 36.5 + i * 0.0625, bell(note), 0.2, -0.5 + i / 4)
for i, at in enumerate((39.5, 40.0, 40.5, 41.0)):      # the four checks of the passport
    put(effects, at, bell([77, 79, 84, 88][i]), 0.3, -0.3 + 0.2 * i); put(effects, at, pluck([65, 67, 72, 76][i], 5, 2, 1.6), 0.24, 0.3 - 0.2 * i)
for i, note in enumerate((79, 84, 88, 91)):
    put(effects, 41.5 + i * 0.0625, bell(note), 0.16, -0.4 + 0.27 * i)
chime(45.5, 0.18, 4); chime(47.0, 0.18, 4)
for i, note in enumerate((65, 72, 77, 79, 84, 93)):    # the last chord, and the address
    put(effects, 52.0 + i * 0.04, bell(note, 5.0), 0.26, -0.5 + i / 5)
chime(53.5, 0.24, 4)
for i, note in enumerate((89, 84, 81, 77)):
    put(effects, 57.0 + i * 0.25, bell(note, 3.0), 0.12, 0.4 - 0.25 * i)

# ---------------------------------------------------------------- mix
duck = np.ones(ROOM, np.float32)
for at, gain in beaten:
    start, t = int(at * RATE), seconds(0.42)
    part = 1 - 0.78 * min(1, gain * 1.1) * np.minimum(1, t / 0.003) * np.exp(-((t / 0.17) ** 1.6))
    duck[start:start + len(t)] = np.minimum(duck[start:start + len(t)], part[: ROOM - start])


def sweep(x, cutoff):
    """A low-pass filter whose edge moves; blocks are cross-faded."""
    size, out = 2048, np.zeros_like(x)
    window = np.hanning(2 * size + 1)[:-1].astype(np.float32)
    for start in range(-size, ROOM, size):
        a, b = max(0, start), min(ROOM, start + 2 * size)
        lead_in = max(0, a - 1024)
        piece = signal.sosfilt(signal.butter(2, float(np.clip(cutoff[min(ROOM - 1, max(0, start + size))], 60, 18000)), "lowpass", fs=RATE, output="sos"), x[:, lead_in:b])
        out[:, a:b] += piece[:, a - lead_in:] * window[a - start:b - start]
    return out


pads = sweep(pads, curve((0, 180), (3.7, 900), (3.95, 260), (4, 1500), (8, 700), (9.9, 2600), (10, 700), (18, 950), (22, 1500), (25.5, 6500), (25.6, 300), (26, 3400), (32, 3000), (36, 5200), (38, 4200), (38.3, 900), (43.9, 2400), (44, 3600), (50, 4200), (51.75, 9000), (52, 4200), (56, 2000), (60, 300)))
pads *= curve((0, 0), (1.2, 0.75), (3.7, 1.1), (3.95, 0.2), (4, 1.2), (8, 1.0), (10, 0.85), (22, 1.05), (25.5, 1.35), (25.55, 0), (25.98, 0), (26, 1.12), (38, 1.12), (38.2, 0.95), (44, 1.15), (50, 1.2), (51.75, 1.5), (51.8, 0), (51.98, 0), (52, 1.35), (56, 1.1), (59.5, 0.3), (60, 0)) * duck
sub *= curve((0, 0), (1.5, 0.35), (3.8, 0.45), (3.95, 0), (4, 0.8), (8, 0.7), (10, 0.8), (25.4, 0.85), (25.5, 0), (25.98, 0), (26, 1.0), (38, 1.0), (38.2, 0.75), (44, 1.0), (51.7, 0.9), (51.75, 0), (51.98, 0), (52, 1.0), (57, 0.7), (60, 0)) * np.maximum(0.05, 1.3 * duck - 0.3)
bass = np.tanh(band(bass, high=2600) * 1.3).astype(np.float32) * np.maximum(0.1, 1.2 * duck - 0.2)
arps *= 0.45 + 0.55 * duck
lead *= 0.7 + 0.3 * duck


def echo(x, delay=0.375, feedback=0.45, repeats=6):
    out, shift = np.zeros_like(x), int(delay * RATE)
    now = band(x, 300, 6000, 1)
    for i in range(1, repeats + 1):
        now = now[::-1] * feedback
        out[:, i * shift:] += now[:, :ROOM - i * shift].astype(np.float32)
    return out


def hall(x, length=3.0, dark=4200):
    t = seconds(length)
    ring = rng.standard_normal((2, len(t)))
    ring = band(ring, high=dark, order=1) * np.exp(-t * 6.9 / length * 1.25) + 0.4 * band(ring, low=dark, order=1) * np.exp(-t * 6.9 / length * 3)
    ring[:, :int(0.022 * RATE)] = 0
    ring /= np.sqrt((ring ** 2).sum(1, keepdims=True))
    return np.stack([signal.oaconvolve(x[i], ring[i])[:ROOM] for i in range(2)]).astype(np.float32)


still = curve((0, 1), (25.5, 1), (25.6, 0.35), (26, 1), (51.75, 1), (51.8, 0.4), (52, 1), (60, 1))  # a breath before each drop
melody = lead + 0.55 * echo(lead) + arps + 0.42 * echo(arps, 0.1875 * 2, 0.4, 5)
wet = hall(band(0.30 * pads + 0.5 * lead + 0.34 * arps + 0.42 * effects + 0.1 * drums + 0.06 * tops, low=190).astype(np.float32)) * still
parts = {"pads": pads * 1.3, "sub": sub * 0.92, "bass": bass * 1.15, "melody": melody * still * 1.22, "drums": drums * 0.94, "tops": tops * 2.3, "effects": effects, "wet": wet}
mix = sum(parts.values())[:, :N]

# ---------------------------------------------------------------- master
middle, side = mix.mean(0), (mix[0] - mix[1]) / 2
side = band(side, low=140) * 1.1
mix = band(np.stack([middle + side, middle - side]), low=28)
air = band(mix, low=7000, order=1)
mix = (mix + 0.35 * air) * curve((0, 0.8), (4, 0.92), (10, 0.9), (24, 0.95), (26, 1.0), (60, 1.0))[:N]


def loudness(x):
    """Programme loudness in LUFS (ITU-R BS.1770, with its two gates)."""
    y = signal.lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x)
    y = signal.lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y)
    size, hop = int(0.4 * RATE), int(0.1 * RATE)
    total = np.concatenate([[0], np.cumsum((y ** 2).sum(0))])
    starts = np.arange(0, x.shape[1] - size, hop)
    power = (total[starts + size] - total[starts]) / size
    power = power[power > 10 ** ((-70 + 0.691) / 10)]
    return -0.691 + 10 * np.log10(power[power > power.mean() / 10].mean())


def limit(x, ceiling, reach=0.004):
    size = int(reach * RATE)
    fine = np.abs(signal.resample_poly(x, 4, 1, axis=1)).max(0).reshape(-1, 4).max(1)
    need = np.minimum(1, ceiling / np.maximum(maximum_filter1d(fine, 2 * size + 1), 1e-9))
    window = signal.windows.hann(2 * size + 1)
    return x * np.convolve(np.pad(need, size, mode="edge"), window / window.sum(), "valid")


TARGET, CEILING = -14.0, 10 ** (-1.5 / 20)
gain = 1.0
for _ in range(4):
    done = limit(np.tanh(mix * gain * 0.75) / 0.75, CEILING)
    gain *= 10 ** ((TARGET - loudness(done)) / 20)
done *= curve((0, 0), (0.05, 1), (SECONDS - 1.2, 1), (SECONDS - 0.03, 0), (SECONDS, 0))[:N]
(ROOT / "audio").mkdir(exist_ok=True)
noise = (rng.random(done.shape) - rng.random(done.shape)) / 32768
wavfile.write(ROOT / "audio/music.wav", RATE, np.round((done + noise).T * 32767).clip(-32768, 32767).astype(np.int16))
print(f"audio/music.wav: {SECONDS} s, {loudness(done):.1f} LUFS, highest peak {20 * np.log10(np.abs(done).max()):.1f} dBFS, gain {gain:.2f}")
print("part levels in the main section (dB):", {k: round(float(20 * np.log10(np.sqrt((v[:, 26 * RATE:36 * RATE] ** 2).mean()) * gain + 1e-9)), 1) for k, v in parts.items()})
bands = [(28, 60), (60, 120), (120, 250), (250, 500), (500, 1000), (1000, 2000), (2000, 4000), (4000, 8000), (8000, 16000)]
for name, a, b in (("opening", 0, 10), ("steps", 10, 25), ("journey", 26, 38), ("passport", 38, 44), ("both ways", 44, 50), ("end", 52, 60)):
    x = done[:, a * RATE:b * RATE]; f, p = signal.welch(x.mean(0), RATE, nperseg=8192)
    print(f"{name:10s} {loudness(x):6.1f} LUFS |", " ".join(f"{10 * np.log10(p[(f >= l) & (f < h)].sum() * f[1] + 1e-12):6.1f}" for l, h in bands), "| L/R likeness", round(float(np.corrcoef(x)[0, 1]), 2))
