#!/usr/bin/env python3
"""Generate realistic multi-harmonic synthetic piano chord PCM WAV test fixtures."""

import math
import os
import random
import struct
import wave

SAMPLE_RATE = 48000
A4_HZ = 440.0
FIXTURES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")

# Realistic acoustic piano harmonic partials (harmonic index, relative amplitude)
HARMONICS = [
    (1, 1.00),
    (2, 0.50),
    (3, 0.25),
    (4, 0.12),
    (5, 0.05),
]

# Yamaha Clavinova CLP-845 (CFX concert grand + VRM sympathetic resonance) partials
CLP845_HARMONICS = [
    (1, 1.00),
    (2, 0.68),
    (3, 0.52),
    (4, 0.24),
    (5, 0.20),
    (6, 0.13),
    (7, 0.14),
]

CLP845_VRM_PARTIALS = [
    (2, 0.10),
    (3, 0.08),
    (4, 0.05),
    (5, 0.04),
]


def midi_to_hz(midi: int, a4_hz: float = A4_HZ, stretch_cents: float = 0.0) -> float:
    return a4_hz * (2.0 ** ((midi - 69 + stretch_cents / 100.0) / 12.0))


def synthesize_chord(
    midis: list[int],
    duration_sec: float,
    peak_amp: float = 0.58,
    stagger_sec: float = 0.008,
    a4_hz: float = A4_HZ,
    decay_base: float = 0.55,
    decay_slope: float = 0.35,
) -> list[float]:
    """Synthesize a realistic multi-harmonic acoustic piano chord."""
    n_samples = int(round(duration_sec * SAMPLE_RATE))
    buf = [0.0] * n_samples
    attack_sec = 0.012
    release_sec = 0.035

    for idx, midi in enumerate(midis):
        f0 = midi_to_hz(midi, a4_hz)
        start_sample = int(round(idx * stagger_sec * SAMPLE_RATE))
        # Slightly emphasize bass note if it's an octave lower
        note_weight = 1.05 if idx == 0 else 1.0

        # Precompute harmonic angular velocities (with subtle piano string inharmonicity)
        partials = []
        for h, amp in HARMONICS:
            freq = f0 * h * (1.0 + 0.00016 * h * h)
            if freq >= SAMPLE_RATE * 0.45:
                continue
            omega = 2.0 * math.pi * freq / SAMPLE_RATE
            decay = decay_base + decay_slope * h
            partials.append((omega, amp, decay))

        for i in range(start_sample, n_samples):
            t = (i - start_sample) / SAMPLE_RATE
            t_rem = (n_samples - 1 - i) / SAMPLE_RATE

            env = 1.0
            if t < attack_sec:
                env *= t / attack_sec
            if t_rem < release_sec:
                env *= max(0.0, t_rem / release_sec)

            sample = 0.0
            for omega, amp, decay in partials:
                sample += amp * math.exp(-t * decay) * math.sin(omega * (i - start_sample))
            buf[i] += note_weight * env * sample

    max_abs = max((abs(x) for x in buf), default=0.0)
    if max_abs > 1e-9:
        scale = peak_amp / max_abs
        buf = [x * scale for x in buf]

    return buf


