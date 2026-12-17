"""Native Windows System Tray controller for the LAN GPU Piano Chord Server."""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import logging
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from typing import IO, Optional
import webbrowser

import httpx
from PIL import Image, ImageDraw
import pystray

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine.piano_model import default_runtime_dir  # noqa: E402
from server.autostart import (  # noqa: E402
    disable_autostart,
    enable_autostart,
    is_autostart_enabled,
)
from server.hooks import load_tray_actions  # noqa: E402
from server.tls import get_lan_ipv4_addresses  # noqa: E402


RUNTIME_DIR = default_runtime_dir()
LOGS_DIR = RUNTIME_DIR / "logs"
TRAY_LOG_PATH = LOGS_DIR / "tray.log"
SERVER_LOG_PATH = LOGS_DIR / "server.log"
DEFAULT_PYTHON = RUNTIME_DIR / ".venv" / "Scripts" / "python.exe"
RUN_SERVER_SCRIPT = ROOT_DIR / "run_server.py"
MUTEX_NAME = r"Local\PianoChordServerTrayMutex"

STATE_COLORS: dict[str, str] = {
    "running": "#3fb950",
    "starting": "#d29922",
    "stopped": "#8b949e",
    "error": "#f85149",
}


def _configure_logging() -> logging.Logger:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("piano_chord_tray")
    if not logger.handlers:
        logger.setLevel(logging.INFO)
        handler = logging.FileHandler(TRAY_LOG_PATH, encoding="utf-8")
        handler.setFormatter(
            logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
        )
        logger.addHandler(handler)
    return logger


# ---------------------------------------------------------------------------
# Windows Single-Instance Mutex & Kill-On-Close Job Object
# ---------------------------------------------------------------------------
def _acquire_single_instance_mutex(name: str = MUTEX_NAME) -> Optional[int]:
    if sys.platform != "win32":
        return None
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    handle = kernel32.CreateMutexW(None, False, name)
    if not handle:
        return None
    if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        kernel32.CloseHandle(handle)
        return 0
    return int(handle)


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


def _create_kill_on_close_job() -> Optional[int]:
    if sys.platform != "win32":
        return None
    try:
        kernel32 = ctypes.windll.kernel32
        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        job = kernel32.CreateJobObjectW(None, None)
        if not job:
            return None
        info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok = kernel32.SetInformationJobObject(
            job, 9, ctypes.byref(info), ctypes.sizeof(info)
        )
        if not ok:
            kernel32.CloseHandle(job)
            return None
        return int(job)
    except Exception:
        return None


def _assign_process_to_job(job_handle: Optional[int], proc: subprocess.Popen[bytes]) -> bool:
    if not job_handle or sys.platform != "win32":
        return False
    try:
        proc_handle = getattr(proc, "_handle", None)
        if proc_handle:
            return bool(
                ctypes.windll.kernel32.AssignProcessToJobObject(
                    wintypes.HANDLE(job_handle), wintypes.HANDLE(int(proc_handle))
                )
            )
    except Exception:
        pass
    return False


def _terminate_and_close_job(job_handle: Optional[int]) -> None:
    if not job_handle or sys.platform != "win32":
        return
    try:
        ctypes.windll.kernel32.TerminateJobObject(wintypes.HANDLE(job_handle), 0)
    except Exception:
        pass
    try:
        ctypes.windll.kernel32.CloseHandle(wintypes.HANDLE(job_handle))
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Dynamic Pillow Tray Icon
# ---------------------------------------------------------------------------
def create_tray_icon(state: str = "stopped") -> Image.Image:
    """Render a crisp 64x64 RGBA piano-keyboard icon with a status indicator dot."""
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Dark rounded container
    draw.rounded_rectangle((2, 2, 61, 61), radius=12, fill="#161b22", outline="#30363d", width=2)

    # 4 white piano keys inside
    key_top, key_bot = 12, 48
    white_xs = [10, 21, 32, 43]
    for x in white_xs:
        draw.rounded_rectangle((x, key_top, x + 9, key_bot), radius=2, fill="#f0f6fc")

    # 3 black sharp keys
    for bx in (17, 28, 40):
        draw.rectangle((bx, key_top, bx + 5, 33), fill="#0d1117")

    # Status indicator dot in bottom-right
    dot_color = STATE_COLORS.get(state, STATE_COLORS["stopped"])
    draw.ellipse((42, 42, 60, 60), fill="#0d1117")
    draw.ellipse((45, 45, 57, 57), fill=dot_color)
    return img


