"""Server configuration dataclass and environment/CLI defaults."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from engine.piano_model import DEFAULT_CHECKPOINT_PATH, default_runtime_dir


def _env_bool(name: str, default: bool) -> bool:
    val = os.getenv(name)
    if val is None:
        return default
    return val.strip().lower() in ("1", "true", "yes", "on")


@dataclass(slots=True)
class ServerConfig:
    host: str = field(default_factory=lambda: os.getenv("CHORD_SERVER_HOST", "0.0.0.0"))
    port: int = field(default_factory=lambda: int(os.getenv("CHORD_SERVER_PORT", "8765")))
    https: bool = field(default_factory=lambda: _env_bool("CHORD_SERVER_HTTPS", True))
    device: str = field(default_factory=lambda: os.getenv("CHORD_SERVER_DEVICE", "cuda"))
    include_pedal: bool = field(
        default_factory=lambda: _env_bool("CHORD_SERVER_INCLUDE_PEDAL", False)
    )
    checkpoint_path: Path = field(
        default_factory=lambda: Path(
            os.getenv("CHORD_SERVER_CHECKPOINT", str(DEFAULT_CHECKPOINT_PATH))
        )
    )
    certs_dir: Path = field(
        default_factory=lambda: Path(
            os.getenv(
                "CHORD_SERVER_CERTS_DIR",
                str(default_runtime_dir() / "certs"),
            )
        )
    )
    window_seconds: float = field(
        default_factory=lambda: float(os.getenv("CHORD_SERVER_WINDOW_S", "1.2"))
    )
    hop_ms: int = field(default_factory=lambda: int(os.getenv("CHORD_SERVER_HOP_MS", "80")))
    note_threshold: float = field(
        default_factory=lambda: float(os.getenv("CHORD_SERVER_NOTE_THRESHOLD", "0.25"))
    )
    tail_ms: float = field(default_factory=lambda: float(os.getenv("CHORD_SERVER_TAIL_MS", "100.0")))
    edge_skip_ms: float = field(
        default_factory=lambda: float(os.getenv("CHORD_SERVER_EDGE_SKIP_MS", "20.0"))
    )
    min_midi: int = field(
        default_factory=lambda: int(os.getenv("CHORD_SERVER_MIN_MIDI", "21"))
    )
    max_midi: int = field(
        default_factory=lambda: int(os.getenv("CHORD_SERVER_MAX_MIDI", "108"))
    )
    silence_rms_db: float = field(
        default_factory=lambda: float(os.getenv("CHORD_SERVER_SILENCE_DB", "-65.0"))
    )
    plugins_dir: Path = field(
        default_factory=lambda: Path(
            os.getenv(
                "CHORD_SERVER_PLUGINS_DIR",
                str(default_runtime_dir() / "plugins"),
            )
        )
    )
    enable_plugins: bool = field(
        default_factory=lambda: _env_bool("CHORD_SERVER_ENABLE_PLUGINS", True)
    )
    api_token: Optional[str] = field(
        default_factory=lambda: os.getenv("CHORD_SERVER_TOKEN") or None
    )
    allow_testclient: bool = False
