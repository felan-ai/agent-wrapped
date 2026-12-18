#!/usr/bin/env python3
"""Synthesizes every sound the film uses: one music bed per genre kit and the sound effects.

Nothing is sampled. Each sound is built from sine waves and filtered noise with numpy,
so the files in film/audio carry no third-party license. The beds follow the shot grid
in film/trailer.js: the music stops for the hush and returns on the title hit.

A maintainer runs this after changing the grid or a kit. People who make a video never do.

    python3 tools/make_audio.py        # needs numpy and ffmpeg, writes film/audio/*.mp3
"""
import os
import subprocess
import sys
import wave

import numpy as np

SR = 44100
GRID = dict(hook=0.0, cast=2.0, montage=5.0, hush=6.5, title=8.0, quotes=10.0, end=13.0, total=15.0)
N = int(GRID["total"] * SR)
BEAT = 0.5


def ts(dur):
    return np.arange(int(dur * SR)) / SR


def sweep(f0, f1, dur, curve=0.028):
    t = ts(dur)
    freq = f1 + (f0 - f1) * np.exp(-t / curve)
    return np.sin(2 * np.pi * np.cumsum(freq) / SR)


def kick(f0=130.0, f1=46.0, tau=0.13, dur=0.4):
    return sweep(f0, f1, dur) * np.exp(-ts(dur) / tau)


def noise(dur, lo, hi, seed):
    n = int(dur * SR)
    spectrum = np.fft.rfft(np.random.default_rng(seed).standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    band = 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** 6) / np.sqrt(1 + (f / hi) ** 6)
    out = np.fft.irfft(spectrum * band, n)
    return out / np.abs(out).max()


def hat(seed, tau=0.014, dur=0.08):
    return noise(dur, 7000, 15000, seed) * np.exp(-ts(dur) / tau)


def clap(seed):
    t = ts(0.3)
    env = sum(np.where(t >= d, np.exp(-(t - d) / 0.006), 0) for d in (0.0, 0.011, 0.022))
    env = env + 0.8 * np.where(t >= 0.03, np.exp(-(t - 0.03) / 0.07), 0)
    return noise(0.3, 900, 3600, seed) * env * 0.5


def snare(seed, tau=0.07):
    t = ts(0.22)
    return (noise(0.22, 180, 6000, seed) * 0.8 + np.sin(2 * np.pi * 190 * t) * 0.5) * np.exp(-t / tau)


def tone(freq, dur, tau, partials, attack=0.004):
    t = ts(dur)
    wave_ = sum(a * np.sin(2 * np.pi * freq * k * t) for k, a in partials)
    return wave_ * np.exp(-t / tau) * np.minimum(1, t / attack)


def pad(freq, dur, partials, attack=0.5, release=0.6):
    t = ts(dur)
    wave_ = sum(a * np.sin(2 * np.pi * freq * k * t + k) for k, a in partials)
    return wave_ * np.minimum(1, t / attack) * np.minimum(1, (dur - t) / release)


SAW = [(1, 1), (2, 0.5), (3, 0.33), (4, 0.25), (5, 0.2), (6, 0.16)]
BASS = [(1, 1), (2, 0.5), (3, 0.25)]
MARIMBA = [(1, 1), (4, 0.35), (9.2, 0.08)]
GLOCK = [(1, 1), (2.76, 0.4), (5.4, 0.15)]
HARP = [(1, 1), (2, 0.4), (3, 0.2), (4, 0.08)]
SOFT = [(1, 1), (2, 0.25), (3, 0.08)]


def semis(base, n):
    return base * 2 ** (n / 12)


class Bed:
    def __init__(self):
        self.buf = np.zeros(N)

    def add(self, sound, at, gain=1.0):
        i = int(round(at * SR))
        if i >= N or i < 0:
            return
        j = min(N, i + len(sound))
        self.buf[i:j] += sound[: j - i] * gain

    def silence(self, start, end, fade=0.012):
        a, b, k = int(start * SR), int(end * SR), int(fade * SR)
        self.buf[a - k:a] *= np.linspace(1, 0, k)
        self.buf[a:b] = 0

    def master(self):
        out = np.tanh(self.buf * 1.1)
        k = int(0.3 * SR)
        out[-k:] *= np.linspace(1, 0, k)
        return out / np.abs(out).max() * 0.82


