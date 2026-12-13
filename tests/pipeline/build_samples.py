#!/usr/bin/env python3
"""Build real-piano composite WAV test samples for the stage-by-stage audio pipeline suite.

Sources (lossless, openly licensed real acoustic grand piano recordings):
1. Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit FLAC, CC-BY 3.0)
   Author: Alexander Holm; SFZ/FLAC mirror: https://github.com/sfzinstruments/SalamanderGrandPiano
   Includes real Yamaha C5 notes (velocity v12), sympathetic resonance layers (harmL*),
   and real damper pedal thump (pedalD1.flac).
2. University of Iowa Electronic Music Studios MIS Piano (Steinway & Sons Model B,
   44.1 kHz 16-bit AIFF, unrestricted public use: https://theremin.music.uiowa.edu/mispiano.html)
   Chromatically sampled (every MIDI key recorded natively with zero pitch shifting).

All outputs are deterministic 48 kHz, 16-bit signed PCM mono WAV files in ./samples/.
"""

import ctypes
import hashlib
import json
import math
import os
import random
import struct
import tempfile
import urllib.parse
import urllib.request
import wave

SAMPLE_RATE = 48000
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SAMPLES_DIR = os.path.join(SCRIPT_DIR, "samples")
RAW_CACHE_DIR = os.environ.get(
    "PIANO_RAW_CACHE_DIR",
    os.path.join(tempfile.gettempdir(), "piano_pipeline_raw_cache"),
)

SALAMANDER_BASE = (
    "https://raw.githubusercontent.com/sfzinstruments/SalamanderGrandPiano/master/Samples/"
)
UIOWA_BASE = "https://theremin.music.uiowa.edu/sound%20files/MIS/Piano_Other/piano/"

# Salamander Grand Piano v3 minor-third anchors across A0..F#6 (MIDI -> filename)
SALAMANDER_ANCHORS = {
    21: "A0v12.flac",
    24: "C1v12.flac",
    27: "D#1v12.flac",
    30: "F#1v12.flac",
    33: "A1v12.flac",
    36: "C2v12.flac",
    39: "D#2v12.flac",
    42: "F#2v12.flac",
    45: "A2v12.flac",
    48: "C3v12.flac",
    51: "D#3v12.flac",
    54: "F#3v12.flac",
    57: "A3v12.flac",
    60: "C4v12.flac",
    63: "D#4v12.flac",
    66: "F#4v12.flac",
    69: "A4v12.flac",
    72: "C5v12.flac",
    84: "C6v12.flac",
    87: "D#6v12.flac",
    90: "F#6v12.flac",
}

SALAMANDER_EXTRAS = {
    "pedal_down": "pedalD1.flac",
    "harm_c3": "harmLC3.flac",
    "harm_f#2": "harmLF#2.flac",
    "harm_a2": "harmLA2.flac",
    "harm_f#3": "harmLF#3.flac",
}

# UIowa Steinway Model B native chromatic notes (ZERO pitch shifting).
# Note: Upstream UIowa Piano.mf.{G7,A7,B7,C8} are shifted ~1 semitone flat (-50..-67c);
# Piano.ff.{F7,A7,C8} are pitch-verified (+18..+46c authentic Steinway Railsback stretch).
UIOWA_NOTES = {
    24: "Piano.mf.C1.aiff",
    31: "Piano.mf.G1.aiff",
    35: "Piano.mf.B1.aiff",
    36: "Piano.mf.C2.aiff",
    40: "Piano.mf.E2.aiff",
    47: "Piano.mf.B2.aiff",
    50: "Piano.mf.D3.aiff",
    55: "Piano.mf.G3.aiff",
    59: "Piano.mf.B3.aiff",
    60: "Piano.mf.C4.aiff",
    62: "Piano.mf.D4.aiff",
    67: "Piano.mf.G4.aiff",
    71: "Piano.mf.B4.aiff",
    74: "Piano.mf.D5.aiff",
    84: "Piano.mf.C6.aiff",
    88: "Piano.mf.E6.aiff",
    91: "Piano.mf.G6.aiff",
    101: "Piano.ff.F7.aiff",
    105: "Piano.ff.A7.aiff",
    108: "Piano.ff.C8.aiff",
}


# ---------------------------------------------------------------------------
# Native libsndfile + libsoxr bindings via ctypes (zero pip dependencies)
# ---------------------------------------------------------------------------
class SF_INFO(ctypes.Structure):
    _fields_ = [
        ("frames", ctypes.c_int64),
        ("samplerate", ctypes.c_int),
        ("channels", ctypes.c_int),
        ("format", ctypes.c_int),
        ("sections", ctypes.c_int),
        ("seekable", ctypes.c_int),
    ]


_sndfile = ctypes.CDLL("libsndfile.so.1")
_sndfile.sf_open.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.POINTER(SF_INFO)]
_sndfile.sf_open.restype = ctypes.c_void_p
_sndfile.sf_readf_float.argtypes = [
    ctypes.c_void_p,
    ctypes.POINTER(ctypes.c_float),
    ctypes.c_int64,
]
_sndfile.sf_readf_float.restype = ctypes.c_int64
_sndfile.sf_close.argtypes = [ctypes.c_void_p]
_sndfile.sf_close.restype = ctypes.c_int

