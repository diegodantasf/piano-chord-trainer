# Piano Chord GPU Server (LAN)

Local-network FastAPI + WebSocket + HTTPS/WSS server powered by ByteDance's High-Resolution Piano Transcription CRNN on CUDA (`NVIDIA GeForce RTX 2070 SUPER`) and a deterministic 88-key (`A0–C8`) chord/inversion/slash-chord decoder.

> **Runtime footprint:** Source code lives here in `chord-server\`. The Python 3.11 CUDA virtualenv, `172 MB` checkpoint, and generated TLS certificates live outside OneDrive at `%LOCALAPPDATA%\piano-chord-server\` (or `~/.cache/piano-chord-server/`).

## Quick Start

### System Tray & Start on Boot (Recommended)

A Sunshine-style Windows System Tray controller (`tray_app.py`) manages the server in the background and is registered to start automatically on Windows login (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\PianoChordServerTray`).

- **Right-click the Piano icon** in the Windows system tray (near the clock) to:
  - **Open Web UI** (or double-click the tray icon)
  - **Copy LAN URL** (`https://<lan-ip>:8765/`)
  - **Start Server** / **Stop Server** (frees 100% of GPU VRAM without closing the tray icon) / **Restart Server**
  - **Open Server Log** (`%LOCALAPPDATA%\piano-chord-server\logs\server.log`)
  - **Start on Boot** (toggle auto-start on/off anytime)
  - **Quit** (cleanly stops the GPU server and removes the tray icon)
- **Re-launching after Quit:** Search **Piano Chord Server** in the Windows Start Menu (or run `pythonw.exe tray_app.py`).

### CLI Launch

```powershell
.\start_server.ps1
```

Or with custom flags:

```powershell
# Plain HTTP/WS instead of HTTPS/WSS
.\start_server.ps1 --http

# Enable sustain pedal CRNN (~188 ms instead of ~115 ms per 1.5s window)
.\start_server.ps1 --include-pedal

# Require an API token
.\start_server.ps1 --token my-secret-token

# Regenerate the self-signed LAN TLS certificate (e.g. if your LAN IP changed)
.\start_server.ps1 --regen-cert
```

On startup, the server prints its local and LAN URLs (for example `https://192.168.18.5:8765/` and `wss://192.168.18.5:8765/ws/stream`).

## Windows Firewall (Private LAN Only)

To allow your phone or other devices on your home Wi-Fi to reach port `8765` **without** exposing it to public networks, run this once in an **Administrator PowerShell**:

```powershell
New-NetFirewallRule -DisplayName "Piano Chord Server (LAN)" -Direction Inbound -Protocol TCP -LocalPort 8765 -Profile Private -Action Allow
```

## Using From Mobile Chrome (`https://...` + `wss://...`)

Mobile Chrome blocks `navigator.mediaDevices.getUserMedia()` on non-HTTPS LAN IPs and blocks `ws://` from `https://` pages (like `https://diegodantasf.github.io/piano-chord-trainer/`).

1. Open `https://<YOUR-LAN-IP>:8765/` on your phone's Chrome browser (e.g. `https://192.168.18.5:8765/`).
2. Tap **Advanced** → **Proceed to 192.168.18.5 (unsafe)** once to trust the local self-signed certificate for this session.
3. Tap **Start Mic Stream** in the built-in Live Piano Chord Test UI (or connect `piano-chord-trainer` to `wss://<YOUR-LAN-IP>:8765/ws/stream`).

## API Endpoints

- `GET /` — Mobile-first Live Piano Chord Test UI (88-key mini piano, chord & inversion badge, confidence bar, active notes, RMS meter, GPU latency).
- `GET /health` — GPU name, VRAM usage, model mode (`note_only` / `note_pedal`), inference count & average latency, active LAN IPs.
- `POST /analyze/chunk` — Analyze a short audio chunk:
  - Raw PCM body (`application/octet-stream`, query params `format=int16|float32`, `sr=16000`), or
  - Multipart `file` upload (`wav`, `flac`, `ogg`, `mp3`).
- `POST /analyze/file` — Upload a full piano recording (`file`) and receive merged `{start_s, end_s, chord, confidence, active_midis}` segments plus per-window frames (`window_s=1.5`, `hop_ms=500`).
- `WS /ws/stream` — Real-time binary PCM streaming (`sr=16000`, `format=int16`, `window_s=1.5`, `hop_ms=100`, `smooth=true`). Supports JSON control messages `{"type": "ping"}`, `{"type": "reset"}`, `{"type": "config", ...}`, and custom plugin message types.
- `POST /hooks/{event_name}` — Generic lifecycle hook endpoint accepting optional audio (`file` upload or raw binary PCM with `format`/`sr`) plus JSON metadata (`X-Hook-Metadata` header or JSON body).

## Runtime Plugins & Hooks

Optional local extensions live outside the repository under `%LOCALAPPDATA%\piano-chord-server\plugins\*.py` (or `CHORD_SERVER_PLUGINS_DIR`). Each plugin module may expose:

- `register(ctx)` — Receives `PluginContext(app, config, registry)` to register `ctx.on_event(event_name, handler)`, `ctx.on_ws_message(message_type, handler)`, `ctx.add_tray_action(label, callback)`, or mount custom FastAPI routes on `ctx.app`.
- `get_tray_actions()` — Optional callable returning `[(label, callback), ...]` items added to the Windows system tray menu.

## LAN Security

- `LANOnlyMiddleware` restricts HTTP and WebSocket connections strictly to loopback (`127.0.0.1`, `::1`), RFC 1918 private LAN ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), and link-local addresses. Any non-LAN IP is rejected (`403` HTTP / `1008` WebSocket).
- Supports Chrome **Private Network Access** preflights (`Access-Control-Allow-Private-Network: true`) for `https://diegodantasf.github.io`.
- Optional token auth via `--token` or `CHORD_SERVER_TOKEN` (`Authorization: Bearer <token>` or `?token=<token>`).

## Running Tests

```powershell
& "$env:LOCALAPPDATA\piano-chord-server\.venv\Scripts\python.exe" -m pytest -v
```