def boom(bed, at, gain=1.0):
    bed.add(kick(f0=95, f1=36, tau=0.5, dur=1.8), at, gain)
    bed.add(noise(0.7, 60, 700, int(at * 10) + 3) * np.exp(-ts(0.7) / 0.18), at, 0.35 * gain)


def riser(bed, start, dur, gain=1.0):
    t = ts(dur)
    shape = (t / dur) ** 2
    bed.add(noise(dur, 500, 9000, 77) * shape, start, 0.3 * gain)
    freq = 220 * 4 ** (t / dur)
    bed.add(np.sin(2 * np.pi * np.cumsum(freq) / SR) * shape, start, 0.12 * gain)


def swell(bed, end, dur=0.5, gain=0.22):
    """A reversed burst that is cut off by the title hit."""
    t = ts(dur)
    bed.add(noise(dur, 300, 7000, 91) * (t / dur) ** 3, end - dur, gain)


def heist():
    bed = Bed()
    a1 = 55.0
    riffs = [[0, None, 0, 3, 5, None, 7, 5], [0, None, 0, 3, 5, 7, 10, 7]]

    def stab(at, g=0.16):
        for n in (0, 3, 7, 10):
            bed.add(tone(semis(220, n), 0.22, 0.09, SAW), at, g)

    def groove(start, bar, length=2.0, accent=False):
        for off in (0.0, 0.75, 1.0) + ((1.75,) if bar % 2 else ()):
            if off < length:
                bed.add(kick(), start + off, 0.9)
        for n, off in enumerate((0.5, 1.5)):
            if off < length:
                bed.add(clap(11 + n), start + off, 0.7)
        for e in range(int(length / 0.25)):
            bed.add(hat(20 + e, tau=0.05 if e == 7 else 0.014), start + e * 0.25, 0.42 if e % 2 else 0.24)
            n = riffs[bar % 2][e]
            if n is not None:
                bed.add(tone(semis(a1, n), 0.24, 0.16, BASS), start + e * 0.25, 0.55)
        for off in (0.75, 1.75):
            if off < length:
                stab(start + off)
        if accent:
            bed.add(clap(5), start, 0.6)

    boom(bed, 0.0)
    for at in (0.5, 1.0, 1.5, 1.75):
        bed.add(kick(f0=170, f1=72, tau=0.12, dur=0.3), at, 0.6)
    groove(GRID["cast"], 0)
    groove(GRID["cast"] + 2, 1, length=1.0)

    m = GRID["montage"]
    for beat in range(3):
        bed.add(kick(), m + beat * BEAT, 0.95)
    for e in range(6):
        bed.add(tone(a1, 0.2, 0.12, BASS), m + e * 0.25, 0.5)
    for e in range(4):
        bed.add(clap(30 + e), m + e * 0.25, 0.22 + 0.06 * e)
    for e in range(4):
        bed.add(clap(40 + e), m + 1 + e * 0.125, 0.45 + 0.08 * e)
    for e in range(12):
        bed.add(hat(50 + e), m + e * 0.125, 0.3)
    riser(bed, m, 1.5)
    bed.silence(GRID["hush"], GRID["title"])
    swell(bed, GRID["title"])

    boom(bed, GRID["title"])
    for n in (-12, -5, 0, 3, 7):
        bed.add(tone(semis(220, n), 2.2, 0.8, SAW), GRID["title"], 0.1)
    groove(GRID["title"] + 1, 1, length=1.0)
    groove(GRID["quotes"], 0, accent=True)
    groove(GRID["quotes"] + 2, 1, length=1.0, accent=True)

    boom(bed, GRID["end"], 0.9)
    for n in (-12, -5, 0, 2, 7):
        bed.add(tone(semis(220, n), 2.0, 1.2, SAW), GRID["end"], 0.1)
    for e in range(6):
        bed.add(hat(70 + e), GRID["end"] + 0.25 + e * 0.25, 0.3 * (1 - e / 6))
    return bed


