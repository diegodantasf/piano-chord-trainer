"""Phase 1 Benchmark: RTX 2070 SUPER latency, VRAM, BiGRU edge fidelity, synthetic & real piano accuracy."""

from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

import librosa
import numpy as np
from scipy.signal import butter, filtfilt
import soundfile as sf
import torch

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from engine.chord_decoder import NOTE_TO_PC, ChordDecoder, midi_to_name  # noqa: E402
from engine.piano_model import (  # noqa: E402
    BEGIN_MIDI,
    DEFAULT_CHECKPOINT_PATH,
    FRAMES_PER_SECOND,
    SAMPLE_RATE,
    PianoModelEngine,
)

_BENCH_ENV = os.getenv("PIANO_BENCHMARK_WAV", "").strip()
_GUIDE_ENV = os.getenv("PIANO_GUIDE_WAV", "").strip()
ROFORMER_PIANO_PATH: Path | None = Path(_BENCH_ENV) if _BENCH_ENV else None
PIANO_GUIDE_PATH: Path | None = Path(_GUIDE_ENV) if _GUIDE_ENV else None
RESULTS_PATH = Path(__file__).resolve().parent / "phase1_results.json"


# ---------------------------------------------------------------------------
# Realistic Piano Synthesis & Phone-Mic Degradation
# ---------------------------------------------------------------------------
def synthesize_piano_note(
    midi: int,
    duration_s: float = 1.5,
    sr: int = SAMPLE_RATE,
    attack_delay_s: float = 0.08,
    velocity: float = 0.8,
) -> np.ndarray:
    """Synthesize a single piano-like note with hammer transient, harmonics, and inharmonicity."""
    n_samples = int(round(duration_s * sr))
    t = np.arange(n_samples, dtype=np.float64) / sr - attack_delay_s
    sig = np.zeros(n_samples, dtype=np.float64)
    active = t >= 0.0
    ta = t[active]
    if ta.size == 0:
        return sig.astype(np.float32)

    f0 = 440.0 * (2.0 ** ((midi - 69) / 12.0))
    # Stiff-string inharmonicity coefficient B (higher in treble, smaller in mid/bass)
    inharmonicity = 1.5e-4 * (2.0 ** ((midi - 48) / 20.0))
    inharmonicity = float(np.clip(inharmonicity, 3e-5, 2.5e-3))

    # Fast hammer attack (4 ms), slow frequency-dependent decay
    attack_env = 1.0 - np.exp(-ta / 0.004)
    base_decay = 1.8 if midi < 48 else (1.2 if midi < 72 else 0.65)

    y = np.zeros_like(ta)
    nyquist = sr * 0.48
    for k in range(1, 11):
        fk = k * f0 * np.sqrt(1.0 + inharmonicity * (k * k))
        if fk >= nyquist:
            break
        # Piano harmonic roll-off; slightly boost 2nd/3rd harmonics for bass notes
        amp = (1.0 / (k ** 1.15)) * (1.25 if (midi < 48 and k in (2, 3)) else 1.0)
        decay_k = base_decay / (1.0 + 0.35 * (k - 1))
        y += amp * np.exp(-ta / decay_k) * np.sin(2.0 * np.pi * fk * ta)

    # Subtle broadband hammer thud at onset
    rng = np.random.default_rng(midi + 1000)
    thud = rng.normal(0.0, 0.12, size=ta.size) * np.exp(-ta / 0.012)
    sig[active] = velocity * attack_env * (y + thud)
    return sig.astype(np.float32)


def synthesize_chord_clip(
    midis: list[int],
    duration_s: float = 1.5,
    sr: int = SAMPLE_RATE,
    attack_delay_s: float = 0.08,
    stagger_ms: float = 0.0,
) -> np.ndarray:
    """Render a polyphonic piano chord normalized to comfortable level."""
    n_samples = int(round(duration_s * sr))
    mix = np.zeros(n_samples, dtype=np.float64)
    for i, m in enumerate(midis):
        delay = attack_delay_s + (i * stagger_ms / 1000.0)
        mix += synthesize_piano_note(m, duration_s=duration_s, sr=sr, attack_delay_s=delay)

    # Subtle early room reflection (18 ms and 37 ms)
    for delay_ms, gain in ((18.0, 0.12), (37.0, 0.06)):
        d_samp = int(round(delay_ms * sr / 1000.0))
        if d_samp < n_samples:
            mix[d_samp:] += gain * mix[:-d_samp]

    peak = np.max(np.abs(mix))
    if peak > 1e-6:
        mix = 0.7 * mix / peak
    return mix.astype(np.float32)


