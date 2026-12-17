"""Tests for Windows auto-start registry helper, tray icons, and ServerProcessManager."""

from __future__ import annotations

import sys
import tempfile
import time
from pathlib import Path

import httpx

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from server.autostart import (  # noqa: E402
    disable_autostart,
    enable_autostart,
    get_startup_command,
    is_autostart_enabled,
)
from tray_app import STATE_COLORS, ServerProcessManager, create_tray_icon  # noqa: E402


def test_autostart_registry_roundtrip() -> None:
    test_val = "PianoChordServerTray_Test"
    disable_autostart(value_name=test_val)
    try:
        assert is_autostart_enabled(value_name=test_val) is False
        cmd = enable_autostart(value_name=test_val)
        assert cmd == get_startup_command()
        assert is_autostart_enabled(value_name=test_val) is True
        assert disable_autostart(value_name=test_val) is True
        assert is_autostart_enabled(value_name=test_val) is False
    finally:
        disable_autostart(value_name=test_val)


def test_create_tray_icon_all_states() -> None:
    for state in STATE_COLORS:
        img = create_tray_icon(state)
        assert img.size == (64, 64)
        assert img.mode == "RGBA"


def test_server_process_manager_start_health_stop() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        log_path = Path(tmpdir) / "server_test.log"
        mgr = ServerProcessManager(
            port=18766,
            use_https=False,
            include_pedal=False,
            log_path=log_path,
        )
        try:
            mgr.start()
            assert mgr.is_running() is True

            deadline = time.time() + 30.0
            healthy = False
            while time.time() < deadline:
                if mgr.check_health():
                    healthy = True
                    break
                time.sleep(0.5)

            assert healthy is True, f"Server failed health check; log:\n{log_path.read_text(errors='replace')}"
            assert mgr.get_state() == "running"

            r = httpx.get("http://127.0.0.1:18766/health", timeout=2.0)
            assert r.status_code == 200
            assert r.json()["cuda"] is True

            mgr.stop()
            assert mgr.is_running() is False
            assert mgr.get_state() == "stopped"
        finally:
            mgr.close()