def thriller():
    bed = Bed()
    g = GRID
    t = ts(g["total"])
    level = np.interp(t, [0, 1.5, g["montage"], g["hush"] - 0.01, g["hush"], g["title"] - 0.01, g["title"], g["end"], 14.8], [0, 0.3, 0.34, 0.5, 0, 0, 0.46, 0.4, 0])
    drone = np.sin(2 * np.pi * 55 * t) + np.sin(2 * np.pi * 55.4 * t) + 0.5 * np.sin(2 * np.pi * 82.4 * t) + 0.25 * np.sin(2 * np.pi * 110 * t)
    bed.buf += drone * level * 0.3
    bed.buf += noise(g["total"], 200, 1200, 9) * level * 0.05

    tension = np.interp(t, [0, g["cast"], g["montage"], g["hush"] - 0.01, g["hush"], g["title"], g["quotes"], g["total"]], [0, 0, 0.05, 0.12, 0, 0.04, 0.05, 0])
    tremolo = 0.75 + 0.25 * np.sin(2 * np.pi * 6 * t)
    bed.buf += (np.sin(2 * np.pi * 1318.5 * t) + np.sin(2 * np.pi * 1396.9 * t)) * tension * tremolo

    def heartbeat(at, gain):
        bed.add(kick(f0=88, f1=42, tau=0.07, dur=0.24), at, 0.75 * gain)
        bed.add(kick(f0=80, f1=40, tau=0.07, dur=0.24), at + 0.27, 0.5 * gain)

    boom(bed, 0.0)
    for at in np.arange(g["cast"], g["montage"], 1.0):
        heartbeat(at, 1.0)
    for at in np.arange(g["cast"], g["montage"], BEAT):
        bed.add(hat(int(at * 4), tau=0.006, dur=0.03), at, 0.12)
    for at in np.arange(g["montage"], g["hush"], BEAT):
        heartbeat(at, 1.1)
    for e in range(6):
        bed.add(hat(90 + e, tau=0.006, dur=0.03), g["montage"] + e * 0.25, 0.3)
    riser(bed, g["montage"], 1.5, 0.9)
    bed.silence(g["hush"], g["title"])
    heartbeat(g["hush"] + 0.5, 0.4)
    swell(bed, g["title"], gain=0.16)

    boom(bed, g["title"])
    for f in (55, 58.27, 110, 116.54):
        bed.add(tone(f, 2.4, 1.1, SAW), g["title"], 0.12)
    for at in np.arange(g["title"] + 1, g["end"], 1.0):
        heartbeat(at, 0.9)
    for at in (g["quotes"], g["quotes"] + 1.5):
        bed.add(tone(1760, 1.2, 0.6, GLOCK), at, 0.1)
    boom(bed, g["end"], 0.9)
    return bed