def synthesize_arpeggio(
    notes_with_offsets: list[tuple[int, float]],
    total_duration_sec: float,
    peak_amp: float = 0.58,
    a4_hz: float = A4_HZ,
) -> list[float]:
    """Synthesize a broken/arpeggiated chord where each note starts at offset_sec and sustains together."""
    n_samples = int(round(total_duration_sec * SAMPLE_RATE))
    buf = [0.0] * n_samples
    attack_sec = 0.012
    release_sec = 0.040

    for idx, (midi, offset_sec) in enumerate(notes_with_offsets):
        f0 = midi_to_hz(midi, a4_hz)
        start_sample = int(round(offset_sec * SAMPLE_RATE))
        if start_sample >= n_samples:
            continue
        # Gentle damper-pedal sustain decay so earlier arpeggio tones remain strong
        # when later chord tones arrive
        partials = []
        for h, amp in HARMONICS:
            freq = f0 * h * (1.0 + 0.00016 * h * h)
            if freq >= SAMPLE_RATE * 0.45:
                continue
            omega = 2.0 * math.pi * freq / SAMPLE_RATE
            decay = 0.24 + 0.22 * h
            partials.append((omega, amp, decay))

        for i in range(start_sample, n_samples):
            t = (i - start_sample) / SAMPLE_RATE
            t_rem = (n_samples - 1 - i) / SAMPLE_RATE

            env = 1.0
            if t < attack_sec:
                env *= t / attack_sec
            if t_rem < release_sec:
                env *= max(0.0, t_rem / release_sec)

            sample = 0.0
            for omega, amp, decay in partials:
                sample += amp * math.exp(-t * decay) * math.sin(omega * (i - start_sample))
            buf[i] += env * sample

    max_abs = max((abs(x) for x in buf), default=0.0)
    if max_abs > 1e-9:
        scale = peak_amp / max_abs
        buf = [x * scale for x in buf]

    return buf


def synthesize_clp845_chord(
    midis: list[int],
    duration_sec: float,
    peak_amp: float = 0.60,
    stagger_sec: float = 0.008,
    a4_hz: float = A4_HZ,
) -> list[float]:
    """Synthesize a realistic Yamaha Clavinova CLP-845 CFX + VRM chord.

    Models:
    - Bright 7-harmonic CFX concert grand overtones
    - CFX Railsback stretch tuning (-0.18c/semi below C4, +0.30c/semi above C5)
    - Realistic string inharmonicity B(m) = 0.00018 * 2^((m - 48) / 15)
    - 16 cm woofer + IAC rich bass emphasis (1.25x for m < 54) and low-register H1 soundboard rolloff
    - Realistic B3/B2 hammer strike-point bright H3 overtone (tests no false Gmaj7 misread)
    - VRM sympathetic string resonance layer at octave/5th/double-octave/maj3rd decaying slowly at 0.35/s
    """
    n_samples = int(round(duration_sec * SAMPLE_RATE))
    buf = [0.0] * n_samples
    attack_sec = 0.010
    release_sec = 0.045

    for idx, midi in enumerate(midis):
        note_rng = random.Random(1000 + midi * 31)
        stretch_cents = 0.0
        if midi < 60:
            stretch_cents = -0.18 * (60 - midi)
        elif midi > 72:
            stretch_cents = 0.30 * (midi - 72)

        f0 = midi_to_hz(midi, a4_hz, stretch_cents)
        B = 0.00018 * (2.0 ** ((midi - 48) / 15.0))
        start_sample = int(round(idx * stagger_sec * SAMPLE_RATE))
        bass_weight = 1.25 if midi < 54 else 1.0

        partials = []
        for h, base_amp in CLP845_HARMONICS:
            amp = base_amp
            # Realistic CFX soundboard radiation dip below ~93 Hz (F#2)
            if midi <= 42 and h == 1:
                amp *= 0.58
            # Realistic CFX hammer strike-point prominence on B3 (59) / B2 (47) H3
            if midi in (47, 59):
                if h == 1:
                    amp *= 0.62
                elif h == 3:
                    amp *= 1.35
            freq = f0 * h * math.sqrt((1.0 + B * h * h) / (1.0 + B))
            if freq >= SAMPLE_RATE * 0.45:
                continue
            omega = 2.0 * math.pi * freq / SAMPLE_RATE
            decay = 0.42 + 0.26 * h
            phase = note_rng.uniform(0.0, 2.0 * math.pi)
            partials.append((omega, amp, decay, phase))

        # VRM sympathetic resonance partials (slow decay 0.35/s, soft 25ms bloom, independent phase)
        vrm_partials = []
        for h, vamp in CLP845_VRM_PARTIALS:
            freq = f0 * h * math.sqrt((1.0 + B * h * h) / (1.0 + B))
            if freq >= SAMPLE_RATE * 0.45:
                continue
            omega = 2.0 * math.pi * freq / SAMPLE_RATE
            vphase = note_rng.uniform(0.0, 2.0 * math.pi)
            vrm_partials.append((omega, vamp, 0.35, vphase))

        for i in range(start_sample, n_samples):
            t = (i - start_sample) / SAMPLE_RATE
            t_rem = (n_samples - 1 - i) / SAMPLE_RATE

            env = 1.0
            if t < attack_sec:
                env *= t / attack_sec
            if t_rem < release_sec:
                env *= max(0.0, t_rem / release_sec)

            sample = 0.0
            for omega, amp, decay, phase in partials:
                sample += amp * math.exp(-t * decay) * math.sin(omega * (i - start_sample) + phase)

            # Sympathetic VRM blooms slightly after hammer strike
            vrm_env = min(1.0, t / 0.025)
            if t_rem < release_sec:
                vrm_env *= max(0.0, t_rem / release_sec)
            vrm_sample = 0.0
            for omega, vamp, vdecay, vphase in vrm_partials:
                vrm_sample += vamp * math.exp(-t * vdecay) * math.sin(omega * (i - start_sample) + vphase)

            buf[i] += bass_weight * (env * sample + vrm_env * vrm_sample)

    max_abs = max((abs(x) for x in buf), default=0.0)
    if max_abs > 1e-9:
        scale = peak_amp / max_abs
        buf = [x * scale for x in buf]

    return buf