def apply_phone_mic_degradation(
    audio: np.ndarray,
    sr: int = SAMPLE_RATE,
    snr_db: float = 15.0,
    seed: int = 42,
) -> np.ndarray:
    """Apply 85 Hz 4th-order HPF + room reverb tail + pink/white noise (~15 dB SNR)."""
    b, a = butter(4, 85.0 / (0.5 * sr), btype="highpass")
    filtered = filtfilt(b, a, audio.astype(np.float64))

    # Simple exponential room reverb tail
    ir_len = int(0.18 * sr)
    rng = np.random.default_rng(seed)
    ir = rng.normal(0.0, 1.0, size=ir_len) * np.exp(-np.arange(ir_len) / (0.045 * sr))
    ir[0] = 1.0
    ir /= np.sum(np.abs(ir[:10])) + 0.35 * np.sum(np.abs(ir[10:]))
    wet = np.convolve(filtered, ir, mode="full")[: filtered.size]

    # Pink-ish + white room noise
    white = rng.normal(0.0, 1.0, size=wet.size)
    # 1-pole lowpass to shape pink-ish rumble
    pink = np.zeros_like(white)
    prev = 0.0
    for idx in range(white.size):
        prev = 0.94 * prev + 0.06 * white[idx]
        pink[idx] = prev
    noise = 0.7 * (pink / (np.std(pink) + 1e-8)) + 0.3 * white

    sig_rms = np.sqrt(np.mean(wet ** 2)) + 1e-8
    noise_rms = np.sqrt(np.mean(noise ** 2)) + 1e-8
    target_noise_rms = sig_rms / (10.0 ** (snr_db / 20.0))
    degraded = wet + noise * (target_noise_rms / noise_rms)

    peak = np.max(np.abs(degraded))
    if peak > 0.95:
        degraded = 0.95 * degraded / peak
    return degraded.astype(np.float32)


# ---------------------------------------------------------------------------
# Canonical Chord Comparison (Enharmonic-safe)
# ---------------------------------------------------------------------------
def canonicalize_chord(label: str) -> tuple[str, Optional[int], str, Optional[int]]:
    """Parse a chord string into (raw, root_pc, quality, bass_pc) for enharmonic-safe eval."""
    s = label.strip()
    if s in ("N", "", "None"):
        return ("N", None, "N", None)
    m = re.match(r"^([A-Ga-g])([#b]?)(.*?)(?:/([A-Ga-g][#b]?))?$", s)
    if not m:
        return (s, None, s, None)
    root_pc = NOTE_TO_PC[(m.group(1) + m.group(2)).upper()]
    qual = m.group(3) or ""
    bass_pc = NOTE_TO_PC[m.group(4).upper()] if m.group(4) else root_pc
    return (s, root_pc, qual, bass_pc)


def chords_match(expected: str, predicted: str) -> bool:
    if expected == "N":
        return predicted == "N"
    if predicted == "N":
        return False
    _, er, eq, eb = canonicalize_chord(expected)
    _, pr, pq, pb = canonicalize_chord(predicted)
    return (er == pr) and (eq == pq) and (eb == pb)