def romcom():
    bed = Bed()
    g = GRID
    c4 = 261.63
    chords = {"C": (0, 4), "G": (-5, 4), "Am": (-3, 3), "F": (-7, 4)}

    def marimba(n, at, gain=0.3):
        bed.add(tone(semis(c4, n), 0.5, 0.22, MARIMBA), at, gain)

    def glock(n, at, gain=0.16):
        bed.add(tone(semis(c4 * 4, n), 1.2, 0.5, GLOCK), at, gain)

    def bar(start, name, length=2.0, light=False):
        root, third = chords[name]
        steps = [0, 7, 12, 7, 12 + third, 7, 12, 7]
        for e in range(int(length / 0.25)):
            marimba(root + steps[e % 8], start + e * 0.25, 0.3 if e % 2 == 0 else 0.22)
            if not light:
                bed.add(hat(100 + e, tau=0.02), start + e * 0.25, 0.2 if e % 2 else 0.1)
        for off in np.arange(0, length, 1.0):
            bed.add(tone(semis(c4 / 4, root), 0.9, 0.35, [(1, 1), (2, 0.3)]), start + off, 0.5)
            if not light:
                bed.add(kick(f0=100, f1=50, tau=0.09, dur=0.3), start + off, 0.45)
                bed.add(clap(60 + int(off)), start + off + 0.5, 0.25)

    def flourish(at, gain=1.0):
        for i, n in enumerate((0, 4, 7, 12, 16)):
            glock(n, at + i * 0.1, 0.16 * gain)
        bed.add(kick(f0=100, f1=50, tau=0.09, dur=0.3), at, 0.5 * gain)

    flourish(0.0)
    for n, at in ((4, 0.5), (7, 1.0), (12, 1.5), (-5, 1.75)):
        marimba(n, at, 0.34)
    bar(g["cast"], "C")
    bar(g["cast"] + 2, "G", 1.0)

    m = g["montage"]
    for e in range(12):
        root, third = chords["F"] if e < 8 else chords["G"]
        marimba(root + [0, third, 7, 12][e % 4] + 12 * (e // 8), m + e * 0.125, 0.22 + 0.012 * e)
        bed.add(hat(130 + e, tau=0.03), m + e * 0.125, 0.1 + 0.02 * e)
    for beat in range(3):
        bed.add(kick(f0=100, f1=50, tau=0.09, dur=0.3), m + beat * BEAT, 0.5)
    bed.silence(g["hush"], g["title"])

    flourish(g["title"], 1.2)
    for n in (-12, -5, 0, 4, 7):
        marimba(n, g["title"], 0.26)
    bar(g["title"] + 1, "Am", 1.0)
    bar(g["quotes"], "F")
    bar(g["quotes"] + 2, "G", 1.0)
    flourish(g["end"], 1.1)
    bar(g["end"] + 0.5, "C", 1.5, light=True)
    return bed


def documentary():
    bed = Bed()
    g = GRID
    f3 = 174.61
    # root offset in semitones from F, and whether the third is major
    chords = {"F": (0, 4), "C": (-5, 4), "Dm": (-3, 3), "Bb": (5, 4)}

    def chord(name, start, dur, gain=0.11):
        root, third = chords[name]
        for n in (root - 12, root, root + third, root + 7):
            bed.add(pad(semis(f3, n), dur, SOFT, attack=min(0.5, dur / 3), release=min(0.6, dur / 3)), start, gain)

    def pluck(n, at, gain=0.2):
        bed.add(tone(semis(f3 * 2, n), 1.2, 0.45, HARP), at, gain)

    def pattern(name, start, length):
        root, third = chords[name]
        steps = [0, 7, 12, third + 12, 7, 12, third, 7]
        for e in range(int(length / 0.25)):
            pluck(root + steps[e % 8], start + e * 0.25, 0.2 if e % 2 == 0 else 0.13)
        for off in np.arange(0.25, length, BEAT):
            bed.add(hat(200 + int(off * 4), tau=0.03), start + off, 0.05)

    def timpani(at, gain=0.6):
        bed.add(kick(f0=78, f1=46, tau=0.4, dur=1.4), at, gain)

    timpani(0.0)
    chord("F", 0.0, 2.2)
    for n, at in ((0, 0.5), (4, 1.0), (7, 1.5)):
        pluck(n, at, 0.24)
    chord("C", g["cast"], 2.1)
    pattern("C", g["cast"], 2.0)
    chord("Dm", g["cast"] + 2, 1.1)
    pattern("Dm", g["cast"] + 2, 1.0)
    chord("Bb", g["montage"], 1.5, 0.13)
    for e in range(12):
        pluck(5 + [0, 4, 7, 12][e % 4] + 12 * (e // 8), g["montage"] + e * 0.125, 0.12 + 0.012 * e)
    bed.silence(g["hush"], g["title"])

    timpani(g["title"], 0.8)
    chord("F", g["title"], 2.1, 0.15)
    for i, n in enumerate((0, 7, 12, 16, 19)):
        pluck(n, g["title"] + i * 0.12, 0.22)
    chord("Dm", g["quotes"], 1.6)
    pattern("Dm", g["quotes"], 1.5)
    chord("Bb", g["quotes"] + 1.5, 1.6)
    pattern("Bb", g["quotes"] + 1.5, 1.5)
    timpani(g["end"], 0.7)
    chord("F", g["end"], 2.0, 0.15)
    for i, n in enumerate((12, 16, 19, 24)):
        pluck(n, g["end"] + 0.25 + i * 0.25, 0.2)
    return bed


def scifi():
    bed = Bed()
    g = GRID
    a2 = 110.0
    t = ts(g["total"])
    level = np.interp(t, [0, 0.4, g["hush"] - 0.01, g["hush"], g["title"] - 0.01, g["title"], 14.7, g["total"]], [0, 0.3, 0.36, 0, 0, 0.4, 0.3, 0])
    sub = np.sin(2 * np.pi * 55 * t) * (0.8 + 0.2 * np.sin(2 * np.pi * 0.5 * t)) + 0.4 * np.sin(2 * np.pi * 110.3 * t)
    bed.buf += sub * level * 0.32
    shimmer = (np.sin(2 * np.pi * 880 * t) + np.sin(2 * np.pi * 1318.5 * t) + np.sin(2 * np.pi * 1760 * t)) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.7 * t))
    bed.buf += shimmer * level * 0.025

    def arp(start, length, notes, octave=0, gain=0.15):
        for e in range(int(round(length / 0.125))):
            duck = 0.55 if e % 4 == 0 else 1.0
            bed.add(tone(semis(a2 * 2 ** octave, notes[e % len(notes)]), 0.16, 0.07, SAW), start + e * 0.125, gain * duck)

    def pulse(start, length):
        for off in np.arange(0, length, BEAT):
            bed.add(kick(f0=120, f1=44, tau=0.1, dur=0.3), start + off, 0.7)
            bed.add(hat(300 + int(off * 8), tau=0.02), start + off + 0.25, 0.22)

    def laser(at, gain=0.2):
        bed.add(sweep(2600, 240, 0.2, curve=0.05) * np.exp(-ts(0.2) / 0.07), at, gain)

    minor = [0, 3, 7, 12, 7, 3, 10, 7]
    lift = [0, 7, 12, 15, 19, 15, 12, 7]
    boom(bed, 0.0)
    arp(0.5, 1.5, minor, gain=0.1)
    arp(g["cast"], 3.0, minor)
    pulse(g["cast"], 3.0)
    arp(g["montage"], 1.5, lift, octave=1, gain=0.17)
    for beat in range(3):
        bed.add(kick(f0=120, f1=44, tau=0.1, dur=0.3), g["montage"] + beat * BEAT, 0.8)
        laser(g["montage"] + beat * BEAT)
    riser(bed, g["montage"], 1.5, 0.8)
    bed.silence(g["hush"], g["title"])
    swell(bed, g["title"], gain=0.18)

    boom(bed, g["title"])
    for n in (-12, 0, 7, 12, 15):
        bed.add(tone(semis(a2 * 2, n), 2.2, 0.9, SAW), g["title"], 0.07)
    arp(g["title"] + 1, 1.0, lift, gain=0.12)
    arp(g["quotes"], 3.0, minor)
    pulse(g["quotes"], 3.0)
    boom(bed, g["end"], 0.9)
    for n in (-12, 0, 7, 12, 16):
        bed.add(tone(semis(a2 * 2, n), 2.0, 1.1, SAW), g["end"], 0.07)
    arp(g["end"] + 0.5, 1.0, lift, octave=1, gain=0.07)
    return bed


def sports():
    bed = Bed()
    g = GRID
    c3 = 130.81
    chords = {"C": 0, "F": 5, "G": 7, "Am": 9}

    def brass(name, at, dur=0.4, gain=0.12):
        root = chords[name]
        third = 3 if name == "Am" else 4
        for n in (root - 12, root, root + third, root + 7, root + 12):
            bed.add(tone(semis(c3 * 2, n), dur, dur * 0.6, SAW, attack=0.02), at, gain)

    def drumline(start, length, fill=True):
        for off in np.arange(0, length, 1.0):
            bed.add(kick(f0=120, f1=48, tau=0.16, dur=0.45), start + off, 0.95)
            if off + 0.5 < length:
                bed.add(snare(400 + int(off)), start + off + 0.5, 0.6)
        for e in range(int(length / 0.125)):
            if e % 4 in (2, 3):
                bed.add(snare(420 + e, tau=0.03), start + e * 0.125, 0.16)
        if fill:
            for e in range(4):
                bed.add(snare(440 + e, tau=0.04), start + length - 0.25 + e * 0.0625, 0.25 + 0.1 * e)

    def crowd(start, dur, gain):
        t = ts(dur)
        bed.add(noise(dur, 350, 2800, 510) * np.sin(np.pi * t / dur) ** 0.6, start, gain)

    boom(bed, 0.0)
    brass("C", 0.0, 0.5, 0.14)
    for at, name in ((0.5, "C"), (1.0, "F"), (1.5, "G")):
        bed.add(kick(f0=120, f1=48, tau=0.16, dur=0.45), at, 0.8)
        brass(name, at, 0.3, 0.09)
    drumline(g["cast"], 3.0)
    for at, name in ((2.0, "C"), (3.0, "F"), (4.0, "G"), (4.5, "G")):
        brass(name, at)
    crowd(g["cast"], 3.0, 0.05)

    m = g["montage"]
    for e in range(8):
        bed.add(snare(460 + e, tau=0.04), m + e * 0.125, 0.3 + 0.03 * e)
    for e in range(8):
        bed.add(snare(480 + e, tau=0.03), m + 1 + e * 0.0625, 0.4 + 0.05 * e)
    for beat in range(3):
        bed.add(kick(f0=120, f1=48, tau=0.16, dur=0.45), m + beat * BEAT, 0.95)
    riser(bed, m, 1.5, 0.7)
    bed.silence(g["hush"], g["title"])
    swell(bed, g["title"])

    boom(bed, g["title"])
    brass("C", g["title"], 1.6, 0.14)
    crowd(g["title"], 2.0, 0.16)
    drumline(g["title"] + 1, 1.0)
    drumline(g["quotes"], 3.0)
    for at, name in ((10.0, "Am"), (11.0, "F"), (12.0, "G"), (12.5, "G")):
        brass(name, at)
    crowd(g["quotes"], 3.0, 0.06)
    boom(bed, g["end"], 0.9)
    brass("C", g["end"], 1.8, 0.15)
    crowd(g["end"], 2.0, 0.14)
    return bed


def sfx_hit():
    out = kick(f0=110, f1=34, tau=0.45, dur=1.4)
    out[: int(0.5 * SR)] += noise(0.5, 50, 900, 1) * np.exp(-ts(0.5) / 0.12) * 0.5
    return out


def sfx_whoosh():
    dur = 0.4
    u = ts(dur) / dur
    low, high = noise(dur, 300, 1800, 2), noise(dur, 1800, 9000, 3)
    env = np.exp(-((u - 0.375) ** 2) / 0.03)
    return (low * (1 - u) + high * u) * env


def sfx_tick():
    t = ts(0.06)
    return noise(0.06, 2500, 9000, 4) * np.exp(-t / 0.004) + 0.3 * np.sin(2 * np.pi * 1800 * t) * np.exp(-t / 0.008)


def sfx_pop():
    return sweep(720, 340, 0.16, curve=0.03) * np.exp(-ts(0.16) / 0.04)


def sfx_type():
    out = np.zeros(int(0.5 * SR))
    rng = np.random.default_rng(5)
    at = 0.0
    while at < 0.42:
        t = ts(0.03)
        click = noise(0.03, 1800 + rng.uniform(0, 1500), 8000, int(at * 1000) + 6) * np.exp(-t / 0.005)
        i = int(at * SR)
        out[i:i + len(click)] += click * rng.uniform(0.6, 1.0)
        at += rng.uniform(0.04, 0.062)
    return out


def sfx_chime():
    out = np.zeros(int(1.4 * SR))
    for i, n in enumerate((0, 4, 7)):
        note = tone(semis(1046.5, n), 1.2, 0.4, GLOCK)
        j = int(i * 0.07 * SR)
        out[j:j + len(note)] += note[: len(out) - j]
    return out


def sfx_zap():
    return sweep(3200, 200, 0.22, curve=0.05) * np.exp(-ts(0.22) / 0.07)


def sfx_whistle():
    dur = 0.5
    t = ts(dur)
    trill = 0.75 + 0.25 * np.sin(2 * np.pi * 34 * t)
    env = np.minimum(1, t / 0.012) * np.minimum(1, (dur - t) / 0.06)
    return (np.sin(2 * np.pi * 2750 * t) + 0.6 * np.sin(2 * np.pi * 2880 * t)) * trill * env


def write(name, samples, out_dir, bitrate):
    wav = os.path.join(out_dir, name + ".wav")
    mp3 = os.path.join(out_dir, name + ".mp3")
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    with wave.open(wav, "wb") as f:
        f.setnchannels(2)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes(np.repeat(pcm, 2).tobytes())
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-b:a", bitrate, mp3], check=True)
    os.remove(wav)
    return mp3


BEDS = dict(heist=heist, thriller=thriller, romcom=romcom, documentary=documentary, scifi=scifi, sports=sports)
EFFECTS = dict(hit=sfx_hit, whoosh=sfx_whoosh, tick=sfx_tick, pop=sfx_pop, type=sfx_type, chime=sfx_chime, zap=sfx_zap, whistle=sfx_whistle)

if __name__ == "__main__":
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "film", "audio")
    os.makedirs(out_dir, exist_ok=True)
    for name, make in BEDS.items():
        path = write("bed-" + name, make().master(), out_dir, "160k")
        print(os.path.relpath(path), os.path.getsize(path) // 1024, "KB", file=sys.stderr)
    for name, make in EFFECTS.items():
        sound = make()
        path = write("sfx-" + name, sound / np.abs(sound).max() * 0.9, out_dir, "128k")
        print(os.path.relpath(path), os.path.getsize(path) // 1024, "KB", file=sys.stderr)
