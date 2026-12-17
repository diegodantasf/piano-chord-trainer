"""FastAPI + WebSocket server for real-time and batch GPU piano chord recognition."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import inspect
import json
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
import numpy as np

from engine.chord_decoder import ChordDecoder, ChordStreamSmoother
from engine.piano_model import SAMPLE_RATE, PianoModelEngine
from server.audio_utils import (
    RollingAudioBuffer,
    compute_rms_db,
    decode_audio_file,
    decode_pcm_bytes,
    normalize_for_piano_model,
    resample_if_needed,
)
from server.config import ServerConfig
from server.hooks import HookRegistry, load_plugins
from server.security import CORS_ALLOW_ORIGIN_REGEX, LANOnlyMiddleware
from server.tls import get_lan_ipv4_addresses


STATIC_INDEX_PATH = Path(__file__).resolve().parent / "static" / "index.html"


def _merge_segments(frames: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge consecutive identical chord frames into clean time-stamped segments."""
    if not frames:
        return []
    segments: list[dict[str, Any]] = []
    cur: Optional[dict[str, Any]] = None

    for fr in frames:
        chord = fr["chord"]
        if cur is not None and cur["chord"] == chord:
            cur["end_s"] = fr["end_s"]
            cur["confidence"] = round(max(cur["confidence"], fr["confidence"]), 4)
            if fr["active_midis"]:
                cur["active_midis"] = fr["active_midis"]
        else:
            if cur is not None:
                segments.append(cur)
            cur = {
                "start_s": fr["start_s"],
                "end_s": fr["end_s"],
                "chord": chord,
                "confidence": fr["confidence"],
                "active_midis": list(fr["active_midis"]),
            }
    if cur is not None:
        segments.append(cur)
    return segments