def build_test_suite() -> list[dict[str, Any]]:
    """36 test cases: triads, 7ths/altered, slash/inversions, wide/sub-bass, negative controls."""
    cases: list[dict[str, Any]] = [
        # Major / Minor triads across octaves (8)
        {"name": "C_maj", "expected": "C", "category": "triads", "midis": [48, 60, 64, 67]},
        {"name": "G_maj", "expected": "G", "category": "triads", "midis": [43, 59, 62, 67]},
        {"name": "Am_triad", "expected": "Am", "category": "triads", "midis": [45, 57, 60, 64]},
        {"name": "F_maj", "expected": "F", "category": "triads", "midis": [41, 53, 57, 60]},
        {"name": "Em_triad", "expected": "Em", "category": "triads", "midis": [40, 52, 55, 59]},
        {"name": "Dm_triad", "expected": "Dm", "category": "triads", "midis": [50, 57, 62, 65]},
        {"name": "Bb_maj", "expected": "Bb", "category": "triads", "midis": [46, 58, 62, 65]},
        {"name": "Fsm_triad", "expected": "F#m", "category": "triads", "midis": [42, 54, 57, 61]},
        # Extended & altered (15)
        {"name": "C7", "expected": "C7", "category": "extended", "midis": [48, 60, 64, 67, 70]},
        {"name": "G7", "expected": "G7", "category": "extended", "midis": [43, 55, 59, 62, 65]},
        {"name": "Cmaj7", "expected": "Cmaj7", "category": "extended", "midis": [48, 60, 64, 67, 71]},
        {"name": "Dm7", "expected": "Dm7", "category": "extended", "midis": [50, 57, 60, 65]},
        {"name": "Fm7", "expected": "Fm7", "category": "extended", "midis": [41, 56, 60, 63]},
        {"name": "Bdim", "expected": "Bdim", "category": "extended", "midis": [47, 59, 62, 65]},
        {"name": "Bdim7", "expected": "Bdim7", "category": "extended", "midis": [47, 59, 62, 65, 68]},
        {"name": "Bm7b5", "expected": "Bm7b5", "category": "extended", "midis": [47, 59, 62, 65, 69]},
        {"name": "Caug", "expected": "Caug", "category": "extended", "midis": [48, 60, 64, 68]},
        {"name": "Csus4", "expected": "Csus4", "category": "extended", "midis": [48, 60, 65, 67]},
        {"name": "Dsus2", "expected": "Dsus2", "category": "extended", "midis": [50, 57, 62, 64]},
        {"name": "Cadd9", "expected": "Cadd9", "category": "extended", "midis": [48, 60, 62, 64, 67]},
        {"name": "C6", "expected": "C6", "category": "extended", "midis": [48, 60, 64, 67, 69]},
        {"name": "Am6", "expected": "Am6", "category": "extended", "midis": [45, 57, 60, 64, 66]},
        {"name": "C5", "expected": "C5", "category": "extended", "midis": [48, 55, 60, 67]},
        # Inversions & slash chords (6)
        {"name": "G_over_B", "expected": "G/B", "category": "slash", "midis": [47, 55, 59, 62]},
        {"name": "C_over_E", "expected": "C/E", "category": "slash", "midis": [40, 55, 60, 64]},
        {"name": "F_over_A", "expected": "F/A", "category": "slash", "midis": [45, 53, 57, 60]},
        {"name": "C_over_G", "expected": "C/G", "category": "slash", "midis": [43, 60, 64, 67]},
        {"name": "Dm_over_F", "expected": "Dm/F", "category": "slash", "midis": [41, 57, 62, 65]},
        {"name": "Am_over_E", "expected": "Am/E", "category": "slash", "midis": [40, 57, 60, 64]},
        # Wide 2-hand & sub-bass (3)
        {"name": "C_sub_wide", "expected": "C", "category": "wide", "midis": [36, 43, 64, 67, 72]},
        {"name": "Am_sub_wide", "expected": "Am", "category": "wide", "midis": [33, 40, 57, 60, 64]},
        {"name": "C_high", "expected": "C", "category": "wide", "midis": [72, 76, 79]},
        # Negative controls (4)
        {"name": "silence", "expected": "N", "category": "negative", "midis": []},
        {"name": "room_noise", "expected": "N", "category": "negative", "midis": []},
        {"name": "single_C2", "expected": "N", "category": "negative", "midis": [36]},
        {"name": "single_E5", "expected": "N", "category": "negative", "midis": [76]},
    ]
    return cases


