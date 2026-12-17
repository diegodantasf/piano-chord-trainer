"""Comprehensive Phase 2 tests for the LAN GPU Piano Chord Server."""

from __future__ import annotations

import asyncio
import io
import ipaddress
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from cryptography import x509
from fastapi.testclient import TestClient
import httpx
import numpy as np
import pytest
import soundfile as sf

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from benchmarks.run_phase1_benchmark import (  # noqa: E402
    ROFORMER_PIANO_PATH,
    run_accuracy_suite,
    synthesize_chord_clip,
)
from engine import ChordDecoder, PianoModelEngine  # noqa: E402
from engine.piano_model import SAMPLE_RATE  # noqa: E402
from server.app import create_app  # noqa: E402
from server.config import ServerConfig  # noqa: E402
from server.security import LANOnlyMiddleware, is_private_lan_ip  # noqa: E402
from server.tls import ensure_self_signed_cert, get_lan_ipv4_addresses  # noqa: E402


@pytest.fixture(scope="module")
def shared_engine() -> PianoModelEngine:
    return PianoModelEngine.load_model(include_pedal=False, device="cuda", warmup=True)


@pytest.fixture()
def client(shared_engine: PianoModelEngine) -> TestClient:
    cfg = ServerConfig(
        include_pedal=False,
        https=False,
        enable_plugins=False,
        allow_testclient=True,
    )
    app = create_app(cfg, engine=shared_engine)
    with TestClient(app) as c:
        yield c