def synthesize_full_range_piano_chord(
    midis: list[int],
    duration_sec: float,
    peak_amp: float = 0.60,
    stagger_sec: float = 0.008,
    a4_hz: float = A4_HZ,
) -> list[float]:
    """Synthesize a realistic full-88-key (A0-C8) acoustic/CLP-845 grand piano chord.

    Models register-authentic grand piano physics:
    - Railsback stretch tuning (-0.50c/semi below C3, +1.25c/semi above E5 -> +40c at C8)
    - Two-bridge stiff-string inharmonicity B(m) (copper-wound bass m<=43, short treble wire m>43)
    - Weak sub-C2 soundboard H1 radiation (m<36) with strong stiff-string H2..H7 partials
    - High-treble (m>=96, octave 7-8) short undamped wire fast decay (~1.9-2.3/s) & sparse partials
    - Sympathetic VRM resonance on low/mid strings
    """
    n_samples = int(round(duration_sec * SAMPLE_RATE))
    buf = [0.0] * n_samples
    attack_sec = 0.008
    release_sec = 0.040

    for idx, midi in enumerate(midis):
        note_rng = random.Random(2000 + midi * 37)
        if midi < 48:
            stretch_cents = -0.50 * (48 - midi)
        elif midi > 76:
            stretch_cents = 1.25 * (midi - 76)
        else:
            stretch_cents = 0.0

        f0 = midi_to_hz(midi, a4_hz, stretch_cents)
        if midi <= 43:
            B = 0.00012 * (2.0 ** ((43 - midi) / 14.0))
        else:
            B = 0.00012 * (2.0 ** ((midi - 43) / 10.5))

        start_sample = int(round(idx * stagger_sec * SAMPLE_RATE))
        if midi < 36:
            note_weight = 1.25
        elif midi < 54:
            note_weight = 1.15
        elif midi >= 96:
            note_weight = 1.0
        else:
            note_weight = 0.90

        partials = []
        if midi >= 96:
            # High treble strings (octave 7-8): short stiff wire, 1-2 partials below Nyquist, fast decay
            treble_decay = 1.85 + 0.04 * (midi - 96)
            for h, base_amp in ((1, 1.00), (2, 0.22)):
                freq = f0 * h * math.sqrt((1.0 + B * h * h) / (1.0 + B))
                if freq >= SAMPLE_RATE * 0.45:
                    continue
                omega = 2.0 * math.pi * freq / SAMPLE_RATE
                phase = note_rng.uniform(0.0, 2.0 * math.pi)
                partials.append((omega, base_amp, treble_decay * (1.0 + 0.35 * (h - 1)), phase))
        else:
            base_decay = 0.34 if midi < 48 else (0.50 if midi < 72 else 0.78)
            slope_decay = 0.18 if midi < 48 else (0.26 if midi < 72 else 0.32)
            for h, base_amp in CLP845_HARMONICS:
                amp = base_amp
                if midi < 36 and h == 1:
                    # Realistic weak acoustic soundboard H1 radiation below C2 (missing/weak fundamental)
                    amp *= 0.28 if midi <= 28 else 0.42
                elif midi <= 42 and h == 1:
                    amp *= 0.58
                elif midi in (47, 59):
                    if h == 1:
                        amp *= 0.62
                    elif h == 3:
                        amp *= 1.35
                freq = f0 * h * math.sqrt((1.0 + B * h * h) / (1.0 + B))
                if freq >= SAMPLE_RATE * 0.45:
                    continue
                omega = 2.0 * math.pi * freq / SAMPLE_RATE
                phase = note_rng.uniform(0.0, 2.0 * math.pi)
                partials.append((omega, amp, base_decay + slope_decay * h, phase))

        vrm_partials = []
        if midi < 84:
            for h, vamp in CLP845_VRM_PARTIALS:
                freq = f0 * h * math.sqrt((1.0 + B * h * h) / (1.0 + B))
                if freq >= SAMPLE_RATE * 0.45:
                    continue
                omega = 2.0 * math.pi * freq / SAMPLE_RATE
                vphase = note_rng.uniform(0.0, 2.0 * math.pi)
                vrm_partials.append((omega, vamp * 0.85, 0.38, vphase))

        for i in range(start_sample, n_samples):
            t = (i - start_sample) / SAMPLE_RATE
            t_rem = (n_samples - 1 - i) / SAMPLE_RATE

            env = 1.0
            if t < attack_sec:
                env *= t / attack_sec
            if t_rem < release_sec:
                env *= max(0.0, t_rem / release_sec)

            sample = 0.0
            for omega, amp, decay, phase in partials:
                sample += amp * math.exp(-t * decay) * math.sin(omega * (i - start_sample) + phase)

            if vrm_partials:
                vrm_env = min(1.0, t / 0.025)
                if t_rem < release_sec:
                    vrm_env *= max(0.0, t_rem / release_sec)
                vrm_sample = 0.0
                for omega, vamp, vdecay, vphase in vrm_partials:
                    vrm_sample += vamp * math.exp(-t * vdecay) * math.sin(omega * (i - start_sample) + vphase)
                buf[i] += note_weight * (env * sample + vrm_env * vrm_sample)
            else:
                buf[i] += note_weight * env * sample

    max_abs = max((abs(x) for x in buf), default=0.0)
    if max_abs > 1e-9:
        scale = peak_amp / max_abs
        buf = [x * scale for x in buf]

    return buf