_soxr = ctypes.CDLL("libsoxr.so.0")
# soxr_oneshot(double irate, double orate, unsigned num_channels,
#   void const * in, size_t ilen, size_t * idone,
#   void * out, size_t olen, size_t * odone,
#   soxr_io_spec_t const * io_spec, soxr_quality_spec_t const * q_spec,
#   soxr_runtime_spec_t const * r_spec)
_soxr.soxr_oneshot.argtypes = [
    ctypes.c_double,
    ctypes.c_double,
    ctypes.c_uint,
    ctypes.c_void_p,
    ctypes.c_size_t,
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.c_void_p,
    ctypes.c_size_t,
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.c_void_p,
    ctypes.c_void_p,
    ctypes.c_void_p,
]
_soxr.soxr_oneshot.restype = ctypes.c_char_p


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def download_cached(url: str, cache_name: str) -> str:
    os.makedirs(RAW_CACHE_DIR, exist_ok=True)
    dst = os.path.join(RAW_CACHE_DIR, cache_name)
    if not os.path.exists(dst) or os.path.getsize(dst) == 0:
        req = urllib.request.Request(url, headers={"User-Agent": "piano-chord-trainer-dsp-tests/1.0"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read()
        with open(dst, "wb") as f:
            f.write(data)
    return dst


def read_audio_mono(path: str, max_sec: float = 4.0) -> tuple[list[float], int]:
    """Decode FLAC/AIFF/WAV via libsndfile and sum stereo cleanly to mono."""
    info = SF_INFO()
    handle = _sndfile.sf_open(path.encode("utf-8"), 0x10, ctypes.byref(info))
    if not handle:
        raise RuntimeError(f"libsndfile failed to open {path}")
    try:
        n_frames = min(info.frames, int(round(max_sec * info.samplerate)))
        buf = (ctypes.c_float * (n_frames * info.channels))()
        read_n = _sndfile.sf_readf_float(handle, buf, n_frames)
        ch = info.channels
        if ch == 1:
            mono = [buf[i] for i in range(read_n)]
        else:
            inv_ch = 1.0 / ch
            mono = [
                sum(buf[i * ch + c] for c in range(ch)) * inv_ch
                for i in range(read_n)
            ]
        return mono, info.samplerate
    finally:
        _sndfile.sf_close(handle)


def resample_soxr(samples: list[float], in_rate: float, out_rate: float) -> list[float]:
    """High-quality sinc resampling (and optional pitch transposition) via libsoxr."""
    if abs(in_rate - out_rate) < 1e-6:
        return list(samples)
    ilen = len(samples)
    olen = int(math.ceil(ilen * (out_rate / in_rate))) + 64
    in_arr = (ctypes.c_float * ilen)(*samples)
    out_arr = (ctypes.c_float * olen)()
    idone = ctypes.c_size_t(0)
    odone = ctypes.c_size_t(0)
    err = _soxr.soxr_oneshot(
        float(in_rate),
        float(out_rate),
        1,
        ctypes.byref(in_arr),
        ilen,
        ctypes.byref(idone),
        ctypes.byref(out_arr),
        olen,
        ctypes.byref(odone),
        None,
        None,
        None,
    )
    if err:
        raise RuntimeError(f"soxr_oneshot failed: {err.decode('utf-8', errors='replace')}")
    return [out_arr[i] for i in range(odone.value)]


def trim_leading_silence(samples: list[float], sr: int, thresh_ratio: float = 0.025, pre_ms: float = 3.0) -> list[float]:
    """Align hammer-strike onset by trimming leading dead air before real acoustic attack."""
    if not samples:
        return samples
    peak = max(abs(x) for x in samples)
    if peak < 1e-6:
        return samples
    thresh = peak * thresh_ratio
    onset_idx = 0
    for i, x in enumerate(samples):
        if abs(x) >= thresh:
            onset_idx = i
            break
    pre_samples = int(round((pre_ms / 1000.0) * sr))
    start = max(0, onset_idx - pre_samples)
    out = samples[start:]
    # Smooth 1.5ms fade-in to prevent click at splice start
    fade_n = min(len(out), int(round(0.0015 * sr)))
    for i in range(fade_n):
        out[i] *= 0.5 * (1.0 - math.cos(math.pi * i / fade_n))
    return out


def normalize_peak(samples: list[float], target_peak: float = 0.72) -> list[float]:
    peak = max((abs(x) for x in samples), default=0.0)
    if peak < 1e-9:
        return samples
    g = target_peak / peak
    return [x * g for x in samples]


def rms_of(samples: list[float]) -> float:
    if not samples:
        return 0.0
    return math.sqrt(sum(x * x for x in samples) / len(samples))


def slice_with_envelope(samples: list[float], duration_sec: float, release_sec: float = 0.045) -> list[float]:
    n = int(round(duration_sec * SAMPLE_RATE))
    out = [samples[i] if i < len(samples) else 0.0 for i in range(n)]
    rel_n = min(n, int(round(release_sec * SAMPLE_RATE)))
    for i in range(rel_n):
        idx = n - rel_n + i
        out[idx] *= 0.5 * (1.0 + math.cos(math.pi * i / rel_n))
    return out


def trim_robust_onset(samples: list[float], sr: int, pre_ms: float = 3.0) -> list[float]:
    """Align hammer-strike onset robustly using 5ms RMS, ignoring pre-strike noise clicks."""
    win = max(1, int(round(0.005 * sr)))
    hop = max(1, int(round(0.001 * sr)))
    limit = min(len(samples) - win, int(round(1.8 * sr)))
    if limit <= 0:
        return list(samples)
    ps = [0.0] * (limit + win + 1)
    for i in range(limit + win):
        x = samples[i]
        ps[i + 1] = ps[i] + x * x
    rms_vals = [(i, math.sqrt((ps[i + win] - ps[i]) / win)) for i in range(0, limit, hop)]
    pk_i, pk_r = max(rms_vals, key=lambda t: t[1])
    if pk_r < 1e-6:
        return list(samples)
    onset_i = next((i for i, r in rms_vals if r >= pk_r * 0.20), pk_i)
    start_search = max(0, onset_i - int(0.025 * sr))
    pk_abs = max(abs(samples[j]) for j in range(start_search, min(len(samples), pk_i + win)))
    exact_i = onset_i
    for j in range(start_search, onset_i):
        if abs(samples[j]) >= pk_abs * 0.04:
            exact_i = j
            break
    start = max(0, exact_i - int(round((pre_ms / 1000.0) * sr)))
    out = samples[start:]
    fade_n = min(len(out), int(round(0.0015 * sr)))
    for i in range(fade_n):
        out[i] *= 0.5 * (1.0 - math.cos(math.pi * i / fade_n))
    return out


def apply_biquad_hp2(samples: list[float], cutoff_hz: float, q: float = 0.70710678) -> list[float]:
    """2nd-order Butterworth highpass filter (simulates smartphone MEMS mic bass rolloff)."""
    w0 = 2.0 * math.pi * cutoff_hz / SAMPLE_RATE
    cw = math.cos(w0)
    sw = math.sin(w0)
    alpha = sw / (2.0 * q)
    a0 = 1.0 + alpha
    b0 = ((1.0 + cw) * 0.5) / a0
    b1 = (-(1.0 + cw)) / a0
    b2 = ((1.0 + cw) * 0.5) / a0
    a1 = (-2.0 * cw) / a0
    a2 = (1.0 - alpha) / a0
    out = [0.0] * len(samples)
    z1 = z2 = 0.0
    for i, x in enumerate(samples):
        y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        out[i] = y
    return out


class RealPianoBank:
    def __init__(self):
        self.sources_manifest = []
        self._salamander_cache = {}
        self._uiowa_cache = {}
        self._extra_cache = {}
        self._full_range_cache = {}

    def _record_source(self, collection: str, label: str, url: str, path: str, license_str: str):
        self.sources_manifest.append({
            "collection": collection,
            "label": label,
            "url": url,
            "sha256": sha256_file(path),
            "license": license_str,
        })

    def load_salamander_note(self, midi: int) -> list[float]:
        """Load Yamaha C5 note; uses exact anchor or ±1 semitone SFZ sinc interpolation."""
        if midi in self._salamander_cache:
            return self._salamander_cache[midi]
        anchor_midi = min(SALAMANDER_ANCHORS.keys(), key=lambda a: abs(a - midi))
        semis = midi - anchor_midi
        if abs(semis) > 1:
            raise ValueError(f"No Salamander anchor within ±1 semitone for MIDI {midi}")
        fname = SALAMANDER_ANCHORS[anchor_midi]
        url = SALAMANDER_BASE + urllib.parse.quote(fname)
        local = download_cached(url, f"sal_{fname}")
        if not any(s["label"] == fname for s in self.sources_manifest):
            self._record_source(
                "Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit)",
                fname,
                url,
                local,
                "CC-BY 3.0 (Alexander Holm)",
            )
        mono, sr = read_audio_mono(local, max_sec=3.0)
        # Pitch shift by resampling input rate by 2^(semis/12) -> output 48 kHz
        effective_in_rate = sr * (2.0 ** (semis / 12.0))
        resampled = resample_soxr(mono, effective_in_rate, SAMPLE_RATE)
        trimmed = trim_leading_silence(resampled, SAMPLE_RATE)
        # Normalize single note RMS over first 400ms so chord voicings stay balanced
        win = trimmed[: int(0.4 * SAMPLE_RATE)]
        r = rms_of(win)
        if r > 1e-6:
            trimmed = [x * (0.14 / r) for x in trimmed]
        self._salamander_cache[midi] = trimmed
        return trimmed

    def load_salamander_extra(self, key: str) -> list[float]:
        if key in self._extra_cache:
            return self._extra_cache[key]
        fname = SALAMANDER_EXTRAS[key]
        url = SALAMANDER_BASE + urllib.parse.quote(fname)
        local = download_cached(url, f"sal_{fname}")
        if not any(s["label"] == fname for s in self.sources_manifest):
            self._record_source(
                "Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit)",
                fname,
                url,
                local,
                "CC-BY 3.0 (Alexander Holm)",
            )
        mono, sr = read_audio_mono(local, max_sec=2.5)
        resampled = resample_soxr(mono, sr, SAMPLE_RATE)
        trimmed = trim_leading_silence(resampled, SAMPLE_RATE, thresh_ratio=0.05, pre_ms=2.0)
        self._extra_cache[key] = trimmed
        return trimmed

    def load_uiowa_note(self, midi: int) -> list[float]:
        """Load native chromatic Steinway Model B recording (ZERO pitch shifting)."""
        if midi in self._uiowa_cache:
            return self._uiowa_cache[midi]
        fname = UIOWA_NOTES[midi]
        url = UIOWA_BASE + urllib.parse.quote(fname)
        local = download_cached(url, f"uiowa_{fname}")
        if not any(s["label"] == fname for s in self.sources_manifest):
            self._record_source(
                "University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit)",
                fname,
                url,
                local,
                "Public Domain / Unrestricted (L. Fritts, UIowa EMS)",
            )
        mono, sr = read_audio_mono(local, max_sec=3.0)
        resampled = resample_soxr(mono, sr, SAMPLE_RATE)
        trimmed = trim_leading_silence(resampled, SAMPLE_RATE)
        win = trimmed[: int(0.4 * SAMPLE_RATE)]
        r = rms_of(win)
        if r > 1e-6:
            trimmed = [x * (0.14 / r) for x in trimmed]
        self._uiowa_cache[midi] = trimmed
        return trimmed

    def load_full_range_note(self, source: str, midi: int) -> list[float]:
        """Load full-88-key note normalized by 50ms attack RMS=0.12 (preserves natural treble decay)."""
        key = (source, midi)
        if key in self._full_range_cache:
            return self._full_range_cache[key]
        if source == "salamander":
            anchor_midi = min(SALAMANDER_ANCHORS.keys(), key=lambda a: abs(a - midi))
            semis = midi - anchor_midi
            if abs(semis) > 1:
                raise ValueError(f"No Salamander anchor within ±1 semitone for MIDI {midi}")
            fname = SALAMANDER_ANCHORS[anchor_midi]
            url = SALAMANDER_BASE + urllib.parse.quote(fname)
            local = download_cached(url, f"sal_{fname}")
            if not any(s["label"] == fname for s in self.sources_manifest):
                self._record_source(
                    "Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit)",
                    fname,
                    url,
                    local,
                    "CC-BY 3.0 (Alexander Holm)",
                )
            mono, sr = read_audio_mono(local, max_sec=2.6)
            eff_in = sr * (2.0 ** (semis / 12.0))
            resampled = resample_soxr(mono, eff_in, SAMPLE_RATE)
        elif source == "uiowa":
            fname = UIOWA_NOTES[midi]
            url = UIOWA_BASE + urllib.parse.quote(fname)
            local = download_cached(url, f"uiowa_{fname}")
            if not any(s["label"] == fname for s in self.sources_manifest):
                self._record_source(
                    "University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit)",
                    fname,
                    url,
                    local,
                    "Public Domain / Unrestricted (L. Fritts, UIowa EMS)",
                )
            mono, sr = read_audio_mono(local, max_sec=2.6)
            resampled = resample_soxr(mono, sr, SAMPLE_RATE)
        else:
            raise ValueError(f"Unsupported piano source: {source}")

        trimmed = trim_robust_onset(resampled, SAMPLE_RATE)
        win50 = trimmed[: int(0.05 * SAMPLE_RATE)]
        r50 = rms_of(win50)
        if r50 > 1e-6:
            trimmed = [x * (0.12 / r50) for x in trimmed]
        self._full_range_cache[key] = trimmed
        return trimmed


def render_full_range_clip(
    bank: RealPianoBank,
    source: str,
    midis: list[int],
    weights: list[float],
    duration_sec: float = 1.8,
    attack_sec: float = 0.15,
    stagger_sec: float = 0.007,
    target_peak: float = 0.72,
    hp_cutoff_hz: float | None = None,
) -> list[float]:
    buf = [0.0] * int(round(duration_sec * SAMPLE_RATE))
    for idx, m in enumerate(midis):
        note = bank.load_full_range_note(source, m)
        t0 = attack_sec + idx * stagger_sec
        avail = max(0.05, duration_sec - t0 - 0.03)
        seg = slice_with_envelope(note, avail, release_sec=0.045)
        mix_into(buf, seg, t0, gain=weights[idx])
    if hp_cutoff_hz is not None:
        buf = apply_biquad_hp2(buf, hp_cutoff_hz)
    return normalize_peak(buf, target_peak)


def mix_into(dst: list[float], src: list[float], start_sec: float, gain: float = 1.0):
    start_i = int(round(start_sec * SAMPLE_RATE))
    end_i = min(len(dst), start_i + len(src))
    for i in range(max(0, start_i), end_i):
        dst[i] += src[i - start_i] * gain


def synth_sine(freq_hz: float, duration_sec: float, amp: float, phase: float = 0.0) -> list[float]:
    n = int(round(duration_sec * SAMPLE_RATE))
    w = 2.0 * math.pi * freq_hz / SAMPLE_RATE
    fade = min(n // 4, int(0.015 * SAMPLE_RATE))
    out = [0.0] * n
    for i in range(n):
        env = 1.0
        if i < fade:
            env = i / fade
        elif i >= n - fade:
            env = (n - 1 - i) / fade
        out[i] = amp * env * math.sin(w * i + phase)
    return out


def synth_broadband_room_noise(duration_sec: float, target_rms: float, seed: int = 101) -> list[float]:
    """Deterministic pink-ish room noise + subtle air hiss (no tonal pitch)."""
    rng = random.Random(seed)
    n = int(round(duration_sec * SAMPLE_RATE))
    out = [0.0] * n
    # Paul Kellet 3-stage pink approximation + white air floor
    b0 = b1 = b2 = 0.0
    fade = min(n // 4, int(0.025 * SAMPLE_RATE))
    for i in range(n):
        w = rng.uniform(-1.0, 1.0)
        b0 = 0.99765 * b0 + w * 0.0990460
        b1 = 0.96300 * b1 + w * 0.2965164
        b2 = 0.57000 * b2 + w * 1.0526913
        sample = (b0 + b1 + b2 + w * 0.45)
        env = 1.0
        if i < fade:
            env = i / fade
        elif i >= n - fade:
            env = (n - 1 - i) / fade
        out[i] = sample * env
    r = rms_of(out)
    if r > 1e-9:
        scale = target_rms / r
        out = [x * scale for x in out]
    return out


def synth_highpass_hiss(duration_sec: float, target_rms: float, seed: int = 202) -> list[float]:
    """Deterministic >4.5 kHz high-frequency mic hiss (2nd-order differenced noise + 5.5 kHz carrier)."""
    rng = random.Random(seed)
    n = int(round(duration_sec * SAMPLE_RATE))
    out = [0.0] * n
    prev1 = 0.0
    prev2 = 0.0
    fade = min(n // 4, int(0.020 * SAMPLE_RATE))
    w55 = 2.0 * math.pi * 5500.0 / SAMPLE_RATE
    w68 = 2.0 * math.pi * 6800.0 / SAMPLE_RATE
    for i in range(n):
        x = rng.uniform(-1.0, 1.0)
        # 2nd difference strongly emphasizes high frequencies (>4.5 kHz)
        hp = x - 2.0 * prev1 + prev2
        prev2 = prev1
        prev1 = x
        val = 0.45 * hp + 0.55 * math.sin(w55 * i) + 0.35 * math.sin(w68 * i + 0.7)
        env = 1.0
        if i < fade:
            env = i / fade
        elif i >= n - fade:
            env = (n - 1 - i) / fade
        out[i] = val * env
    r = rms_of(out)
    if r > 1e-9:
        scale = target_rms / r
        out = [x * scale for x in out]
    return out


def render_chord(bank: RealPianoBank, source: str, midis: list[int], duration_sec: float,
                 stagger_sec: float = 0.008, weights: list[float] | None = None,
                 release_sec: float = 0.045) -> list[float]:
    buf = [0.0] * int(round(duration_sec * SAMPLE_RATE))
    for idx, m in enumerate(midis):
        note = bank.load_salamander_note(m) if source == "salamander" else bank.load_uiowa_note(m)
        w = weights[idx] if weights else 1.0
        avail = max(0.05, duration_sec - idx * stagger_sec)
        clipped = slice_with_envelope(note, avail, release_sec=release_sec)
        mix_into(buf, clipped, idx * stagger_sec, gain=w)
    return buf


def write_wav_mono16(path: str, samples: list[float]):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    clamped = [max(-0.999, min(0.999, x)) for x in samples]
    pcm = struct.pack(f"<{len(clamped)}h", *(int(round(x * 32767.0)) for x in clamped))
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm)


def main():
    os.makedirs(SAMPLES_DIR, exist_ok=True)
    bank = RealPianoBank()
    clips_meta = []

    # -----------------------------------------------------------------------
    # 01: Real Yamaha C5 C major (with C2 65.4Hz bass) + 30Hz thump + 5.5kHz hiss
    # -----------------------------------------------------------------------
    c_dirty = render_chord(
        bank, "salamander", [36, 48, 55, 60, 64, 67], duration_sec=1.5,
        stagger_sec=0.007, weights=[1.15, 1.0, 0.95, 1.0, 1.0, 0.95]
    )
    c_dirty = normalize_peak(c_dirty, 0.56)
    # Add real Yamaha C5 pedal thump + calibrated 30 Hz cabinet rumble + 5.5 kHz mic hiss
    pedal = slice_with_envelope(bank.load_salamander_extra("pedal_down"), 0.45, release_sec=0.04)
    mix_into(c_dirty, pedal, 0.0, gain=0.45)
    mix_into(c_dirty, synth_sine(30.0, 1.5, 0.24), 0.0, gain=1.0)
    mix_into(c_dirty, synth_highpass_hiss(1.5, target_rms=0.14, seed=101), 0.0, gain=1.0)
    c_dirty = normalize_peak(c_dirty, 0.78)
    p01 = os.path.join(SAMPLES_DIR, "01_yamaha_c5_c_major_noisy.wav")
    write_wav_mono16(p01, c_dirty)
    clips_meta.append((
        "01_yamaha_c5_c_major_noisy.wav",
        "Yamaha C5 (Salamander v12) C major [C2,C3,G3,C4,E4,G4] + real pedalD1 thump + 30Hz rumble + >4.5kHz/5.5kHz hiss",
        1.5, rms_of(c_dirty), sha256_file(p01)
    ))

    # -----------------------------------------------------------------------
    # 02: Real Yamaha C5 G major with bright B3 (tests B3 H3=F#5 suppression -> G, not Gmaj7)
    # -----------------------------------------------------------------------
    g_h3 = render_chord(
        bank, "salamander", [43, 55, 59, 62, 67], duration_sec=1.5,
        stagger_sec=0.007, weights=[1.05, 0.95, 1.20, 0.95, 1.0]
    )
    # Add real Salamander sympathetic resonance layer + subtle 28 Hz cabinet thump
    harm_f2 = slice_with_envelope(bank.load_salamander_extra("harm_f#2"), 1.3, release_sec=0.05)
    mix_into(g_h3, harm_f2, 0.02, gain=0.12)
    mix_into(g_h3, synth_sine(28.0, 1.5, 0.14), 0.0, gain=1.0)
    g_h3 = normalize_peak(g_h3, 0.72)
    p02 = os.path.join(SAMPLES_DIR, "02_yamaha_c5_g_major_h3.wav")
    write_wav_mono16(p02, g_h3)
    clips_meta.append((
        "02_yamaha_c5_g_major_h3.wav",
        "Yamaha C5 (Salamander v12) G major [G2,G3,B3,D4,G4] + sympathetic resonance + 28Hz rumble (B3 H3=F#5 test)",
        1.5, rms_of(g_h3), sha256_file(p02)
    ))

    # -----------------------------------------------------------------------
    # 03: Real Steinway Model B (UIowa MIS native chromatic, 0 pitch shift) Slash G/B
    # -----------------------------------------------------------------------
    gb_slash = render_chord(
        bank, "uiowa", [47, 50, 55, 59, 62], duration_sec=1.5,
        stagger_sec=0.008, weights=[1.30, 0.95, 1.0, 1.0, 0.95]
    )
    gb_slash = normalize_peak(gb_slash, 0.70)
    p03 = os.path.join(SAMPLES_DIR, "03_steinway_slash_g_over_b.wav")
    write_wav_mono16(p03, gb_slash)
    clips_meta.append((
        "03_steinway_slash_g_over_b.wav",
        "Steinway Model B (UIowa MIS native chromatic, 0 pitch-shift) G/B [B2,D3,G3,B3,D4]",
        1.5, rms_of(gb_slash), sha256_file(p03)
    ))

    # -----------------------------------------------------------------------
    # 04: Real Steinway Model B full-compass C2 (65.4Hz) + C4 + G4 + E6 (1318.5Hz)
    #     + calibrated 28Hz/36Hz thump & 5000Hz/6500Hz hiss (Stage 0 -> Stage 1 passband/stopband benchmark)
    # -----------------------------------------------------------------------
    pb = render_chord(
        bank, "uiowa", [36, 60, 67, 88], duration_sec=1.5,
        stagger_sec=0.004, weights=[1.25, 1.0, 1.0, 1.15]
    )
    pb = normalize_peak(pb, 0.50)
    mix_into(pb, synth_sine(25.0, 1.5, 0.22), 0.0, gain=1.0)
    mix_into(pb, synth_sine(38.0, 1.5, 0.16, phase=0.5), 0.0, gain=1.0)
    mix_into(pb, synth_sine(5000.0, 1.5, 0.16, phase=0.2), 0.0, gain=1.0)
    mix_into(pb, synth_sine(6800.0, 1.5, 0.14, phase=1.1), 0.0, gain=1.0)
    pb = normalize_peak(pb, 0.78)
    p04 = os.path.join(SAMPLES_DIR, "04_steinway_passband_c2_e6.wav")
    write_wav_mono16(p04, pb)
    clips_meta.append((
        "04_steinway_passband_c2_e6.wav",
        "Steinway Model B (UIowa MIS native) C2(65.4Hz)+C4+G4+E6(1318.5Hz) + 25/38Hz thump + 5000/6800Hz hiss",
        1.5, rms_of(pb), sha256_file(p04)
    ))

    # -----------------------------------------------------------------------
    # 05: Pure room noise + rumble + hiss (Segment A: moderate -48dB; Segment B: quiet -67dB noise)
    # -----------------------------------------------------------------------
    noise_clip = [0.0] * int(round(2.4 * SAMPLE_RATE))
    # 0.0 - 1.2s: moderate broadband room noise + 32Hz HVAC rumble + 5.5kHz hiss
    mod_noise = synth_broadband_room_noise(1.15, target_rms=0.055, seed=42)
    mix_into(noise_clip, mod_noise, 0.02, gain=1.0)
    mix_into(noise_clip, synth_sine(32.0, 1.15, 0.18), 0.02, gain=1.0)
    mix_into(noise_clip, synth_highpass_hiss(1.15, target_rms=0.09, seed=43), 0.02, gain=1.0)
    # 1.25 - 2.35s: quiet broadband room noise (~1.45% RMS, peak FFT ~-66..-69 dB) to test quiet-noise crest gate!
    quiet_noise = synth_broadband_room_noise(1.10, target_rms=0.0145, seed=44)
    mix_into(noise_clip, quiet_noise, 1.25, gain=1.0)
    p05 = os.path.join(SAMPLES_DIR, "05_room_noise_and_hiss.wav")
    write_wav_mono16(p05, noise_clip)
    clips_meta.append((
        "05_room_noise_and_hiss.wav",
        "Broadband room noise + 32Hz HVAC rumble + >4.5kHz hiss (0-1.2s moderate, 1.25-2.35s quiet -68dB crest-gate test)",
        2.4, rms_of(noise_clip), sha256_file(p05)
    ))

    # -----------------------------------------------------------------------
    # 06: Temporal stability & anti-flicker stress test (5.6s, real Yamaha C5)
    #     0.20-1.40s: clean block C major (>T -> confirms)
    #     1.40-1.90s: silence (sticky C holds)
    #     1.90-2.40s: broadband room noise + 30Hz thump (0 flickers)
    #     2.50-2.61s: 110ms brief <T F major chord blip (0 flickers!)
    #     3.00-3.11s: 110ms stray single note F#4 (0 flickers!)
    #     3.50-4.70s: clean block G major (>T -> smoothly switches C -> G)
    # -----------------------------------------------------------------------
    temp_buf = [0.0] * int(round(5.6 * SAMPLE_RATE))
    c_blk = normalize_peak(render_chord(bank, "salamander", [48, 52, 60, 64, 67], 1.20, stagger_sec=0.008), 0.65)
    mix_into(temp_buf, c_blk, 0.20, gain=1.0)

    n_burst = synth_broadband_room_noise(0.48, target_rms=0.055, seed=77)
    mix_into(temp_buf, n_burst, 1.90, gain=1.0)
    mix_into(temp_buf, synth_sine(30.0, 0.48, 0.16), 1.90, gain=1.0)

    # Brief 110ms F major blip (shorter than T!)
    f_blip = normalize_peak(
        render_chord(bank, "salamander", [41, 53, 57, 60, 65], 0.11, stagger_sec=0.004, release_sec=0.025),
        0.60,
    )
    mix_into(temp_buf, f_blip, 2.50, gain=1.0)

    # Brief 110ms stray single note F#4 (MIDI 66)
    fs4_blip = normalize_peak(slice_with_envelope(bank.load_salamander_note(66), 0.11, release_sec=0.025), 0.55)
    mix_into(temp_buf, fs4_blip, 3.00, gain=1.0)

    # Clean block G major (1.20s)
    g_blk = normalize_peak(render_chord(bank, "salamander", [43, 55, 59, 62, 67], 1.20, stagger_sec=0.008), 0.65)
    mix_into(temp_buf, g_blk, 3.50, gain=1.0)

    p06 = os.path.join(SAMPLES_DIR, "06_yamaha_c5_temporal_blip_and_sticky.wav")
    write_wav_mono16(p06, temp_buf)
    clips_meta.append((
        "06_yamaha_c5_temporal_blip_and_sticky.wav",
        "Yamaha C5 temporal stress: block C (0.2-1.4s) -> silence -> noise+30Hz (1.9-2.38s) -> 110ms F blip (2.5s) -> 110ms F#4 stray (3.0s) -> block G (3.5-4.7s)",
        5.6, rms_of(temp_buf), sha256_file(p06)
    ))

    # -----------------------------------------------------------------------
    # 07: Real Yamaha C5 broken/arpeggiated C major (300ms stagger, pedal sustain)
    #     Rejects in Block mode, confirms in Broken mode!
    # -----------------------------------------------------------------------
    arp_buf = [0.0] * int(round(2.5 * SAMPLE_RATE))
    arp_notes = [(48, 0.20), (52, 0.50), (55, 0.80), (60, 1.10)]
    for midi, t0 in arp_notes:
        note = bank.load_salamander_note(midi)
        seg = slice_with_envelope(note, 2.30 - t0, release_sec=0.05)
        mix_into(arp_buf, seg, t0, gain=1.0)
    arp_buf = normalize_peak(arp_buf, 0.68)
    p07 = os.path.join(SAMPLES_DIR, "07_yamaha_c5_arpeggio_c.wav")
    write_wav_mono16(p07, arp_buf)
    clips_meta.append((
        "07_yamaha_c5_arpeggio_c.wav",
        "Yamaha C5 broken arpeggio C major: C3@0.2s, E3@0.5s, G3@0.8s, C4@1.1s sustaining to 2.3s",
        2.5, rms_of(arp_buf), sha256_file(p07)
    ))

    # -----------------------------------------------------------------------
    # 08: Real Yamaha C5 C -> G -> Am -> F progression with sympathetic resonance
    #     and realistic 80ms pedal/hand overlap between chords (5.4s)
    # -----------------------------------------------------------------------
    prog_buf = [0.0] * int(round(5.4 * SAMPLE_RATE))
    prog_chords = [
        ("C",  [48, 52, 60, 64, 67], 0.20, 1.18, "harm_c3"),
        ("G",  [43, 55, 59, 62, 67], 1.38, 1.18, "harm_f#2"),
        ("Am", [45, 52, 57, 60, 64], 2.56, 1.18, "harm_a2"),
        ("F",  [41, 53, 57, 60, 65], 3.74, 1.25, "harm_f#3"),
    ]
    for _name, midis, t0, dur, harm_key in prog_chords:
        ch = normalize_peak(render_chord(bank, "salamander", midis, dur, stagger_sec=0.008, release_sec=0.09), 0.65)
        mix_into(prog_buf, ch, t0, gain=1.0)
        h_layer = slice_with_envelope(bank.load_salamander_extra(harm_key), dur * 0.85, release_sec=0.05)
        mix_into(prog_buf, h_layer, t0 + 0.02, gain=0.08)
    # Subtle 30Hz cabinet/floor rumble throughout
    mix_into(prog_buf, synth_sine(30.0, 5.4, 0.08), 0.0, gain=1.0)
    prog_buf = normalize_peak(prog_buf, 0.72)
    p08 = os.path.join(SAMPLES_DIR, "08_yamaha_c5_clp845_progression.wav")
    write_wav_mono16(p08, prog_buf)
    clips_meta.append((
        "08_yamaha_c5_clp845_progression.wav",
        "Yamaha C5 C->G->Am->F progression with real sympathetic resonance + subtle 30Hz floor rumble",
        5.4, rms_of(prog_buf), sha256_file(p08)
    ))

    # -----------------------------------------------------------------------
    # 09-15: Full-88-Key Real-Piano Coverage (A0=27.5Hz through C8=4186Hz)
    # -----------------------------------------------------------------------
    full_range_specs = [
        (
            "09_yamaha_c5_low_a0_major.wav",
            "salamander",
            [21, 28, 33, 37],
            [1.20, 1.0, 1.0, 0.95],
            None,
            "Yamaha C5 (Salamander v12) bottom-of-piano A major [A0,E1,A1,C#2] (27.5-69.3 Hz)",
        ),
        (
            "10_steinway_low_c1_phonemic_hp85.wav",
            "uiowa",
            [24, 31, 40],
            [1.15, 1.0, 1.0],
            85.0,
            "Steinway Model B (UIowa MIS native) low C major [C1,G1,E2] + 85 Hz 2nd-order phone mic HPF (missing-fundamental sub-bass)",
        ),
        (
            "11_steinway_high_c6_triad.wav",
            "uiowa",
            [84, 88, 91],
            [1.10, 1.0, 1.0],
            None,
            "Steinway Model B (UIowa MIS native) high C major [C6,E6,G6] (1047-1568 Hz, hammer-thump resistance)",
        ),
        (
            "12_steinway_high_f7_c8_triad.wav",
            "uiowa",
            [101, 105, 108],
            [1.10, 1.0, 1.0],
            None,
            "Steinway Model B (UIowa MIS ff pitch-verified) top-of-piano F major [F7,A7,C8] (2794-4186 Hz, +45c Railsback stretch & 180ms decay)",
        ),
        (
            "13_yamaha_c5_wide_5oct_g.wav",
            "salamander",
            [31, 38, 83, 86, 91],
            [1.25, 1.10, 0.85, 0.85, 0.85],
            None,
            "Yamaha C5 (Salamander v12) 5-octave wide G major: LH [G1,D2] + RH [B5,D6,G6] (wide-voicing + sustain-tail subset guard)",
        ),
        (
            "14_steinway_wide_slash_g_b1.wav",
            "uiowa",
            [35, 67, 71, 74],
            [1.30, 0.95, 0.95, 0.95],
            None,
            "Steinway Model B (UIowa MIS native) sub-C2 slash G/B: LH [B1] (61.7 Hz) + RH [G4,B4,D5]",
        ),
        (
            "15_steinway_single_c1_adversarial.wav",
            "uiowa",
            [24],
            [1.0],
            None,
            "Steinway Model B (UIowa MIS native) isolated single note C1 (32.7 Hz, sub-C2 overtone single-note rejection)",
        ),
    ]
    for fname, src_kind, midis, weights, hp_hz, desc in full_range_specs:
        buf = render_full_range_clip(
            bank,
            src_kind,
            midis,
            weights,
            duration_sec=1.8,
            attack_sec=0.15,
            stagger_sec=0.007,
            target_peak=0.72,
            hp_cutoff_hz=hp_hz,
        )
        out_path = os.path.join(SAMPLES_DIR, fname)
        write_wav_mono16(out_path, buf)
        clips_meta.append((fname, desc, 1.8, rms_of(buf), sha256_file(out_path)))

    # Write SOURCES.md documenting exact provenance & SHA256 hashes
    md_lines = [
        "# Pipeline Test Audio Samples — Provenance & Manifest",
        "",
        "Generated deterministically by `build_samples.py` (`48 kHz`, 16-bit PCM mono WAV).",
        "",
        "## Real Acoustic Piano Source Recordings",
        "",
        "1. **Salamander Grand Piano v3** — Real recorded **Yamaha C5 Concert Grand Piano** (`48 kHz 24-bit` lossless FLAC, recorded with AKG C414 stereo pair 12 cm above the strings, plus sympathetic resonance `harmL*` and damper pedal `pedalD1`).",
        "   - Author: Alexander Holm",
        "   - License: CC-BY 3.0",
        "   - Upstream mirror: `https://github.com/sfzinstruments/SalamanderGrandPiano/tree/master/Samples`",
        "2. **University of Iowa Electronic Music Studios (MIS Piano)** — Real recorded **Steinway & Sons Model B Grand Piano** (`44.1 kHz 16-bit` lossless AIFF, chromatically sampled on every MIDI key with zero pitch-shifting; uses pitch-verified `Piano.ff.{F7,A7,C8}` in octave 7–8 because upstream `Piano.mf.{G7,A7,B7,C8}` are shifted ~1 semitone flat).",
        "   - Author: Lawrence Fritts, University of Iowa Electronic Music Studios",
        "   - License: Unrestricted / Public Domain (`may be downloaded and used for any projects without restrictions`)",
        "   - Upstream URL: `https://theremin.music.uiowa.edu/mispiano.html`",
        "",
        "## Generated Composite WAV Test Clips",
        "",
        "| File | Duration | RMS | Description | SHA-256 (prefix) |",
        "|------|----------|-----|-------------|------------------|",
    ]
    for fname, desc, dur, r, digest in clips_meta:
        md_lines.append(f"| `{fname}` | {dur:.1f}s | {r:.4f} | {desc} | `{digest[:16]}` |")

    md_lines.extend([
        "",
        "## Upstream Source File Checksums",
        "",
        "| Collection | File | License | SHA-256 (prefix) |",
        "|------------|------|---------|------------------|",
    ])
    for src in bank.sources_manifest:
        md_lines.append(
            f"| {src['collection']} | `{src['label']}` | {src['license']} | `{src['sha256'][:16]}` |"
        )
    md_lines.append("")

    with open(os.path.join(SAMPLES_DIR, "SOURCES.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines))

    # Also save machine-readable manifest.json
    with open(os.path.join(SAMPLES_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(
            {
                "sampleRate": SAMPLE_RATE,
                "clips": [
                    {"file": fn, "description": d, "durationSec": dur, "rms": round(r, 6), "sha256": dig}
                    for fn, d, dur, r, dig in clips_meta
                ],
                "sources": bank.sources_manifest,
            },
            f,
            indent=2,
        )

    print(f"Generated {len(clips_meta)} real-piano WAV clips in {SAMPLES_DIR}")
    for fn, _, dur, r, dig in clips_meta:
        print(f"  {fn:45s} {dur:4.1f}s  rms={r:.4f}  sha256={dig[:12]}")


if __name__ == "__main__":
    main()