def _float_to_int16_bytes(audio: np.ndarray) -> bytes:
    clipped = np.clip(audio, -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def _float_to_wav_bytes(audio: np.ndarray, sr: int = SAMPLE_RATE) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


# ---------------------------------------------------------------------------
# 1. Health & GPU check
# ---------------------------------------------------------------------------
def test_health_endpoint(client: TestClient) -> None:
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["cuda"] is True
    assert "RTX 2070 SUPER" in (data["gpu_name"] or "")
    assert data["include_pedal"] is False
    assert data["model_mode"] == "note_only"


def test_root_ui_served(client: TestClient) -> None:
    resp = client.get("/")
    assert resp.status_code == 200
    assert "Piano Chord GPU Studio" in resp.text


# ---------------------------------------------------------------------------
# 2. LAN-only IP filtering & optional token authentication
# ---------------------------------------------------------------------------
def test_is_private_lan_ip_rules() -> None:
    for ok_ip in ("127.0.0.1", "192.168.18.42", "10.0.0.5", "172.16.5.10", "::1", "::ffff:192.168.18.5"):
        assert is_private_lan_ip(ok_ip) is True, f"Expected allowed: {ok_ip}"

    for bad_ip in ("8.8.8.8", "1.1.1.1", "172.32.0.1", "203.0.113.5", "not-an-ip", ""):
        assert is_private_lan_ip(bad_ip) is False, f"Expected blocked: {bad_ip}"

    assert is_private_lan_ip("testclient", allow_testclient=False) is False
    assert is_private_lan_ip("testclient", allow_testclient=True) is True


def test_lan_middleware_blocks_public_ip_http_and_ws(shared_engine: PianoModelEngine) -> None:
    cfg = ServerConfig(include_pedal=False, allow_testclient=False)
    app = create_app(cfg, engine=shared_engine)

    # Raw ASGI probe simulating public IP 8.8.8.8
    async def _probe_http() -> int:
        sent = []
        scope = {
            "type": "http",
            "method": "GET",
            "path": "/health",
            "headers": [],
            "query_string": b"",
            "client": ("8.8.8.8", 54321),
        }

        async def recv():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(msg):
            sent.append(msg)

        await app(scope, recv, send)
        return sent[0]["status"]

    async def _probe_ws() -> int:
        sent = []
        scope = {
            "type": "websocket",
            "path": "/ws/stream",
            "headers": [],
            "query_string": b"",
            "client": ("1.1.1.1", 54321),
        }

        async def recv():
            return {"type": "websocket.connect"}

        async def send(msg):
            sent.append(msg)

        await app(scope, recv, send)
        return sent[0]["code"]

    assert asyncio.run(_probe_http()) == 403
    assert asyncio.run(_probe_ws()) == 1008


def test_optional_token_auth(shared_engine: PianoModelEngine) -> None:
    cfg = ServerConfig(
        include_pedal=False,
        api_token="secret-piano-token",
        allow_testclient=True,
    )
    app = create_app(cfg, engine=shared_engine)
    with TestClient(app) as c:
        assert c.get("/health").status_code == 401
        assert c.get("/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert c.get("/health", headers={"Authorization": "Bearer secret-piano-token"}).status_code == 200
        assert c.get("/health?token=secret-piano-token").status_code == 200


# ---------------------------------------------------------------------------
# 3. CORS + Chrome Private Network Access preflight
# ---------------------------------------------------------------------------
def test_cors_and_private_network_access_preflight(client: TestClient) -> None:
    resp = client.options(
        "/analyze/chunk",
        headers={
            "Origin": "https://diegodantasf.github.io",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Private-Network": "true",
        },
    )
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == "https://diegodantasf.github.io"
    assert resp.headers.get("access-control-allow-private-network") == "true"


# ---------------------------------------------------------------------------
# 4. POST /analyze/chunk (raw Int16 PCM + WAV upload + silence short-circuit)
# ---------------------------------------------------------------------------
def test_analyze_chunk_pcm_and_wav(client: TestClient) -> None:
    cmaj7 = synthesize_chord_clip([48, 60, 64, 67, 71], duration_s=1.5)
    resp1 = client.post(
        "/analyze/chunk?format=int16&sr=16000",
        content=_float_to_int16_bytes(cmaj7),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert resp1.status_code == 200
    d1 = resp1.json()
    assert d1["chord"] == "Cmaj7"
    assert 0.0 < d1["infer_ms"] < 1000.0

    gb = synthesize_chord_clip([47, 55, 59, 62], duration_s=1.5)
    resp2 = client.post(
        "/analyze/chunk",
        files={"file": ("gb.wav", _float_to_wav_bytes(gb), "audio/wav")},
    )
    assert resp2.status_code == 200
    d2 = resp2.json()
    assert d2["chord"] == "G/B"
    assert 0.0 < d2["infer_ms"] < 1000.0

    silence = np.zeros(int(1.5 * SAMPLE_RATE), dtype=np.float32)
    resp3 = client.post(
        "/analyze/chunk?format=int16&sr=16000",
        content=_float_to_int16_bytes(silence),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert resp3.status_code == 200
    d3 = resp3.json()
    assert d3["chord"] == "N"
    assert d3["infer_ms"] == 0.0


# ---------------------------------------------------------------------------
# 5. POST /analyze/file (real piano audio or synthetic progression)
# ---------------------------------------------------------------------------
def test_analyze_file_segments(client: TestClient) -> None:
    if ROFORMER_PIANO_PATH is not None and ROFORMER_PIANO_PATH.exists():
        wav, sr = sf.read(str(ROFORMER_PIANO_PATH), dtype="float32")
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        clip = wav[: 8 * sr]
        wav_bytes = _float_to_wav_bytes(clip, sr=sr)
        expect_real = True
    else:
        c_clip = synthesize_chord_clip([48, 60, 64, 67], duration_s=2.0)
        f_clip = synthesize_chord_clip([41, 53, 57, 60], duration_s=2.0)
        clip = np.concatenate([c_clip, f_clip])
        wav_bytes = _float_to_wav_bytes(clip, sr=SAMPLE_RATE)
        expect_real = False

    resp = client.post(
        "/analyze/file?window_s=1.5&hop_ms=500",
        files={"file": ("test.wav", wav_bytes, "audio/wav")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["segments"]) >= 2
    chords_found = [seg["chord"] for seg in data["segments"]]
    if expect_real:
        assert any("F" in c for c in chords_found), f"Expected F chord in {chords_found}"
        assert "C/E" in chords_found, f"Expected C/E in {chords_found}"
    else:
        assert "C" in chords_found and "F" in chords_found


# ---------------------------------------------------------------------------
# 6. WS /ws/stream (C -> G/B -> Am -> F + silence + ping/pong)
# ---------------------------------------------------------------------------
def test_ws_stream_progression_and_silence(client: TestClient) -> None:
    prog = [
        ("C", synthesize_chord_clip([48, 60, 64, 67], duration_s=1.4)),
        ("G/B", synthesize_chord_clip([47, 55, 59, 62], duration_s=1.4)),
        ("Am", synthesize_chord_clip([45, 57, 60, 64], duration_s=1.4)),
        ("F", synthesize_chord_clip([41, 53, 57, 60], duration_s=1.4)),
    ]
    silence = np.zeros(int(1.2 * SAMPLE_RATE), dtype=np.float32)

    detected_chords: list[str] = []
    chunk_samples = 1600  # 100 ms @ 16 kHz

    with client.websocket_connect("/ws/stream?sr=16000&format=int16&hop_ms=150&smooth=true") as ws:
        ws.send_text(json.dumps({"type": "ping"}))
        pong = ws.receive_json()
        assert pong["type"] == "pong"

        for expected_name, clip in prog:
            pcm = _float_to_int16_bytes(clip)
            step = chunk_samples * 2
            for off in range(0, len(pcm), step):
                ws.send_bytes(pcm[off : off + step])
                time.sleep(0.12)  # allow GPU worker to process each hop under desktop GPU load

            # Poll until expected_name is emitted or retries exhausted
            chord_start_idx = len(detected_chords)
            for _ in range(10):
                time.sleep(0.15)
                ws.send_text(json.dumps({"type": "ping"}))
                msg = ws.receive_json()
                while msg["type"] != "pong":
                    if msg["type"] == "chord":
                        detected_chords.append(msg["chord"])
                    msg = ws.receive_json()
                if expected_name in detected_chords[chord_start_idx:]:
                    break

        # Stream silence and confirm reset to N
        sil_pcm = _float_to_int16_bytes(silence)
        step = chunk_samples * 2
        for off in range(0, len(sil_pcm), step):
            ws.send_bytes(sil_pcm[off : off + step])
            time.sleep(0.12)

        last_chord = None
        for _ in range(10):
            time.sleep(0.15)
            ws.send_text(json.dumps({"type": "ping"}))
            msg = ws.receive_json()
            while msg["type"] != "pong":
                if msg["type"] == "chord":
                    last_chord = msg["chord"]
                    detected_chords.append(last_chord)
                msg = ws.receive_json()
            if last_chord == "N":
                break

    # Check all 4 target chords appeared in chronological order
    order_idx = 0
    for target in ("C", "G/B", "Am", "F"):
        while order_idx < len(detected_chords) and detected_chords[order_idx] != target:
            order_idx += 1
        assert order_idx < len(detected_chords), (
            f"Missing {target} in order from streamed detections: {detected_chords}"
        )
        order_idx += 1

    assert last_chord == "N", f"Expected trailing silence to settle to 'N', got {last_chord}"


# ---------------------------------------------------------------------------
# 7. TLS cert generation + Live HTTPS Uvicorn subprocess smoke test
# ---------------------------------------------------------------------------
def test_tls_cert_generation_and_https_smoke() -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        cert_dir = Path(tmpdir)
        cert_path, key_path, lan_ips = ensure_self_signed_cert(cert_dir)
        assert cert_path.exists() and key_path.exists()

        cert = x509.load_pem_x509_certificate(cert_path.read_bytes())
        san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        san_ips = {str(ip) for ip in san.get_values_for_type(x509.IPAddress)}
        assert "127.0.0.1" in san_ips
        for ip in get_lan_ipv4_addresses():
            assert ip in san_ips

    # Live HTTPS Uvicorn smoke test on test port 18765
    test_port = 18765
    proc = subprocess.Popen(
        [
            sys.executable,
            str(ROOT_DIR / "run_server.py"),
            "--host",
            "127.0.0.1",
            "--port",
            str(test_port),
        ],
        cwd=str(ROOT_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        deadline = time.time() + 30.0
        health_data = None
        with httpx.Client(verify=False, timeout=2.0) as hc:
            while time.time() < deadline:
                if proc.poll() is not None:
                    out = proc.stdout.read() if proc.stdout else ""
                    pytest.fail(f"HTTPS server exited early ({proc.returncode}):\n{out}")
                try:
                    r = hc.get(f"https://127.0.0.1:{test_port}/health")
                    if r.status_code == 200:
                        health_data = r.json()
                        break
                except Exception:
                    time.sleep(0.5)

        assert health_data is not None, "Timed out waiting for HTTPS /health"
        assert health_data["cuda"] is True
        assert health_data["https"] is True
        assert "RTX 2070 SUPER" in (health_data["gpu_name"] or "")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


# ---------------------------------------------------------------------------
# 8. Accuracy Non-Regression on 36-case synthetic suite
# ---------------------------------------------------------------------------
def test_accuracy_non_regression(shared_engine: PianoModelEngine) -> None:
    decoder = ChordDecoder()
    res = run_accuracy_suite(shared_engine, decoder, degraded=False)
    assert res["passed"] >= 35, f"Regression detected: {res['passed']}/36, failures={res['failures']}"


# ---------------------------------------------------------------------------
# 9. Regression fixes for phone streaming: Bug #1 onset spread & Bug #2 gain
# ---------------------------------------------------------------------------
def test_am_to_f_shared_note_onset_spread_and_real_arpeggio(shared_engine: PianoModelEngine) -> None:
    decoder = ChordDecoder()
    # Bug #1: Am (0.9s) followed immediately by F block chord (0.6s) shares A & C
    am = synthesize_chord_clip([45, 57, 60, 64], duration_s=0.9)
    f_block = synthesize_chord_clip([41, 53, 57, 60], duration_s=0.6)
    seq = np.concatenate([am, f_block])
    res = shared_engine.infer_window(seq, False)
    dec = decoder.decode(res)
    assert dec.chord == "F", f"Expected F after Am->F transition, got {dec.chord}"
    assert dec.onset_spread_ms <= 60.0, (
        f"Shared notes should not inflate F block chord onset_spread_ms: got {dec.onset_spread_ms}"
    )

    # True arpeggio inside the recent 600ms lookback (110ms per note staggered = ~330ms spread)
    arp = np.zeros(int(1.5 * SAMPLE_RATE), dtype=np.float32)
    for idx, midi in enumerate([48, 60, 64, 67]):
        start_s = 0.90 + idx * 0.11
        tone = synthesize_chord_clip([midi], duration_s=1.5 - start_s)
        start = int(start_s * SAMPLE_RATE)
        arp[start : start + tone.size] += tone
    peak = float(np.max(np.abs(arp)))
    if peak > 0:
        arp = (arp * (0.5 / peak)).astype(np.float32)
    res_arp = shared_engine.infer_window(arp, False)
    dec_arp = decoder.decode(res_arp, tail_ms=80.0)
    assert dec_arp.onset_spread_ms > 165.0, (
        f"Expected staggered arpeggio onset_spread_ms > 165ms, got {dec_arp.onset_spread_ms}"
    )


def test_quiet_phone_mic_recovery_and_noise_rejection(client: TestClient) -> None:
    # Bug #2: -44 dBFS quiet phone recording of Cmaj7 must still decode accurately
    cmaj7 = synthesize_chord_clip([48, 60, 64, 67, 71], duration_s=1.5)
    cmaj7_quiet = (cmaj7 / max(1e-6, float(np.max(np.abs(cmaj7))))) * 0.035
    resp = client.post(
        "/analyze/chunk?format=int16&sr=16000",
        content=_float_to_int16_bytes(cmaj7_quiet),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert resp.status_code == 200
    d = resp.json()
    assert d["chord"] == "Cmaj7", f"Expected quiet Cmaj7 recovery, got {d}"
    assert d["confidence"] >= 0.65, f"Expected boosted confidence >= 0.65, got {d['confidence']}"

    # Ambient room white noise at ~-40 dBFS must NOT hallucinate a chord after normalization
    rng = np.random.default_rng(42)
    noise = (rng.normal(0.0, 0.01, size=int(1.5 * SAMPLE_RATE))).astype(np.float32)
    resp_noise = client.post(
        "/analyze/chunk?format=int16&sr=16000",
        content=_float_to_int16_bytes(noise),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert resp_noise.status_code == 200
    assert resp_noise.json()["chord"] == "N"


# ---------------------------------------------------------------------------
# 10. Generic runtime plugin loader & HTTP/WS hook dispatch
# ---------------------------------------------------------------------------
def test_generic_plugin_hooks(shared_engine: PianoModelEngine) -> None:
    with tempfile.TemporaryDirectory() as tmpdir:
        plugin_path = Path(tmpdir) / "sample_hook.py"
        plugin_path.write_text(
            "\n".join(
                [
                    "received_http = []",
                    "received_ws = []",
                    "",
                    "def register(ctx):",
                    "    def on_http(meta, audio):",
                    "        received_http.append((dict(meta), int(audio.size)))",
                    "        return {'ok': True, 'samples': int(audio.size)}",
                    "    async def on_ws(cmd, audio, send_json):",
                    "        received_ws.append((dict(cmd), int(audio.size)))",
                    "        await send_json({'type': 'hook_ack', 'echo': cmd.get('tag')})",
                    "    ctx.on_event('chord_confirmed', on_http)",
                    "    ctx.on_ws_message('chord_confirmed', on_ws)",
                    "    @ctx.app.get('/plugin-ping')",
                    "    async def plugin_ping():",
                    "        return {'http_count': len(received_http), 'ws_count': len(received_ws)}",
                ]
            ),
            encoding="utf-8",
        )

        cfg = ServerConfig(
            include_pedal=False,
            https=False,
            plugins_dir=Path(tmpdir),
            enable_plugins=True,
            allow_testclient=True,
        )
        app = create_app(cfg, engine=shared_engine)
        with TestClient(app) as c:
            h = c.get("/health").json()
            assert "sample_hook" in h["loaded_plugins"]

            clip = synthesize_chord_clip([48, 60, 64, 67], duration_s=0.5)
            resp = c.post(
                "/hooks/chord_confirmed?format=int16&sr=16000",
                content=_float_to_int16_bytes(clip),
                headers={
                    "Content-Type": "application/octet-stream",
                    "X-Hook-Metadata": json.dumps({"target_chord": "C"}),
                },
            )
            assert resp.status_code == 200
            body = resp.json()
            assert body["handled_by"] == 1
            assert body["results"][0]["samples"] == clip.size

            with c.websocket_connect("/ws/stream?sr=16000&format=int16") as ws:
                ws.send_bytes(_float_to_int16_bytes(clip[:1600]))
                ws.send_text(json.dumps({"type": "chord_confirmed", "tag": "ws-test"}))
                ack = ws.receive_json()
                assert ack == {"type": "hook_ack", "echo": "ws-test"}

            ping = c.get("/plugin-ping").json()
            assert ping == {"http_count": 1, "ws_count": 1}


# ---------------------------------------------------------------------------
# 11. Center-piano MIDI range filtering (C3-E5 = 48..76)
# ---------------------------------------------------------------------------
def test_center_piano_midi_range_filtering(client: TestClient) -> None:
    # Center triad (C4-E4-G4 = 60, 64, 67) decodes cleanly inside 48..76
    c_mid = synthesize_chord_clip([60, 64, 67], duration_s=1.2)
    r_mid = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=48&max_midi=76",
        content=_float_to_int16_bytes(c_mid),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_mid.status_code == 200
    d_mid = r_mid.json()
    assert d_mid["chord"] == "C"
    assert d_mid["confidence"] >= 0.90

    # Low sub-C3 chord (C2-E2-G2 = 36, 40, 43) is excluded -> 'N'
    c_low = synthesize_chord_clip([36, 40, 43], duration_s=1.2)
    r_low = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=48&max_midi=76",
        content=_float_to_int16_bytes(c_low),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_low.status_code == 200
    assert r_low.json()["chord"] == "N"

    # High above-E5 chord (C6-E6-G6 = 84, 88, 91) is excluded -> 'N'
    c_high = synthesize_chord_clip([84, 88, 91], duration_s=1.2)
    r_high = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=48&max_midi=76",
        content=_float_to_int16_bytes(c_high),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_high.status_code == 200
    assert r_high.json()["chord"] == "N"

    # Real piano A2 + A3-C4-E4: full mode includes A2 (45), center mode excludes < 48
    am_with_a2 = synthesize_chord_clip([45, 57, 60, 64], duration_s=1.2)
    r_full = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=21&max_midi=108",
        content=_float_to_int16_bytes(am_with_a2),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_full.status_code == 200
    assert 45 in r_full.json()["active_midis"]

    r_center = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=48&max_midi=76",
        content=_float_to_int16_bytes(am_with_a2),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_center.status_code == 200
    d_am = r_center.json()
    assert d_am["chord"] in ("Am", "Am/C")
    assert all(48 <= m <= 76 for m in d_am["active_midis"]), (
        f"Expected all active_midis within 48..76, got {d_am['active_midis']}"
    )

    # Center Am + sub-C3 D2 rumble (73.4 Hz) stays 'Am' in center mode (never 'Am/D')
    t = np.arange(int(1.2 * SAMPLE_RATE), dtype=np.float32) / SAMPLE_RATE
    rumble = 0.25 * np.sin(2.0 * np.pi * 73.42 * t).astype(np.float32)
    am_rumble = np.clip(synthesize_chord_clip([57, 60, 64], duration_s=1.2) + rumble, -0.95, 0.95)
    r_rum = client.post(
        "/analyze/chunk?format=int16&sr=16000&min_midi=48&max_midi=76",
        content=_float_to_int16_bytes(am_rumble),
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_rum.status_code == 200
    assert r_rum.json()["chord"] == "Am"