def create_app(
    config: Optional[ServerConfig] = None,
    engine: Optional[PianoModelEngine] = None,
) -> FastAPI:
    cfg = config or ServerConfig()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if app.state.engine is None:
            app.state.engine = await asyncio.to_thread(
                PianoModelEngine.load_model,
                cfg.checkpoint_path,
                cfg.device,
                cfg.include_pedal,
                True,
            )
        yield

    app = FastAPI(
        title="Piano Chord Recognition Server (LAN)",
        version="1.0.0",
        lifespan=lifespan,
    )
    app.state.config = cfg
    app.state.engine = engine
    app.state.decoder = ChordDecoder(
        note_threshold=cfg.note_threshold,
        tail_ms=cfg.tail_ms,
        edge_skip_ms=cfg.edge_skip_ms,
        min_midi=cfg.min_midi,
        max_midi=cfg.max_midi,
    )
    app.state.gpu_lock = asyncio.Lock()
    app.state.total_inferences = 0
    app.state.total_infer_ms = 0.0
    app.state.last_infer_ms = 0.0
    hooks = HookRegistry()
    app.state.hooks = hooks
    if cfg.enable_plugins:
        load_plugins(cfg.plugins_dir, app, cfg, hooks)

    # Middleware order: CORSMiddleware first, then LANOnlyMiddleware outermost
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=CORS_ALLOW_ORIGIN_REGEX,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_private_network=True,
    )
    app.add_middleware(
        LANOnlyMiddleware,
        api_token=cfg.api_token,
        allow_testclient=cfg.allow_testclient,
    )

    def _record_infer(infer_ms: float) -> None:
        app.state.total_inferences += 1
        app.state.total_infer_ms += infer_ms
        app.state.last_infer_ms = infer_ms

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(STATIC_INDEX_PATH)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        eng: PianoModelEngine = app.state.engine
        stats = eng.get_stats()
        n = app.state.total_inferences
        avg_ms = round(app.state.total_infer_ms / n, 2) if n > 0 else 0.0
        return {
            "status": "ok",
            **stats,
            "model_mode": "note_pedal" if eng.include_pedal else "note_only",
            "window_seconds": cfg.window_seconds,
            "hop_ms": cfg.hop_ms,
            "min_midi": cfg.min_midi,
            "max_midi": cfg.max_midi,
            "https": cfg.https,
            "total_inferences": n,
            "avg_infer_ms": avg_ms,
            "last_infer_ms": round(app.state.last_infer_ms, 2),
            "lan_ips": get_lan_ipv4_addresses(),
            "loaded_plugins": list(app.state.hooks.plugin_names),
        }

    @app.post("/analyze/chunk")
    async def analyze_chunk(
        request: Request,
        file: Optional[UploadFile] = File(default=None),
        format: str = Query(default="int16"),
        sr: int = Query(default=SAMPLE_RATE, ge=8000, le=192000),
        note_threshold: Optional[float] = Query(default=None, ge=0.05, le=0.95),
        tail_ms: Optional[float] = Query(default=None, ge=40.0, le=2000.0),
        edge_skip_ms: Optional[float] = Query(default=None, ge=0.0, le=200.0),
        prefer_flats: Optional[bool] = Query(default=None),
        min_midi: Optional[int] = Query(default=None, ge=21, le=108),
        max_midi: Optional[int] = Query(default=None, ge=21, le=108),
    ) -> JSONResponse:
        if file is not None:
            raw = await file.read()
            audio, _ = await asyncio.to_thread(decode_audio_file, raw, SAMPLE_RATE)
        else:
            raw = await request.body()
            if not raw:
                return JSONResponse(status_code=400, content={"detail": "Empty audio body"})
            try:
                pcm = decode_pcm_bytes(raw, fmt=format)
            except ValueError as exc:
                return JSONResponse(status_code=400, content={"detail": str(exc)})
            audio = await asyncio.to_thread(resample_if_needed, pcm, sr, SAMPLE_RATE)

        if audio.size == 0:
            return JSONResponse(status_code=400, content={"detail": "Audio contains 0 samples"})

        rms_db = compute_rms_db(audio)
        dec: ChordDecoder = app.state.decoder
        if rms_db < cfg.silence_rms_db:
            empty = dec._empty_decoding()
            return JSONResponse(
                content={
                    **empty.to_dict(),
                    "infer_ms": 0.0,
                    "rms_db": round(rms_db, 2),
                }
            )

        eng: PianoModelEngine = app.state.engine
        infer_audio = normalize_for_piano_model(audio)
        async with app.state.gpu_lock:
            res = await asyncio.to_thread(eng.infer_window, infer_audio, False)
        _record_infer(res.infer_ms)

        decoded = dec.decode(
            res,
            tail_ms=tail_ms,
            edge_skip_ms=edge_skip_ms,
            note_threshold=note_threshold,
            prefer_flats=prefer_flats,
            min_midi=min_midi,
            max_midi=max_midi,
        )
        return JSONResponse(
            content={
                **decoded.to_dict(),
                "infer_ms": round(res.infer_ms, 2),
                "rms_db": round(rms_db, 2),
            }
        )

    @app.post("/analyze/file")
    async def analyze_file(
        file: UploadFile = File(...),
        window_s: float = Query(default=1.5, ge=0.5, le=10.0),
        hop_ms: int = Query(default=500, ge=50, le=5000),
        note_threshold: Optional[float] = Query(default=None, ge=0.05, le=0.95),
        prefer_flats: Optional[bool] = Query(default=None),
        min_midi: Optional[int] = Query(default=None, ge=21, le=108),
        max_midi: Optional[int] = Query(default=None, ge=21, le=108),
    ) -> JSONResponse:
        raw = await file.read()
        if not raw:
            return JSONResponse(status_code=400, content={"detail": "Empty audio file"})

        audio, _ = await asyncio.to_thread(decode_audio_file, raw, SAMPLE_RATE)
        if audio.size == 0:
            return JSONResponse(status_code=400, content={"detail": "Audio contains 0 samples"})

        duration_s = round(audio.size / SAMPLE_RATE, 3)
        win_samples = int(round(window_s * SAMPLE_RATE))
        hop_samples = max(1, int(round(hop_ms * SAMPLE_RATE / 1000.0)))

        eng: PianoModelEngine = app.state.engine
        dec: ChordDecoder = app.state.decoder

        # Build rolling window slices
        slices: list[tuple[float, float, np.ndarray]] = []
        if audio.size <= win_samples:
            slices.append((0.0, duration_s, audio))
        else:
            pos = win_samples
            prev_t = 0.0
            while pos <= audio.size:
                end_s = round(pos / SAMPLE_RATE, 3)
                slices.append((round(prev_t, 3), end_s, audio[pos - win_samples : pos]))
                prev_t = end_s
                pos += hop_samples
            if prev_t < duration_s - 0.05:
                slices.append((round(prev_t, 3), duration_s, audio[-win_samples:]))

        frames: list[dict[str, Any]] = []
        total_infer_ms = 0.0
        for start_s, end_s, chunk in slices:
            rms_db = compute_rms_db(chunk[-int(min(chunk.size, 0.35 * SAMPLE_RATE)) :])
            if rms_db < cfg.silence_rms_db:
                frames.append(
                    {
                        "start_s": start_s,
                        "end_s": end_s,
                        "chord": "N",
                        "confidence": 0.0,
                        "active_midis": [],
                        "infer_ms": 0.0,
                    }
                )
                continue

            async with app.state.gpu_lock:
                res = await asyncio.to_thread(eng.infer_window, chunk, False)
            _record_infer(res.infer_ms)
            total_infer_ms += res.infer_ms

            decoded = dec.decode(
                res,
                tail_ms=min(300.0, hop_ms * 0.8) if hop_ms >= 200 else None,
                edge_skip_ms=cfg.edge_skip_ms,
                note_threshold=note_threshold,
                prefer_flats=prefer_flats,
                min_midi=min_midi,
                max_midi=max_midi,
            )
            frames.append(
                {
                    "start_s": start_s,
                    "end_s": end_s,
                    "chord": decoded.chord,
                    "confidence": decoded.confidence,
                    "active_midis": decoded.active_midis,
                    "infer_ms": round(res.infer_ms, 2),
                }
            )

        segments = _merge_segments(frames)
        return JSONResponse(
            content={
                "duration_s": duration_s,
                "window_s": window_s,
                "hop_ms": hop_ms,
                "total_infer_ms": round(total_infer_ms, 2),
                "segments": segments,
                "frames": frames,
            }
        )

    @app.post("/hooks/{event_name}")
    async def dispatch_hook_event(
        event_name: str,
        request: Request,
        file: Optional[UploadFile] = File(default=None),
        format: str = Query(default="int16"),
        sr: int = Query(default=SAMPLE_RATE, ge=8000, le=192000),
    ) -> JSONResponse:
        handlers = app.state.hooks.event_handlers.get(event_name, [])
        metadata: dict[str, Any] = {
            k: v
            for k, v in request.query_params.items()
            if k not in ("format", "sr", "token")
        }
        raw_header = request.headers.get("X-Hook-Metadata")
        if raw_header:
            try:
                parsed_header = json.loads(raw_header)
                if isinstance(parsed_header, dict):
                    metadata.update(parsed_header)
            except json.JSONDecodeError:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid X-Hook-Metadata JSON"},
                )

        audio = np.zeros(0, dtype=np.float32)
        if file is not None:
            raw = await file.read()
            if raw:
                audio, _ = await asyncio.to_thread(decode_audio_file, raw, SAMPLE_RATE)
        else:
            raw = await request.body()
            if raw:
                content_type = request.headers.get("content-type", "").lower()
                if "application/json" in content_type:
                    try:
                        parsed_body = json.loads(raw.decode("utf-8"))
                        if isinstance(parsed_body, dict):
                            metadata.update(parsed_body)
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        return JSONResponse(
                            status_code=400,
                            content={"detail": "Invalid JSON body"},
                        )
                else:
                    try:
                        pcm = decode_pcm_bytes(raw, fmt=format)
                    except ValueError as exc:
                        return JSONResponse(status_code=400, content={"detail": str(exc)})
                    audio = await asyncio.to_thread(resample_if_needed, pcm, sr, SAMPLE_RATE)

        if not handlers:
            return JSONResponse(
                content={"event": event_name, "handled_by": 0, "results": []}
            )

        results: list[Any] = []
        for handler in handlers:
            if inspect.iscoroutinefunction(handler):
                res = await handler(metadata, audio)
            else:
                res = await asyncio.to_thread(handler, metadata, audio)
            if inspect.isawaitable(res):
                res = await res
            results.append(res)

        return JSONResponse(
            content={
                "event": event_name,
                "handled_by": len(handlers),
                "results": results,
            }
        )

    @app.websocket("/ws/stream")
    async def ws_stream(
        websocket: WebSocket,
        sr: int = Query(default=SAMPLE_RATE, ge=8000, le=192000),
        format: str = Query(default="int16"),
        window_s: float = Query(default=cfg.window_seconds, ge=0.5, le=5.0),
        hop_ms: int = Query(default=cfg.hop_ms, ge=50, le=2000),
        smooth: bool = Query(default=True),
        note_threshold: float = Query(default=cfg.note_threshold, ge=0.05, le=0.95),
        tail_ms: float = Query(default=cfg.tail_ms, ge=40.0, le=2000.0),
        edge_skip_ms: float = Query(default=cfg.edge_skip_ms, ge=0.0, le=200.0),
        prefer_flats: Optional[bool] = Query(default=None),
        min_midi: int = Query(default=cfg.min_midi, ge=21, le=108),
        max_midi: int = Query(default=cfg.max_midi, ge=21, le=108),
    ) -> None:
        await websocket.accept()

        state_params: dict[str, Any] = {
            "sr": sr,
            "format": format,
            "hop_samples": max(1, int(round(hop_ms * SAMPLE_RATE / 1000.0))),
            "smooth": smooth,
            "note_threshold": note_threshold,
            "tail_ms": tail_ms,
            "edge_skip_ms": edge_skip_ms,
            "prefer_flats": prefer_flats,
            "min_midi": min_midi,
            "max_midi": max_midi,
        }

        buf = RollingAudioBuffer(int(round(window_s * SAMPLE_RATE)))
        min_samples = int(round(0.5 * SAMPLE_RATE))
        silence_tail_samples = int(round(0.3 * SAMPLE_RATE))
        smoother = ChordStreamSmoother(confirm_frames=2, silence_frames=2, high_confidence_threshold=0.85)
        dec: ChordDecoder = app.state.decoder
        eng: PianoModelEngine = app.state.engine

        infer_task: Optional[asyncio.Task[None]] = None
        hook_tasks: set[asyncio.Task[None]] = set()
        send_lock = asyncio.Lock()
        stream_gen = 0

        async def _safe_send(payload: dict[str, Any]) -> None:
            async with send_lock:
                try:
                    await websocket.send_json(payload)
                except Exception:
                    pass

        async def _run_ws_hooks(
            handlers: list[Any],
            cmd: dict[str, Any],
            audio_snapshot: np.ndarray,
        ) -> None:
            for handler in handlers:
                try:
                    if inspect.iscoroutinefunction(handler):
                        res = await handler(cmd, audio_snapshot, _safe_send)
                    else:
                        res = await asyncio.to_thread(handler, cmd, audio_snapshot, _safe_send)
                    if inspect.isawaitable(res):
                        await res
                except Exception:
                    pass

        async def _run_and_send(window: np.ndarray, buffered_s: float, gen: int) -> None:
            tail_audio = window[-min(window.size, silence_tail_samples) :]
            rms_db = compute_rms_db(tail_audio)

            if rms_db < cfg.silence_rms_db:
                if gen != stream_gen:
                    return
                raw_chord = "N"
                smoothed = smoother.update("N", 0.0) if state_params["smooth"] else "N"
                empty = dec._empty_decoding()
                payload = {
                    "type": "chord",
                    **empty.to_dict(),
                    "chord": smoothed,
                    "raw_chord": raw_chord,
                    "infer_ms": 0.0,
                    "buffered_s": buffered_s,
                    "rms_db": round(rms_db, 2),
                }
                await _safe_send(payload)
                return

            infer_window = normalize_for_piano_model(window)
            async with app.state.gpu_lock:
                res = await asyncio.to_thread(eng.infer_window, infer_window, False)
            _record_infer(res.infer_ms)
            if gen != stream_gen:
                return

            decoded = dec.decode(
                res,
                tail_ms=state_params["tail_ms"],
                edge_skip_ms=state_params["edge_skip_ms"],
                note_threshold=state_params["note_threshold"],
                prefer_flats=state_params["prefer_flats"],
                min_midi=state_params["min_midi"],
                max_midi=state_params["max_midi"],
            )
            raw_chord = decoded.chord
            smoothed = (
                smoother.update(raw_chord, decoded.confidence)
                if state_params["smooth"]
                else raw_chord
            )
            payload = {
                "type": "chord",
                **decoded.to_dict(),
                "chord": smoothed,
                "raw_chord": raw_chord,
                "infer_ms": round(res.infer_ms, 2),
                "buffered_s": buffered_s,
                "rms_db": round(rms_db, 2),
            }
            await _safe_send(payload)

        try:
            while True:
                msg = await websocket.receive()
                if msg["type"] == "websocket.disconnect":
                    break

                if msg.get("text") is not None:
                    try:
                        cmd = json.loads(msg["text"])
                    except json.JSONDecodeError:
                        await _safe_send({"type": "error", "detail": "Invalid JSON message"})
                        continue
                    ctype = cmd.get("type")
                    if ctype == "ping":
                        await _safe_send({"type": "pong"})
                    elif ctype == "reset":
                        stream_gen += 1
                        buf.reset()
                        smoother.reset()
                        await _safe_send({"type": "reset_ack"})
                    elif ctype == "config":
                        if "smooth" in cmd:
                            state_params["smooth"] = bool(cmd["smooth"])
                        if "note_threshold" in cmd:
                            state_params["note_threshold"] = float(cmd["note_threshold"])
                        if "tail_ms" in cmd:
                            state_params["tail_ms"] = float(cmd["tail_ms"])
                        if "edge_skip_ms" in cmd:
                            state_params["edge_skip_ms"] = float(cmd["edge_skip_ms"])
                        if "prefer_flats" in cmd:
                            state_params["prefer_flats"] = cmd["prefer_flats"]
                        if "min_midi" in cmd and cmd["min_midi"] is not None:
                            state_params["min_midi"] = max(21, min(108, int(cmd["min_midi"])))
                        if "max_midi" in cmd and cmd["max_midi"] is not None:
                            state_params["max_midi"] = max(21, min(108, int(cmd["max_midi"])))
                        if "hop_ms" in cmd:
                            state_params["hop_samples"] = max(
                                1, int(round(int(cmd["hop_ms"]) * SAMPLE_RATE / 1000.0))
                            )
                        await _safe_send({"type": "config_ack", "config": state_params})
                    elif ctype:
                        ws_handlers = app.state.hooks.ws_handlers.get(str(ctype), [])
                        if ws_handlers:
                            snapshot = buf.get_window()
                            task = asyncio.create_task(_run_ws_hooks(ws_handlers, cmd, snapshot))
                            hook_tasks.add(task)
                            task.add_done_callback(hook_tasks.discard)
                    continue

                raw_bytes = msg.get("bytes")
                if not raw_bytes:
                    continue

                try:
                    pcm = decode_pcm_bytes(raw_bytes, fmt=state_params["format"])
                except ValueError as exc:
                    await _safe_send({"type": "error", "detail": str(exc)})
                    continue

                if state_params["sr"] != SAMPLE_RATE:
                    pcm = resample_if_needed(pcm, state_params["sr"], SAMPLE_RATE)

                buf.append(pcm)

                # Latest-wins backpressure: launch only when hop threshold met & no inference in flight
                if (
                    buf.buffered_samples >= min_samples
                    and buf.new_samples_since_infer >= state_params["hop_samples"]
                    and (infer_task is None or infer_task.done())
                ):
                    window = buf.get_window()
                    buffered_s = round(buf.buffered_samples / SAMPLE_RATE, 3)
                    buf.mark_inferred()
                    infer_task = asyncio.create_task(_run_and_send(window, buffered_s, stream_gen))
        except WebSocketDisconnect:
            pass
        finally:
            if infer_task is not None and not infer_task.done():
                try:
                    await asyncio.wait_for(infer_task, timeout=2.0)
                except Exception:
                    infer_task.cancel()
            if hook_tasks:
                for task in list(hook_tasks):
                    if not task.done():
                        try:
                            await asyncio.wait_for(task, timeout=1.0)
                        except Exception:
                            task.cancel()

    return app