def synthesize_room_noise(duration_sec: float, target_rms: float = 0.055, seed: int = 42) -> list[float]:
    """Synthesize a deterministic broadband + low-mid ambient room noise burst (above 1.4% RMS gate)."""
    rng = random.Random(seed)
    n_samples = int(round(duration_sec * SAMPLE_RATE))
    buf = [0.0] * n_samples
    fade_samples = int(round(0.020 * SAMPLE_RATE))

    lp = 0.0
    for i in range(n_samples):
        white = rng.uniform(-1.0, 1.0)
        # Gentle 1-pole low-pass tinting to mimic ambient room/desk thump broadband noise
        lp = 0.55 * white + 0.45 * lp
        env = 1.0
        if i < fade_samples:
            env = i / max(1, fade_samples)
        elif i >= n_samples - fade_samples:
            env = (n_samples - 1 - i) / max(1, fade_samples)
        buf[i] = lp * env

    rms = math.sqrt(sum(x * x for x in buf) / max(1, n_samples))
    if rms > 1e-9:
        scale = target_rms / rms
        buf = [max(-0.95, min(0.95, x * scale)) for x in buf]
    return buf


def synthesize_out_of_band_noise(
    duration_sec: float,
    target_rms: float = 0.08,
    seed: int = 99,
) -> list[float]:
    """Synthesize heavy 30 Hz cabinet/pedal thump + >=6000 Hz high-frequency hiss (strictly outside 48-4500 Hz)."""
    rng = random.Random(seed)
    n_samples = int(round(duration_sec * SAMPLE_RATE))
    fade_samples = int(round(0.050 * SAMPLE_RATE))
    hiss_freqs = [6000.0 + i * 317.0 for i in range(12)]
    hiss_phases = [rng.uniform(0.0, 2.0 * math.pi) for _ in hiss_freqs]
    hiss_scale = 1.0 / math.sqrt(len(hiss_freqs))

    buf = [0.0] * n_samples
    for i in range(n_samples):
        t = i / SAMPLE_RATE
        env = 1.0
        if i < fade_samples:
            env = 0.5 * (1.0 - math.cos(math.pi * i / max(1, fade_samples)))
        elif i >= n_samples - fade_samples:
            env = 0.5 * (1.0 - math.cos(math.pi * (n_samples - 1 - i) / max(1, fade_samples)))
        thump = math.sin(2.0 * math.pi * 30.0 * t)
        hiss = sum(
            math.sin(2.0 * math.pi * freq * t + phase)
            for freq, phase in zip(hiss_freqs, hiss_phases)
        ) * hiss_scale
        buf[i] = env * (0.72 * thump + 0.72 * hiss)

    rms = math.sqrt(sum(x * x for x in buf) / max(1, n_samples))
    if rms > 1e-9:
        scale = target_rms / rms
        buf = [max(-0.95, min(0.95, x * scale)) for x in buf]
    return buf


