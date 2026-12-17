"""LAN-only IP filtering, optional token authentication, and Private Network Access CORS."""

from __future__ import annotations

import ipaddress
import json
from typing import Optional
from urllib.parse import parse_qs

from starlette.types import ASGIApp, Message, Receive, Scope, Send


_PRIVATE_V4_NETS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("127.0.0.0/8"),
)
_LINK_LOCAL_V6 = ipaddress.ip_network("fe80::/10")

CORS_ALLOW_ORIGIN_REGEX = (
    r"^https?://("
    r"localhost|127\.0\.0\.1|"
    r"192\.168\.\d+\.\d+|"
    r"10\.\d+\.\d+\.\d+|"
    r"172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+"
    r")(:\d+)?$"
    r"|^https://diegodantasf\.github\.io$"
)


def is_private_lan_ip(ip_str: str, allow_testclient: bool = False) -> bool:
    """Return True strictly for loopback, RFC 1918 private LAN, and link-local addresses."""
    if not ip_str:
        return False
    if allow_testclient and ip_str == "testclient":
        return True

    raw = ip_str.split("%", 1)[0].strip()
    try:
        addr = ipaddress.ip_address(raw)
    except ValueError:
        return False

    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped is not None:
            addr = addr.ipv4_mapped
        else:
            return addr.is_loopback or (addr in _LINK_LOCAL_V6)

    return any(addr in net for net in _PRIVATE_V4_NETS)


def _extract_token(scope: Scope) -> Optional[str]:
    headers = {k.lower(): v for k, v in scope.get("headers", [])}
    auth = headers.get(b"authorization", b"").decode("latin-1").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()

    qs = scope.get("query_string", b"").decode("latin-1")
    if qs:
        params = parse_qs(qs, keep_blank_values=False)
        tok = params.get("token")
        if tok:
            return tok[0]
    return None


class LANOnlyMiddleware:
    """Enforces LAN-only source IPs, optional bearer/query token, and Chrome PNA headers."""

    def __init__(
        self,
        app: ASGIApp,
        api_token: Optional[str] = None,
        allow_testclient: bool = False,
    ) -> None:
        self.app = app
        self.api_token = api_token
        self.allow_testclient = allow_testclient

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope.get("type")
        if scope_type not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        client = scope.get("client")
        client_ip = client[0] if client else ""
        if not is_private_lan_ip(client_ip, allow_testclient=self.allow_testclient):
            if scope_type == "http":
                await self._send_json_error(
                    send, status=403, detail="Forbidden: local network access only"
                )
            else:
                await send({"type": "websocket.close", "code": 1008, "reason": "LAN only"})
            return

        method = scope.get("method", "GET").upper()
        path = scope.get("path", "/")
        headers_dict = {k.lower(): v for k, v in scope.get("headers", [])}

        # Optional API token check (skip CORS preflight OPTIONS and root HTML page)
        if self.api_token and not (scope_type == "http" and (method == "OPTIONS" or path == "/")):
            token = _extract_token(scope)
            if token != self.api_token:
                if scope_type == "http":
                    await self._send_json_error(send, status=401, detail="Unauthorized: invalid token")
                else:
                    await send({"type": "websocket.close", "code": 1008, "reason": "Unauthorized"})
                return

        if scope_type == "http" and b"access-control-request-private-network" in headers_dict:
            pna_requested = (
                headers_dict[b"access-control-request-private-network"].decode("latin-1").strip().lower()
                == "true"
            )
            if pna_requested:
                async def send_with_pna(message: Message) -> None:
                    if message["type"] == "http.response.start":
                        headers = list(message.get("headers", []))
                        if not any(k.lower() == b"access-control-allow-private-network" for k, _ in headers):
                            headers.append((b"access-control-allow-private-network", b"true"))
                        message = {**message, "headers": headers}
                    await send(message)

                await self.app(scope, receive, send_with_pna)
                return

        await self.app(scope, receive, send)

    @staticmethod
    async def _send_json_error(send: Send, status: int, detail: str) -> None:
        body = json.dumps({"detail": detail}).encode("utf-8")
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode("ascii")),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