# ---------------------------------------------------------------------------
# Child Server Subprocess Manager
# ---------------------------------------------------------------------------
class ServerProcessManager:
    """Launches, monitors, and cleanly stops the GPU chord recognition server."""

    def __init__(
        self,
        port: int = 8765,
        use_https: bool = True,
        include_pedal: bool = False,
        python_exe: Path = DEFAULT_PYTHON,
        server_script: Path = RUN_SERVER_SCRIPT,
        log_path: Path = SERVER_LOG_PATH,
    ) -> None:
        self.port = port
        self.use_https = use_https
        self.include_pedal = include_pedal
        self.python_exe = Path(python_exe)
        self.server_script = Path(server_script)
        self.log_path = Path(log_path)

        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[bytes]] = None
        self._log_file: Optional[IO[bytes]] = None
        self._job_handle: Optional[int] = None
        self.desired_running: bool = False
        self.last_error: Optional[str] = None

    @property
    def scheme(self) -> str:
        return "https" if self.use_https else "http"

    def local_url(self) -> str:
        return f"{self.scheme}://127.0.0.1:{self.port}/"

    def lan_url(self) -> str:
        ips = get_lan_ipv4_addresses()
        host = ips[0] if ips else "127.0.0.1"
        return f"{self.scheme}://{host}:{self.port}/"

    def is_running(self) -> bool:
        with self._lock:
            return self._proc is not None and self._proc.poll() is None

    def start(self) -> None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                return

            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            if self._log_file is not None:
                try:
                    self._log_file.close()
                except OSError:
                    pass
            self._log_file = open(self.log_path, "ab")

            cmd = [
                str(self.python_exe),
                "-u",
                str(self.server_script),
                "--port",
                str(self.port),
            ]
            if not self.use_https:
                cmd.append("--http")
            if self.include_pedal:
                cmd.append("--include-pedal")

            creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            self._job_handle = _create_kill_on_close_job()
            self._proc = subprocess.Popen(
                cmd,
                cwd=str(self.server_script.parent),
                stdout=self._log_file,
                stderr=subprocess.STDOUT,
                creationflags=creationflags,
            )
            _assign_process_to_job(self._job_handle, self._proc)
            self.desired_running = True
            self.last_error = None

    def stop(self, timeout_s: float = 5.0) -> None:
        with self._lock:
            self.desired_running = False
            proc = self._proc
            self._proc = None
            log_file = self._log_file
            self._log_file = None
            job_handle = self._job_handle
            self._job_handle = None

        was_alive = proc is not None and proc.poll() is None
        if sys.platform == "win32" and was_alive:
            # Kill entire process tree (handles uv venv 46KB python.exe trampoline + child)
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )

        if job_handle is not None:
            _terminate_and_close_job(job_handle)

        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=timeout_s)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3.0)
            else:
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass

        if log_file is not None:
            try:
                log_file.close()
            except OSError:
                pass

        if was_alive:
            # Give Windows kernel a moment to release child handles, TCP socket, and GPU context
            time.sleep(0.25)

    def restart(self) -> None:
        self.stop()
        self.start()

    def check_health(self) -> bool:
        try:
            resp = httpx.get(
                f"{self.scheme}://127.0.0.1:{self.port}/health",
                verify=False,
                timeout=1.5,
            )
            return resp.status_code == 200
        except Exception:
            return False

    def get_state(self) -> str:
        with self._lock:
            proc = self._proc
            alive = proc is not None and proc.poll() is None
            exit_code = None if (proc is None or alive) else proc.returncode

        if alive:
            return "running" if self.check_health() else "starting"
        if self.desired_running and exit_code not in (None, 0):
            self.last_error = f"Exited with code {exit_code}"
            return "error"
        return "stopped"

    def close(self) -> None:
        self.stop()


