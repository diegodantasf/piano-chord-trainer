"""ByteDance High-Resolution Piano Transcription model wrapper for CUDA window inference."""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import numpy as np

# Compatibility aliases for legacy audio/MIR dependencies under NumPy >= 1.24
for _alias, _target in (
    ("float", float),
    ("int", int),
    ("bool", bool),
    ("complex", complex),
):
    if _alias not in np.__dict__:
        setattr(np, _alias, _target)

import torch
from piano_transcription_inference.models import (
    Note_pedal,
    Regress_onset_offset_frame_velocity_CRNN,
)


SAMPLE_RATE = 16000
FRAMES_PER_SECOND = 100
CLASSES_NUM = 88
BEGIN_MIDI = 21  # A0
VELOCITY_SCALE = 128.0

def default_runtime_dir() -> Path:
    """Return local app runtime directory outside OneDrive/repo."""
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".cache")
    return Path(base) / "piano-chord-server"


DEFAULT_CHECKPOINT_PATH = (
    default_runtime_dir() / "models" / "CRNN_note_F1=0.9677_pedal_F1=0.9186.pth"
)


@dataclass(slots=True)
class InferenceResult:
    """Outputs from a single rolling-window forward pass."""

    frame_probs: np.ndarray      # (T, 88) float32 in [0, 1]
    onset_probs: np.ndarray      # (T, 88) float32 in [0, 1]
    offset_probs: np.ndarray     # (T, 88) float32 in [0, 1]
    velocity: np.ndarray         # (T, 88) float32 in [0, 1] (multiply by 128 for MIDI velocity)
    pedal_probs: Optional[np.ndarray]  # (T,) float32 in [0, 1] or None
    infer_ms: float
    used_fp16: bool