def silence(duration_sec: float) -> list[float]:
    return [0.0] * int(round(duration_sec * SAMPLE_RATE))


def write_wav(path: str, samples: list[float]) -> dict:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pcm = bytearray(len(samples) * 2)
    sum_sq = 0.0
    max_abs = 0.0
    for i, s in enumerate(samples):
        clamped = max(-1.0, min(1.0, s))
        sum_sq += clamped * clamped
        if abs(clamped) > max_abs:
            max_abs = abs(clamped)
        struct.pack_into("<h", pcm, i * 2, int(round(clamped * 32767.0)))

    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm)

    rms = math.sqrt(sum_sq / max(1, len(samples)))
    return {
        "path": path,
        "duration_sec": len(samples) / SAMPLE_RATE,
        "peak": max_abs,
        "overall_rms": rms,
    }


def generate_all() -> list[dict]:
    results = []

    # 1. C -> G -> Am -> F clean block progression
    prog_samples = (
        silence(0.40)
        + synthesize_chord([60, 64, 67], 1.05, peak_amp=0.58)        # C  (C4 E4 G4)
        + silence(0.35)
        + synthesize_chord([55, 59, 62, 67], 1.05, peak_amp=0.58)    # G  (G3 B3 D4 G4)
        + silence(0.35)
        + synthesize_chord([57, 60, 64], 1.05, peak_amp=0.58)        # Am (A3 C4 E4)
        + silence(0.35)
        + synthesize_chord([53, 57, 60, 65], 1.05, peak_amp=0.58)    # F  (F3 A3 C4 F4)
        + silence(0.60)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "progression_c_g_am_f.wav"), prog_samples))

    # 2. Wrong chord (Dm) then right chord (C)
    wrong_right = (
        silence(0.35)
        + synthesize_chord([62, 65, 69], 1.15, peak_amp=0.58)        # Dm (D4 F4 A4)
        + silence(0.35)
        + synthesize_chord([60, 64, 67], 1.15, peak_amp=0.58)        # C  (C4 E4 G4)
        + silence(1.50)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "wrong_then_right.wav"), wrong_right))

    # 3. Slash chord test: G (bass G3) -> wrong_bass for G/B, then G/B (bass B2) -> match
    slash_samples = (
        silence(0.35)
        + synthesize_chord([55, 59, 62], 1.15, peak_amp=0.58)        # G   (G3 B3 D4)
        + silence(0.35)
        + synthesize_chord([47, 55, 59, 62], 1.15, peak_amp=0.58)    # G/B (B2 G3 B3 D4)
        + silence(1.50)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "slash_g_over_b.wav"), slash_samples))

    # 4. Very quiet C chord for testing Mic Gain Boost (RMS ~0.6% at 1x -> ~2.4%+ at 4x)
    quiet_c = (
        silence(0.25)
        + synthesize_chord([60, 64, 67], 1.60, peak_amp=0.022)       # Quiet C (~0.7% RMS)
        + silence(0.25)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "quiet_c_chord.wav"), quiet_c))

    # 5. Yamaha CLP-845 CFX+VRM progression (C -> G -> Am -> F with rich bass & bright overtones)
    clp845_prog = (
        silence(0.40)
        + synthesize_clp845_chord([48, 60, 64, 67], 1.10, peak_amp=0.60)  # C  (C3 C4 E4 G4)
        + silence(0.35)
        + synthesize_clp845_chord([43, 55, 59, 62], 1.10, peak_amp=0.60)  # G  (G2 G3 B3 D4) - bright B3 H3 tests no Gmaj7
        + silence(0.35)
        + synthesize_clp845_chord([45, 57, 60, 64], 1.10, peak_amp=0.60)  # Am (A2 A3 C4 E4)
        + silence(0.35)
        + synthesize_clp845_chord([41, 53, 57, 60], 1.10, peak_amp=0.60)  # F  (F2 F3 A3 C4) - sub-93Hz F2 bass
        + silence(0.80)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "clp845_cfx_vrm_progression.wav"), clp845_prog))

    # 6. Broken/arpeggiated C (C4 @ 0s, E4 @ +320ms, G4 @ +640ms sustaining to 2.1s),
    #    then 0.45s silence, then simultaneous block C4+E4+G4 (1.25s)
    arp_then_block = (
        silence(0.30)
        + synthesize_arpeggio([(60, 0.00), (64, 0.32), (67, 0.64)], 2.10, peak_amp=0.58)
        + silence(0.45)
        + synthesize_chord([60, 64, 67], 1.25, peak_amp=0.58, stagger_sec=0.008)
        + silence(1.70)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "arpeggio_then_block_c.wav"), arp_then_block))

    # 7. Broken/arpeggiated C only (for verifying Broken / Any Timing mode accepts arpeggios)
    arp_only = (
        silence(0.30)
        + synthesize_arpeggio([(60, 0.00), (64, 0.32), (67, 0.64)], 2.10, peak_amp=0.58)
        + silence(1.80)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "arpeggio_c_only.wav"), arp_only))

    # 8. Sticky Last Recognized Chord & Anti-Flicker fixture:
    #    0.30-1.15s: clean block C
    #    1.15-2.00s: silence (sticky C held + screenshot window)
    #    2.00-2.40s: broadband room noise burst (>1.4% RMS gate) -> sticky C held
    #    2.40-2.45s: brief gap
    #    2.45-2.85s: single stray note blip F#4 (MIDI 66, >1.4% RMS gate) -> sticky C held
    #    2.85-3.20s: silence -> sticky C held
    #    3.20-4.40s: clean block Dm (D4+F4+A4) -> smoothly updates detector to Dm
    #    4.40-6.40s: silence
    sticky_test = (
        silence(0.30)
        + synthesize_chord([60, 64, 67], 0.85, peak_amp=0.58)             # C  (0.30-1.15s)
        + silence(0.85)                                                    # Silence (1.15-2.00s)
        + synthesize_room_noise(0.40, target_rms=0.055, seed=42)          # Room noise burst (2.00-2.40s)
        + silence(0.05)                                                    # Gap (2.40-2.45s)
        + synthesize_chord([66], 0.40, peak_amp=0.38)                      # Stray single note F#4 (2.45-2.85s)
        + silence(0.35)                                                    # Silence (2.85-3.20s)
        + synthesize_chord([62, 65, 69], 1.20, peak_amp=0.58)             # Dm (3.20-4.40s)
        + silence(2.00)                                                    # Silence (4.40-6.40s)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "sticky_noise_test.wav"), sticky_test))

    # 9. Mic Bandpass Filter (48-4500 Hz, 7-stage) & Brief-Burst (< T) Flicker Rejection fixture:
    #    0.30-1.15s: clean block C -> advances Step 1 to G and pins sticky C
    #    1.15-1.55s: silence
    #    1.55-2.15s: heavy 30 Hz cabinet/pedal thump + >=6000 Hz hiss (0.08 unfiltered RMS -> <1.4% filtered)
    #    2.15-2.45s: silence
    #    2.45-2.56s: brief 110ms loud accidental chord blip F#m (F#4+A4+C#5, < T=220ms) -> 0 flickers
    #    2.56-3.00s: silence
    #    3.00-4.15s: clean sustained block G -> confirms after T, lights keys/pills, advances Step 2 -> Step 3 (Am)
    #    4.15-6.00s: trailing silence
    filter_and_brief = (
        silence(0.30)
        + synthesize_chord([60, 64, 67], 0.85, peak_amp=0.58)             # C  (0.30-1.15s)
        + silence(0.40)                                                    # Silence (1.15-1.55s)
        + synthesize_out_of_band_noise(0.60, target_rms=0.08, seed=99)    # 30Hz+6000Hz (1.55-2.15s)
        + silence(0.30)                                                    # Silence (2.15-2.45s)
        + synthesize_chord([66, 69, 73], 0.11, peak_amp=0.62, stagger_sec=0.003)  # 110ms F#m blip (2.45-2.56s)
        + silence(0.44)                                                    # Silence (2.56-3.00s)
        + synthesize_chord([55, 59, 62, 67], 1.15, peak_amp=0.58)         # G  (3.00-4.15s)
        + silence(1.85)                                                    # Silence (4.15-6.00s)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "filter_and_brief_burst_test.wav"), filter_and_brief))

    # 10. Full 88-key Piano Height Progression (A0-C8, CLP-845 + Railsback stretch):
    #     0.30-1.30s: Low Am         (A1-C2-E2: MIDI 33, 36, 40)
    #     1.65-2.65s: Wide 5-oct C   (C1+G1 + E5+G5+C6: MIDI 24, 31, 76, 79, 84)
    #     3.00-4.00s: High F to C8   (F7-A7-C8: MIDI 101, 105, 108 with +31/+36/+40c Railsback stretch)
    #     4.35-5.35s: Low Slash G/B  (B1 + G4+B4+D5: MIDI 35, 67, 71, 74)
    full_range_prog = (
        silence(0.30)
        + synthesize_full_range_piano_chord([33, 36, 40], 1.00, peak_amp=0.60)          # Low Am (A1-C2-E2)
        + silence(0.35)
        + synthesize_full_range_piano_chord([24, 31, 76, 79, 84], 1.00, peak_amp=0.60)  # Wide 5-oct C (C1+G1+E5+G5+C6)
        + silence(0.35)
        + synthesize_full_range_piano_chord([101, 105, 108], 1.00, peak_amp=0.62)       # High F up to C8 (+40c stretch)
        + silence(0.35)
        + synthesize_full_range_piano_chord([35, 67, 71, 74], 1.00, peak_amp=0.60)      # Low Slash G/B (B1+G4+B4+D5)
        + silence(0.50)
    )
    results.append(write_wav(os.path.join(FIXTURES_DIR, "full_piano_height_progression.wav"), full_range_prog))

    return results


if __name__ == "__main__":
    for info in generate_all():
        print(
            f"Generated {os.path.basename(info['path'])}: "
            f"{info['duration_sec']:.2f}s, peak={info['peak']:.3f}, rms={info['overall_rms']:.4f}"
        )