def render_case_audio(case: dict[str, Any]) -> np.ndarray:
    if case["name"] == "silence":
        return np.zeros(int(1.5 * SAMPLE_RATE), dtype=np.float32)
    if case["name"] == "room_noise":
        rng = np.random.default_rng(7)
        return (0.015 * rng.normal(0.0, 1.0, size=int(1.5 * SAMPLE_RATE))).astype(np.float32)
    return synthesize_chord_clip(case["midis"], duration_s=1.5, sr=SAMPLE_RATE, attack_delay_s=0.10)


# ---------------------------------------------------------------------------
# Benchmark Sections
# ---------------------------------------------------------------------------
def benchmark_latency_and_vram(engine: PianoModelEngine, engine_note_only: PianoModelEngine) -> dict[str, Any]:
    durations = [0.5, 0.75, 1.0, 1.5, 2.0, 10.0]
    rng = np.random.default_rng(123)
    results: dict[str, Any] = {
        "gpu_name": torch.cuda.get_device_name(0),
        "torch_version": torch.__version__,
        "cuda_version": torch.version.cuda,
        "load_time_ms": round(engine.load_time_ms, 2),
        "vram_allocated_mb": round(torch.cuda.memory_allocated(0) / (1024 ** 2), 2),
        "vram_reserved_mb": round(torch.cuda.memory_reserved(0) / (1024 ** 2), 2),
        "windows_fp32": {},
        "windows_fp16": {},
        "note_only_fp32": {},
    }

    for dur in durations:
        audio = (0.1 * rng.normal(size=int(dur * SAMPLE_RATE))).astype(np.float32)
        # 5 warmup runs
        for _ in range(5):
            engine.infer_window(audio, use_fp16=False)
        iters = 10 if dur >= 10.0 else 30
        times = []
        for _ in range(iters):
            res = engine.infer_window(audio, use_fp16=False)
            times.append(res.infer_ms)
        arr = np.array(times)
        print(f"  FP32 {dur}s: mean={arr.mean():.2f} ms, p50={np.percentile(arr, 50):.2f} ms", flush=True)
        results["windows_fp32"][f"{dur}s"] = {
            "mean_ms": round(float(arr.mean()), 2),
            "p50_ms": round(float(np.percentile(arr, 50)), 2),
            "p95_ms": round(float(np.percentile(arr, 95)), 2),
            "min_ms": round(float(arr.min()), 2),
            "max_ms": round(float(arr.max()), 2),
        }

    # Test FP16 on 1.0s, 1.5s, 2.0s, 10.0s (skip remaining if FP16 unsupported)
    fp16_ok = True
    for dur in [1.0, 1.5, 2.0, 10.0]:
        if not fp16_ok:
            break
        audio = synthesize_chord_clip([48, 60, 64, 67], duration_s=dur)
        probe = engine.infer_window(audio, use_fp16=True)
        if not probe.used_fp16:
            results["windows_fp16"][f"{dur}s"] = {"fp16_active": False, "note": "Fell back to FP32"}
            fp16_ok = False
            break
        for _ in range(4):
            engine.infer_window(audio, use_fp16=True)
        iters = 10 if dur >= 10.0 else 30
        times = []
        used_fp16 = False
        for _ in range(iters):
            res = engine.infer_window(audio, use_fp16=True)
            times.append(res.infer_ms)
            used_fp16 = res.used_fp16
        arr = np.array(times)
        results["windows_fp16"][f"{dur}s"] = {
            "fp16_active": used_fp16,
            "mean_ms": round(float(arr.mean()), 2),
            "p50_ms": round(float(np.percentile(arr, 50)), 2),
            "p95_ms": round(float(np.percentile(arr, 95)), 2),
        }

    # Note-only model comparison on 1.0s and 1.5s
    for dur in [1.0, 1.5]:
        audio = (0.1 * rng.normal(size=int(dur * SAMPLE_RATE))).astype(np.float32)
        for _ in range(5):
            engine_note_only.infer_window(audio, use_fp16=False)
        times = [engine_note_only.infer_window(audio, use_fp16=False).infer_ms for _ in range(30)]
        arr = np.array(times)
        results["note_only_fp32"][f"{dur}s"] = {
            "mean_ms": round(float(arr.mean()), 2),
            "p50_ms": round(float(np.percentile(arr, 50)), 2),
            "p95_ms": round(float(np.percentile(arr, 95)), 2),
        }

    results["peak_vram_allocated_mb"] = round(torch.cuda.max_memory_allocated(0) / (1024 ** 2), 2)
    results["peak_vram_reserved_mb"] = round(torch.cuda.max_memory_reserved(0) / (1024 ** 2), 2)
    return results


