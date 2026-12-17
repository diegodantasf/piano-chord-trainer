"""Audio decoding, resampling, RMS metering, and rolling PCM ring buffer."""

from __future__ import annotations

import io
import os
import tempfile
from math import gcd

import librosa
import numpy as np
from scipy.signal import resample_poly
import soundfile as sf

from engine.piano_model import SAMPLE_RATE


def compute_rms_db(audio: np.ndarray) -> float:
    """Compute signal RMS level in dBFS."""
    if audio.size == 0:
        return -120.0
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64))))
    return float(20.0 * np.log10(max(rms, 1e-10)))


def normalize_for_piano_model(
    audio: np.ndarray,
    target_peak: float = 0.50,
    max_gain: float = 20.0,
    min_peak: float = 1e-4,
) -> np.ndarray:
    """Scale active phone-mic audio toward ByteDance's MAESTRO level with bounded gain."""
    arr = np.asarray(audio, dtype=np.float32)
    if arr.size == 0:
        return arr
    peak = float(np.max(np.abs(arr)))
    if peak < min_peak:
        return arr
    if peak < target_peak:
        gain = min(max_gain, target_peak / peak)
        return (arr * gain).astype(np.float32)
    if peak > 0.85:
        return (arr * (target_peak / peak)).astype(np.float32)
    return arr


def resample_if_needed(
    audio: np.ndarray,
    orig_sr: int,
    target_sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Resample 1-D float32 mono audio to target_sr."""
    arr = np.asarray(audio, dtype=np.float32)
    if arr.ndim > 1:
        arr = arr.mean(axis=1).astype(np.float32)
    if orig_sr == target_sr or arr.size == 0:
        return arr

    # Fast exact rational resampling for standard rates (48k/44.1k/32k -> 16k)
    g = gcd(orig_sr, target_sr)
    up = target_sr // g
    down = orig_sr // g
    if up <= 64 and down <= 64:
        return resample_poly(arr, up, down).astype(np.float32)
    return librosa.resample(arr, orig_sr=orig_sr, target_sr=target_sr).astype(np.float32)


def decode_pcm_bytes(data: bytes, fmt: str = "int16") -> np.ndarray:
    """Decode raw mono PCM bytes ('int16' or 'float32') into float32 in [-1, 1]."""
    fmt_norm = fmt.strip().lower()
    if fmt_norm in ("int16", "s16le", "pcm16"):
        if len(data) % 2 != 0:
            data = data[: len(data) - (len(data) % 2)]
        arr = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768.0
        return arr
    if fmt_norm in ("float32", "f32le"):
        if len(data) % 4 != 0:
            data = data[: len(data) - (len(data) % 4)]
        return np.frombuffer(data, dtype="<f4").copy()
    raise ValueError(f"Unsupported PCM format: {fmt!r} (expected 'int16' or 'float32')")


def decode_audio_file(data: bytes, target_sr: int = SAMPLE_RATE) -> tuple[np.ndarray, int]:
    """Decode encoded audio bytes (WAV, FLAC, OGG, MP3) to mono float32 at target_sr."""
    try:
        wav, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=False)
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        return resample_if_needed(wav, int(sr), target_sr), target_sr
    except Exception:
        # Fallback to librosa via temp file (handles mp3/m4a/webm if supported by backend)
        with tempfile.NamedTemporaryFile(suffix=".audio", delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name
        try:
            wav, _ = librosa.load(tmp_path, sr=target_sr, mono=True)
            return wav.astype(np.float32), target_sr
        finally:
            try:
                os.remove(tmp_path)
            except OSError:
                pass


class RollingAudioBuffer:
    """Fixed-capacity ring buffer for streaming 16 kHz mono float32 audio."""

    def __init__(self, capacity_samples: int) -> None:
        self.capacity = max(1, int(capacity_samples))
        self._buf = np.zeros(self.capacity, dtype=np.float32)
        self.total_received: int = 0
        self.new_samples_since_infer: int = 0

    @property
    def buffered_samples(self) -> int:
        return min(self.total_received, self.capacity)

    def reset(self) -> None:
        self._buf.fill(0.0)
        self.total_received = 0
        self.new_samples_since_infer = 0

    def append(self, samples: np.ndarray) -> None:
        arr = np.asarray(samples, dtype=np.float32).reshape(-1)
        n = arr.size
        if n == 0:
            return
        if n >= self.capacity:
            self._buf[:] = arr[-self.capacity :]
        else:
            self._buf[:-n] = self._buf[n:]
            self._buf[-n:] = arr
        self.total_received += n
        self.new_samples_since_infer += n

    def get_window(self) -> np.ndarray:
        """Return contiguous copy of valid buffered samples (up to capacity)."""
        valid = self.buffered_samples
        if valid < self.capacity:
            return self._buf[-valid:].copy()
        return self._buf.copy()

    def mark_inferred(self) -> None:
        self.new_samples_since_infer = 0
