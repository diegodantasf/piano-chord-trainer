"""CLI entry point for the local-network GPU Piano Chord Recognition Server."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import uvicorn

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from server.app import create_app  # noqa: E402
from server.config import ServerConfig  # noqa: E402
from server.tls import ensure_self_signed_cert, get_lan_ipv4_addresses  # noqa: E402


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    defaults = ServerConfig()
    parser = argparse.ArgumentParser(description="LAN-only GPU Piano Chord Recognition Server")
    parser.add_argument("--host", default=defaults.host, help="Bind address (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=defaults.port, help="TCP port (default: 8765)")
    parser.add_argument("--http", action="store_true", help="Serve plain HTTP/WS instead of HTTPS/WSS")
    parser.add_argument(
        "--include-pedal",
        action="store_true",
        default=defaults.include_pedal,
        help="Also run sustain-pedal CRNN (~188ms vs ~115ms Note-only)",
    )
    parser.add_argument("--window-s", type=float, default=defaults.window_seconds, help="Rolling window seconds (default: 1.5)")
    parser.add_argument("--hop-ms", type=int, default=defaults.hop_ms, help="Stream hop interval in ms (default: 150)")
    parser.add_argument("--token", default=defaults.api_token, help="Optional API token (or set CHORD_SERVER_TOKEN)")
    parser.add_argument("--regen-cert", action="store_true", help="Force regeneration of self-signed TLS cert")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    use_https = not args.http

    config = ServerConfig(
        host=args.host,
        port=args.port,
        https=use_https,
        include_pedal=args.include_pedal,
        window_seconds=args.window_s,
        hop_ms=args.hop_ms,
        api_token=args.token or None,
    )

    ssl_certfile: str | None = None
    ssl_keyfile: str | None = None
    lan_ips = get_lan_ipv4_addresses()

    if use_https:
        cert_path, key_path, lan_ips = ensure_self_signed_cert(
            config.certs_dir, regen=args.regen_cert
        )
        ssl_certfile = str(cert_path)
        ssl_keyfile = str(key_path)

    http_scheme = "https" if use_https else "http"
    ws_scheme = "wss" if use_https else "ws"
    mode_label = "Note+Pedal (CRNN)" if config.include_pedal else "Note-only (CRNN)"

    print("=== Piano Chord GPU Server (LAN Only) ===", flush=True)
    print(f"Model mode : {mode_label} | window={config.window_seconds}s | hop={config.hop_ms}ms", flush=True)
    print(f"Local UI   : {http_scheme}://127.0.0.1:{config.port}/", flush=True)
    for ip in lan_ips:
        print(f"LAN UI     : {http_scheme}://{ip}:{config.port}/", flush=True)
        print(f"LAN WS     : {ws_scheme}://{ip}:{config.port}/ws/stream", flush=True)
    if config.api_token:
        print("Auth       : Token required (?token=... or Authorization: Bearer ...)", flush=True)
    if use_https:
        print(f"TLS Cert   : {ssl_certfile}", flush=True)

    app = create_app(config)
    uvicorn.run(
        app,
        host=config.host,
        port=config.port,
        ssl_certfile=ssl_certfile,
        ssl_keyfile=ssl_keyfile,
        log_level="info",
    )


if __name__ == "__main__":
    main()