def benchmark_window_edge_fidelity(engine: PianoModelEngine) -> dict[str, Any]:
    """Compare short rolling windows vs 10.0s full-context reference on real piano audio."""
    if ROFORMER_PIANO_PATH is not None and ROFORMER_PIANO_PATH.exists():
        wav, sr = sf.read(str(ROFORMER_PIANO_PATH), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        if sr != SAMPLE_RATE:
            wav = librosa.resample(wav, orig_sr=sr, target_sr=SAMPLE_RATE)
        clip_10s = wav[: 10 * SAMPLE_RATE]
        source_label = "roformer_piano.wav"
    else:
        clip_10s = synthesize_chord_clip([48, 60, 64, 67], duration_s=10.0)
        source_label = "synthetic_10s"

    ref = engine.infer_window(clip_10s, use_fp16=False)
    ref_frames = ref.frame_probs  # (~1001, 88)

    # Evaluate at target endpoints 4.0s and 6.0s
    targets_s = [4.0, 6.0]
    window_durs = [0.5, 0.75, 1.0, 1.5, 2.0]
    out: dict[str, Any] = {"source": source_label, "windows": {}}

    for dur in window_durs:
        n_samp = int(round(dur * SAMPLE_RATE))
        edge_diffs_last_100ms = []
        tail_maes = []
        note_f1s = []
        for t_s in targets_s:
            end_samp = int(round(t_s * SAMPLE_RATE))
            start_samp = end_samp - n_samp
            win = clip_10s[start_samp:end_samp]
            res = engine.infer_window(win, use_fp16=False)

            ref_end = int(round(t_s * FRAMES_PER_SECOND))
            # Compare last 10 frames (100 ms) aligned from end
            k = 10
            win_tail = res.frame_probs[-k:]
            ref_tail = ref_frames[ref_end - k : ref_end]
            edge_diffs_last_100ms.append(np.abs(win_tail - ref_tail).mean(axis=1))

            # Compare [t-250ms, t-20ms] evaluation tail
            win_eval = res.frame_probs[-25:-2]
            ref_eval = ref_frames[ref_end - 25 : ref_end - 2]
            tail_maes.append(float(np.abs(win_eval - ref_eval).mean()))

            win_active = set(np.where(win_eval.mean(axis=0) >= 0.35)[0].tolist())
            ref_active = set(np.where(ref_eval.mean(axis=0) >= 0.35)[0].tolist())
            if not win_active and not ref_active:
                f1 = 1.0
            elif not win_active or not ref_active:
                f1 = 0.0
            else:
                tp = len(win_active & ref_active)
                f1 = 2 * tp / (len(win_active) + len(ref_active))
            note_f1s.append(f1)

        mean_edge_curve = np.mean(edge_diffs_last_100ms, axis=0)
        out["windows"][f"{dur}s"] = {
            "tail_mae_vs_10s": round(float(np.mean(tail_maes)), 5),
            "note_f1_vs_10s": round(float(np.mean(note_f1s)), 4),
            "last_100ms_mae_per_10ms_frame": [round(float(v), 5) for v in mean_edge_curve],
        }
    return out


def run_accuracy_suite(
    engine: PianoModelEngine,
    decoder: ChordDecoder,
    degraded: bool = False,
) -> dict[str, Any]:
    cases = build_test_suite()
    records = []
    by_cat: dict[str, list[bool]] = {}
    all_note_recalls = []

    for i, case in enumerate(cases):
        audio = render_case_audio(case)
        if degraded:
            audio = apply_phone_mic_degradation(audio, seed=100 + i)

        res = engine.infer_window(audio, use_fp16=False)
        # Evaluate steady chord sustain region (tail_ms=400, skipping last 30ms)
        dec = decoder.decode(res, tail_ms=450.0, edge_skip_ms=30.0)
        ok = chords_match(case["expected"], dec.chord)

        # Measure how well expected MIDI notes were detected
        expected_midis = set(case["midis"])
        detected_midis = set(dec.active_midis)
        if expected_midis:
            note_recall = len(expected_midis & detected_midis) / len(expected_midis)
            all_note_recalls.append(note_recall)
        else:
            note_recall = 1.0 if not detected_midis else 0.0

        by_cat.setdefault(case["category"], []).append(ok)
        records.append(
            {
                "name": case["name"],
                "category": case["category"],
                "expected": case["expected"],
                "predicted": dec.chord,
                "correct": ok,
                "confidence": dec.confidence,
                "expected_midis": case["midis"],
                "active_midis": dec.active_midis,
                "note_recall": round(note_recall, 3),
                "alternatives": [a["chord"] for a in dec.alternatives[:3]],
            }
        )

    total_ok = sum(1 for r in records if r["correct"])
    cat_summary = {
        cat: {
            "passed": sum(vals),
            "total": len(vals),
            "pct": round(100.0 * sum(vals) / len(vals), 1),
        }
        for cat, vals in by_cat.items()
    }
    return {
        "degraded_phone_mic": degraded,
        "passed": total_ok,
        "total": len(records),
        "accuracy_pct": round(100.0 * total_ok / len(records), 1),
        "mean_note_recall": round(float(np.mean(all_note_recalls)) * 100.0, 1),
        "by_category": cat_summary,
        "failures": [r for r in records if not r["correct"]],
        "records": records,
    }


def validate_real_piano_audio(engine: PianoModelEngine, decoder: ChordDecoder) -> dict[str, Any]:
    """Run 1.5s rolling windows across real piano audio (roformer_piano.wav & piano_guide.wav)."""
    out: dict[str, Any] = {}
    targets = [
        ("roformer_piano", ROFORMER_PIANO_PATH),
        ("piano_guide", PIANO_GUIDE_PATH),
    ]
    for label, path in targets:
        if path is None or not path.exists():
            out[label] = {"exists": False, "path": str(path)}
            continue

        wav, sr = sf.read(str(path), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        if sr != SAMPLE_RATE:
            wav = librosa.resample(wav, orig_sr=sr, target_sr=SAMPLE_RATE)

        max_s = min(15.0, len(wav) / SAMPLE_RATE)
        win_s = 1.5
        hop_s = 0.5
        timeline = []
        t_end = win_s
        while t_end <= max_s + 1e-6:
            s1 = int(round(t_end * SAMPLE_RATE))
            s0 = s1 - int(round(win_s * SAMPLE_RATE))
            res = engine.infer_window(wav[s0:s1], use_fp16=False)
            dec = decoder.decode(res, tail_ms=300.0, edge_skip_ms=20.0)
            timeline.append(
                {
                    "t_end_s": round(t_end, 2),
                    "chord": dec.chord,
                    "confidence": dec.confidence,
                    "pedal": dec.pedal_active,
                    "onset_spread_ms": dec.onset_spread_ms,
                    "notes": [f"{n['name']}(v{n['velocity']})" for n in dec.active_notes],
                    "infer_ms": round(res.infer_ms, 2),
                }
            )
            t_end += hop_s

        out[label] = {
            "exists": True,
            "duration_s": round(len(wav) / SAMPLE_RATE, 2),
            "timeline": timeline,
        }
    return out


def main() -> None:
    print("Loading ByteDance Note_pedal model on CUDA...")
    engine = PianoModelEngine.load_model(DEFAULT_CHECKPOINT_PATH, device="cuda", include_pedal=True)
    engine_note_only = PianoModelEngine.load_model(
        DEFAULT_CHECKPOINT_PATH, device="cuda", include_pedal=False
    )
    decoder = ChordDecoder()

    print("1/4 Benchmarking GPU latency & VRAM...")
    perf = benchmark_latency_and_vram(engine, engine_note_only)

    print("2/4 Measuring BiGRU edge effect & short-window fidelity vs 10s reference...")
    edge = benchmark_window_edge_fidelity(engine)

    print("3/4 Running 36-case piano chord accuracy suite (clean + phone-mic degraded)...")
    clean_acc = run_accuracy_suite(engine, decoder, degraded=False)
    phone_acc = run_accuracy_suite(engine, decoder, degraded=True)

    print("4/4 Validating on real piano audio (musicONgaku_improv10)...")
    real_val = validate_real_piano_audio(engine, decoder)

    summary = {
        "hardware_and_latency": perf,
        "window_edge_fidelity": edge,
        "synthetic_clean_accuracy": clean_acc,
        "synthetic_phone_mic_accuracy": phone_acc,
        "real_piano_validation": real_val,
    }
    RESULTS_PATH.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    # Print concise report
    print("\n=== PHASE 1 BENCHMARK SUMMARY ===")
    print(f"GPU: {perf['gpu_name']} | PyTorch {perf['torch_version']} | CUDA {perf['cuda_version']}")
    print(
        f"Load time: {perf['load_time_ms']} ms | "
        f"Peak VRAM allocated: {perf['peak_vram_allocated_mb']} MB (reserved: {perf['peak_vram_reserved_mb']} MB)"
    )
    print("\nLatency (Note_pedal FP32):")
    for k, v in perf["windows_fp32"].items():
        print(f"  {k:>5}: mean={v['mean_ms']} ms, p50={v['p50_ms']} ms, p95={v['p95_ms']} ms")
    print("Latency (Note_pedal FP16):")
    for k, v in perf["windows_fp16"].items():
        if v.get("fp16_active"):
            print(f"  {k:>5}: fp16={v['fp16_active']} mean={v['mean_ms']} ms, p50={v['p50_ms']} ms, p95={v['p95_ms']} ms")
        else:
            print(f"  {k:>5}: fp16=False ({v.get('note', 'skipped')})")
    print("Latency (Note-only FP32):")
    for k, v in perf["note_only_fp32"].items():
        print(f"  {k:>5}: mean={v['mean_ms']} ms, p50={v['p50_ms']} ms, p95={v['p95_ms']} ms")

    print(f"\nShort-window fidelity vs 10s reference ({edge['source']}):")
    for k, v in edge["windows"].items():
        print(
            f"  {k:>5}: note_F1={v['note_f1_vs_10s']}, tail_MAE={v['tail_mae_vs_10s']}, "
            f"last100ms={v['last_100ms_mae_per_10ms_frame']}"
        )

    print(
        f"\nSynthetic Clean Piano: {clean_acc['passed']}/{clean_acc['total']} ({clean_acc['accuracy_pct']}%) "
        f"| Note Recall: {clean_acc['mean_note_recall']}%"
    )
    for cat, stats in clean_acc["by_category"].items():
        print(f"  {cat:10}: {stats['passed']}/{stats['total']} ({stats['pct']}%)")
    if clean_acc["failures"]:
        print("  Clean failures:", [(f["name"], f["expected"], f["predicted"], f["active_midis"]) for f in clean_acc["failures"]])

    print(
        f"\nSynthetic Phone-Mic Degraded: {phone_acc['passed']}/{phone_acc['total']} ({phone_acc['accuracy_pct']}%) "
        f"| Note Recall: {phone_acc['mean_note_recall']}%"
    )
    for cat, stats in phone_acc["by_category"].items():
        print(f"  {cat:10}: {stats['passed']}/{stats['total']} ({stats['pct']}%)")
    if phone_acc["failures"]:
        print("  Phone failures:", [(f["name"], f["expected"], f["predicted"], f["active_midis"]) for f in phone_acc["failures"]])

    for label, data in real_val.items():
        if data.get("exists"):
            print(f"\nReal Piano Validation ({label}, {data['duration_s']}s):")
            for row in data["timeline"][:16]:
                print(
                    f"  t={row['t_end_s']:4.1f}s | {row['chord']:8s} (conf={row['confidence']:.2f}) "
                    f"| pedal={int(row['pedal'])} | notes={row['notes']}"
                )

    print(f"\nSaved full JSON results to: {RESULTS_PATH}")


if __name__ == "__main__":
    main()