# ---------------------------------------------------------------------------
# Tray Controller
# ---------------------------------------------------------------------------
class PianoChordTrayApp:
    """System tray icon + menu + background health monitor."""

    def __init__(self, manager: ServerProcessManager, logger: logging.Logger) -> None:
        self.manager = manager
        self.logger = logger
        self.state: str = "starting"
        self._stop_event = threading.Event()
        self.icon = pystray.Icon(
            name="PianoChordServer",
            icon=create_tray_icon("starting"),
            title="Piano Chord Server — Starting...",
            menu=self._build_menu(),
        )

    def _status_label(self) -> str:
        if self.state == "running":
            return f"Status: Running — {self.manager.lan_url()}"
        if self.state == "starting":
            return "Status: Starting GPU model..."
        if self.state == "error":
            return f"Status: Error ({self.manager.last_error or 'check log'})"
        return "Status: Stopped"

    def _wrap_tray_action(self, label: str, cb):
        def _handler(icon: pystray.Icon, item: pystray.MenuItem) -> None:
            try:
                cb()
            except Exception as exc:
                self.logger.warning("Tray plugin action '%s' failed: %s", label, exc)

        return _handler

    def _build_menu(self) -> pystray.Menu:
        items = [
            pystray.MenuItem(lambda item: self._status_label(), None, enabled=False),
            pystray.MenuItem("Open Web UI", self._on_open_ui, default=True),
            pystray.MenuItem("Copy LAN URL", self._on_copy_lan_url),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                "Start Server",
                self._on_start_server,
                enabled=lambda item: not self.manager.is_running(),
            ),
            pystray.MenuItem(
                "Stop Server",
                self._on_stop_server,
                enabled=lambda item: self.manager.is_running(),
            ),
            pystray.MenuItem("Restart Server", self._on_restart_server),
            pystray.MenuItem("Open Server Log", self._on_open_log),
            pystray.Menu.SEPARATOR,
        ]
        plugin_actions = load_tray_actions(RUNTIME_DIR / "plugins")
        if plugin_actions:
            for label, callback in plugin_actions:
                items.append(pystray.MenuItem(label, self._wrap_tray_action(label, callback)))
            items.append(pystray.Menu.SEPARATOR)
        items.extend(
            [
                pystray.MenuItem(
                    "Start on Boot",
                    self._on_toggle_autostart,
                    checked=lambda item: is_autostart_enabled(),
                ),
                pystray.MenuItem("Quit", self._on_quit),
            ]
        )
        return pystray.Menu(*items)

    def _on_open_ui(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        webbrowser.open(self.manager.local_url())

    def _on_copy_lan_url(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        url = self.manager.lan_url()
        try:
            creationflags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            subprocess.run(
                ["clip.exe"],
                input=url.encode("utf-8"),
                check=True,
                creationflags=creationflags,
            )
            self.logger.info("Copied LAN URL to clipboard: %s", url)
        except Exception as exc:
            self.logger.warning("Failed to copy URL: %s", exc)

    def _on_start_server(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self.logger.info("Tray action: Start Server")
        self.manager.start()
        self._refresh_status(force=True)

    def _on_stop_server(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self.logger.info("Tray action: Stop Server")
        self.manager.stop()
        self._refresh_status(force=True)

    def _on_restart_server(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self.logger.info("Tray action: Restart Server")
        self.manager.restart()
        self._refresh_status(force=True)

    def _on_open_log(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self.manager.log_path.parent.mkdir(parents=True, exist_ok=True)
        if not self.manager.log_path.exists():
            self.manager.log_path.touch()
        try:
            os.startfile(str(self.manager.log_path))
        except Exception as exc:
            self.logger.warning("Failed to open log: %s", exc)

    def _on_toggle_autostart(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        if is_autostart_enabled():
            disable_autostart()
            self.logger.info("Disabled Start on Boot")
        else:
            cmd = enable_autostart()
            self.logger.info("Enabled Start on Boot: %s", cmd)
        self.icon.update_menu()

    def _on_quit(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self.logger.info("Tray action: Quit")
        self._stop_event.set()
        self.manager.close()
        icon.stop()

    def _refresh_status(self, force: bool = False) -> None:
        new_state = self.manager.get_state()
        if force or new_state != self.state:
            self.state = new_state
            self.icon.icon = create_tray_icon(new_state)
            if new_state == "running":
                self.icon.title = f"Piano Chord Server — {self.manager.lan_url()}"
            elif new_state == "starting":
                self.icon.title = "Piano Chord Server — Starting..."
            elif new_state == "error":
                self.icon.title = "Piano Chord Server — Error"
            else:
                self.icon.title = "Piano Chord Server — Stopped"
            self.icon.update_menu()

    def _monitor_loop(self) -> None:
        while not self._stop_event.is_set():
            self._refresh_status()
            interval = 1.0 if self.state == "starting" else 2.5
            self._stop_event.wait(interval)

    def run(self) -> None:
        self.logger.info(
            "Starting tray app (port=%d, https=%s, include_pedal=%s)",
            self.manager.port,
            self.manager.use_https,
            self.manager.include_pedal,
        )
        self.manager.start()
        monitor = threading.Thread(target=self._monitor_loop, daemon=True)
        monitor.start()
        try:
            self.icon.run()
        finally:
            self._stop_event.set()
            self.manager.close()
            self.logger.info("Tray app exited cleanly")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Piano Chord Server System Tray")
    parser.add_argument("--install-startup", action="store_true", help="Enable HKCU Run auto-start and exit")
    parser.add_argument("--uninstall-startup", action="store_true", help="Disable HKCU Run auto-start and exit")
    parser.add_argument("--port", type=int, default=8765, help="Server TCP port (default: 8765)")
    parser.add_argument("--http", action="store_true", help="Use HTTP/WS instead of HTTPS/WSS")
    parser.add_argument("--include-pedal", action="store_true", help="Enable sustain pedal CRNN")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    if args.install_startup:
        cmd = enable_autostart()
        print(f"Enabled Start on Boot: {cmd}")
        return 0
    if args.uninstall_startup:
        removed = disable_autostart()
        print("Disabled Start on Boot" if removed else "Start on Boot was not enabled")
        return 0

    logger = _configure_logging()
    mutex = _acquire_single_instance_mutex()
    if mutex == 0:
        logger.info("Another PianoChordServerTray instance is already running; exiting.")
        return 0

    manager = ServerProcessManager(
        port=args.port,
        use_https=not args.http,
        include_pedal=args.include_pedal,
    )
    app = PianoChordTrayApp(manager=manager, logger=logger)
    app.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
