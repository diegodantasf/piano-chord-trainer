"""Windows HKCU Run registry auto-start management for Piano Chord Server Tray."""

from __future__ import annotations

from pathlib import Path
import winreg

from engine.piano_model import default_runtime_dir


RUN_KEY_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
DEFAULT_VALUE_NAME = "PianoChordServerTray"
DEFAULT_PYTHONW = default_runtime_dir() / ".venv" / "Scripts" / "pythonw.exe"
DEFAULT_TRAY_SCRIPT = Path(__file__).resolve().parent.parent / "tray_app.py"


def get_startup_command(
    pythonw_path: str | Path = DEFAULT_PYTHONW,
    tray_script_path: str | Path = DEFAULT_TRAY_SCRIPT,
) -> str:
    """Build the quoted Windows Run command string."""
    return f'"{Path(pythonw_path)}" "{Path(tray_script_path)}"'


def is_autostart_enabled(value_name: str = DEFAULT_VALUE_NAME) -> bool:
    """Return True if the HKCU Run entry exists and is non-empty."""
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_READ
        ) as key:
            val, _ = winreg.QueryValueEx(key, value_name)
            return bool(str(val).strip())
    except FileNotFoundError:
        return False
    except OSError:
        return False


def enable_autostart(
    pythonw_path: str | Path = DEFAULT_PYTHONW,
    tray_script_path: str | Path = DEFAULT_TRAY_SCRIPT,
    value_name: str = DEFAULT_VALUE_NAME,
) -> str:
    """Register the tray app in HKCU Run so it starts on Windows login/boot."""
    cmd = get_startup_command(pythonw_path=pythonw_path, tray_script_path=tray_script_path)
    with winreg.CreateKeyEx(
        winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_SET_VALUE
    ) as key:
        winreg.SetValueEx(key, value_name, 0, winreg.REG_SZ, cmd)
    return cmd


def disable_autostart(value_name: str = DEFAULT_VALUE_NAME) -> bool:
    """Remove the tray app from HKCU Run. Returns True if removed, False if absent."""
    try:
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_SET_VALUE
        ) as key:
            winreg.DeleteValue(key, value_name)
        return True
    except FileNotFoundError:
        return False