class PianoModelEngine:
    """Manages the ByteDance CRNN piano transcription model on GPU/CPU."""

    def __init__(
        self,
        model: torch.nn.Module,
        device: torch.device,
        include_pedal: bool = True,
        load_time_ms: float = 0.0,
    ) -> None:
        self.model = model
        self.device = device
        self.include_pedal = include_pedal
        self.load_time_ms = load_time_ms
        self.fp16_supported: Optional[bool] = None

    @classmethod
    def load_model(
        cls,
        checkpoint_path: str | Path = DEFAULT_CHECKPOINT_PATH,
        device: str = "cuda",
        include_pedal: bool = True,
        warmup: bool = True,
    ) -> "PianoModelEngine":
        """Load pretrained ByteDance checkpoint onto target device and optionally warm up."""
        ckpt_path = Path(checkpoint_path)
        if not ckpt_path.exists():
            raise FileNotFoundError(f"Checkpoint not found: {ckpt_path}")

        if device.startswith("cuda"):
            if not torch.cuda.is_available():
                raise RuntimeError("CUDA requested but torch.cuda.is_available() is False")
            torch.backends.cudnn.benchmark = False

        torch_device = torch.device(device)
        t0 = time.perf_counter()

        checkpoint = torch.load(str(ckpt_path), map_location=torch_device, weights_only=False)
        state = checkpoint["model"]

        if include_pedal:
            model = Note_pedal(frames_per_second=FRAMES_PER_SECOND, classes_num=CLASSES_NUM)
            model.load_state_dict(state, strict=False)
        else:
            model = Regress_onset_offset_frame_velocity_CRNN(
                frames_per_second=FRAMES_PER_SECOND, classes_num=CLASSES_NUM
            )
            model.load_state_dict(state["note_model"], strict=False)

        model.to(torch_device)
        model.eval()
        load_ms = (time.perf_counter() - t0) * 1000.0

        engine = cls(
            model=model,
            device=torch_device,
            include_pedal=include_pedal,
            load_time_ms=load_ms,
        )

        if warmup:
            dummy = np.zeros(int(1.5 * SAMPLE_RATE), dtype=np.float32)
            engine.infer_window(dummy, use_fp16=False)

        return engine

    def infer_window(
        self,
        audio_16k: np.ndarray,
        use_fp16: bool = False,
    ) -> InferenceResult:
        """Run single-window forward inference on mono 16 kHz float32 audio.

        Bypasses PianoTranscription.transcribe() so short rolling windows (e.g. 0.5s-2.0s)
        are evaluated directly without forced 10s padding or MIDI disk writes.
        """
        arr = np.asarray(audio_16k, dtype=np.float32)
        if arr.ndim != 1:
            arr = arr.reshape(-1)
        if arr.size == 0:
            raise ValueError("audio_16k must be non-empty")

        waveform = torch.from_numpy(np.ascontiguousarray(arr)).unsqueeze(0).to(
            self.device, non_blocking=False
        )

        is_cuda = self.device.type == "cuda"
        actually_fp16 = bool(use_fp16 and is_cuda)

        if is_cuda:
            torch.cuda.synchronize(self.device)
        t0 = time.perf_counter()

        try:
            with torch.inference_mode():
                if actually_fp16:
                    with torch.amp.autocast("cuda", dtype=torch.float16):
                        out = self.model(waveform)
                else:
                    out = self.model(waveform)
        except Exception:
            if not actually_fp16:
                raise
            # Clean fallback to FP32 if torchlibrosa STFT/Logmel rejects FP16
            actually_fp16 = False
            with torch.inference_mode():
                out = self.model(waveform)

        if is_cuda:
            torch.cuda.synchronize(self.device)
        infer_ms = (time.perf_counter() - t0) * 1000.0

        frame_t = out["frame_output"][0]
        if actually_fp16 and (
            torch.isnan(frame_t).any() or torch.isinf(frame_t).any()
        ):
            # Re-run safely in FP32 if autocast produced non-finite values
            actually_fp16 = False
            self.fp16_supported = False
            if is_cuda:
                torch.cuda.synchronize(self.device)
            t0 = time.perf_counter()
            with torch.inference_mode():
                out = self.model(waveform)
            if is_cuda:
                torch.cuda.synchronize(self.device)
            infer_ms = (time.perf_counter() - t0) * 1000.0
        elif use_fp16 and actually_fp16:
            self.fp16_supported = True

        frame_probs = out["frame_output"][0].detach().float().cpu().numpy()
        onset_probs = out["reg_onset_output"][0].detach().float().cpu().numpy()
        offset_probs = out["reg_offset_output"][0].detach().float().cpu().numpy()
        velocity = out["velocity_output"][0].detach().float().cpu().numpy()
        pedal_tensor = out.get("pedal_frame_output")
        pedal_probs = (
            pedal_tensor[0, :, 0].detach().float().cpu().numpy()
            if pedal_tensor is not None
            else None
        )

        return InferenceResult(
            frame_probs=frame_probs,
            onset_probs=onset_probs,
            offset_probs=offset_probs,
            velocity=velocity,
            pedal_probs=pedal_probs,
            infer_ms=infer_ms,
            used_fp16=actually_fp16,
        )

    def get_stats(self) -> dict[str, object]:
        """Return device and GPU VRAM metrics."""
        is_cuda = self.device.type == "cuda" and torch.cuda.is_available()
        idx = self.device.index or 0 if is_cuda else 0
        return {
            "device": str(self.device),
            "cuda": is_cuda,
            "gpu_name": torch.cuda.get_device_name(idx) if is_cuda else None,
            "include_pedal": self.include_pedal,
            "vram_allocated_mb": round(torch.cuda.memory_allocated(idx) / (1024 ** 2), 2) if is_cuda else 0.0,
            "vram_reserved_mb": round(torch.cuda.memory_reserved(idx) / (1024 ** 2), 2) if is_cuda else 0.0,
            "load_time_ms": round(self.load_time_ms, 2),
        }
