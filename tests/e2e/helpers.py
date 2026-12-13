"""Shared helpers, portable paths, and subpath HTTP server for Piano Chord Trainer E2E tests."""

import atexit
import functools
import http.server
import posixpath
import socketserver
import threading
import time
import unittest
import urllib.parse
from http import HTTPStatus
from pathlib import Path

from playwright.sync_api import sync_playwright

E2E_DIR = Path(__file__).resolve().parent
APP_DIR = Path(__file__).resolve().parents[2]
FIXTURES_DIR = E2E_DIR / "fixtures"
SCREENSHOTS_DIR = E2E_DIR / "screenshots"
SUBPATH_PREFIX = "/piano-chord-trainer"

ANDROID_CHROME_UA = (
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36"
)

_SERVER_LOCK = threading.Lock()
_SERVER_STATE = None


class SubpathHandler(http.server.SimpleHTTPRequestHandler):
    """Serve APP_DIR strictly under /piano-chord-trainer/, returning 404 outside it."""

    mount_prefix = SUBPATH_PREFIX

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
        ".js": "application/javascript",
        ".css": "text/css",
    }

    def __init__(self, *args, directory=None, **kwargs):
        super().__init__(*args, directory=str(directory or APP_DIR), **kwargs)

    def log_message(self, format, *args):
        pass

    def _is_within_mount(self, raw_path: str) -> bool:
        req_path = urllib.parse.urlsplit(raw_path).path
        unquoted = urllib.parse.unquote(req_path)
        norm = posixpath.normpath(unquoted)
        return norm == self.mount_prefix or norm.startswith(self.mount_prefix + "/")

    def send_head(self):
        if not self._is_within_mount(self.path):
            self.send_error(HTTPStatus.NOT_FOUND, f"Not found outside {self.mount_prefix}/")
            return None
        return super().send_head()

    def translate_path(self, path: str) -> str:
        req_path = urllib.parse.urlsplit(path).path
        if req_path == self.mount_prefix:
            sub_path = "/"
        elif req_path.startswith(self.mount_prefix + "/"):
            sub_path = "/" + req_path[len(self.mount_prefix) + 1 :]
        else:
            return str(Path(self.directory) / "__outside_mount_404__")

        resolved = super().translate_path(sub_path)
        root = Path(self.directory).resolve()
        try:
            if not Path(resolved).resolve().is_relative_to(root):
                return str(root / "__outside_mount_404__")
        except OSError:
            return str(root / "__outside_mount_404__")
        return resolved


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _shutdown_subpath_server():
    global _SERVER_STATE
    with _SERVER_LOCK:
        if _SERVER_STATE is None:
            return
        server, _origin, _base_url = _SERVER_STATE
        _SERVER_STATE = None
    try:
        server.shutdown()
        server.server_close()
    except Exception:
        pass


def get_subpath_server() -> tuple[str, str]:
    """Return shared (origin, base_url) serving APP_DIR at /piano-chord-trainer/."""
    global _SERVER_STATE
    with _SERVER_LOCK:
        if _SERVER_STATE is None:
            handler = functools.partial(SubpathHandler, directory=str(APP_DIR))
            server = ThreadedHTTPServer(("127.0.0.1", 0), handler)
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            origin = f"http://127.0.0.1:{port}"
            base_url = f"{origin}{SUBPATH_PREFIX}/"
            _SERVER_STATE = (server, origin, base_url)
            atexit.register(_shutdown_subpath_server)
        _, origin, base_url = _SERVER_STATE
        return origin, base_url


def launch_fake_mic_browser(playwright, wav_path: Path):
    """Launch headless Chromium with fake microphone feeding the specified WAV fixture."""
    wav = Path(wav_path)
    assert wav.exists(), f"Missing fixture: {wav}"
    return playwright.chromium.launch(
        headless=True,
        args=[
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={wav}",
            "--autoplay-policy=no-user-gesture-required",
        ],
    )


def mobile_context(browser, viewport=None, permissions=None, color_scheme="dark"):
    vp = viewport or {"width": 390, "height": 844}
    kwargs = {
        "viewport": vp,
        "user_agent": ANDROID_CHROME_UA,
        "is_mobile": True,
        "has_touch": True,
        "device_scale_factor": 3,
        "color_scheme": color_scheme,
    }
    if permissions is not None:
        kwargs["permissions"] = permissions
    return browser.new_context(**kwargs)


def attach_strict_monitors(page, allowed_origin: str) -> dict:
    """Abort any external requests and collect console errors, page errors, and >=400 HTTP responses."""
    external_urls = []
    failed_responses = []
    console_errors = []
    page_errors = []

    def handle_route(route):
        url = route.request.url
        if url.startswith(allowed_origin) or url.startswith("data:") or url.startswith("blob:"):
            route.continue_()
        else:
            external_urls.append(url)
            route.abort("blockedbyclient")

    page.route("**/*", handle_route)
    page.on("response", lambda res: failed_responses.append((res.status, res.url)) if res.status >= 400 else None)
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda err: page_errors.append(str(err)))

    return {
        "external_urls": external_urls,
        "failed_responses": failed_responses,
        "console_errors": console_errors,
        "page_errors": page_errors,
    }


def assert_clean_monitors(mon: dict, label: str = ""):
    prefix = f"[{label}] " if label else ""
    assert not mon["external_urls"], f"{prefix}Blocked external requests detected: {mon['external_urls']}"
    assert not mon["failed_responses"], f"{prefix}HTTP >=400 responses: {mon['failed_responses']}"
    assert not mon["console_errors"], f"{prefix}Console errors: {mon['console_errors']}"
    assert not mon["page_errors"], f"{prefix}Uncaught pageerrors: {mon['page_errors']}"


def set_range_value(page, selector: str, value):
    page.locator(selector).evaluate(
        """(el, val) => {
            el.value = String(val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }""",
        value,
    )


def ensure_drawer(page, open_state: bool, via_quick_pill: bool = False, via_escape: bool = False):
    is_hidden = page.locator("#settingsPanel").evaluate("e => e.classList.contains('hidden')")
    is_open = not is_hidden
    if is_open != open_state:
        if open_state:
            btn = "#quickSetupBtn" if via_quick_pill else "#settingsToggleBtn"
            page.locator(btn).tap()
        elif via_escape:
            page.keyboard.press("Escape")
        else:
            page.locator("#closeSettingsBtn").tap()
        page.wait_for_timeout(120)
    now_hidden = page.locator("#settingsPanel").evaluate("e => e.classList.contains('hidden')")
    assert (not now_hidden) == open_state, f"Preferences modal failed to reach open={open_state}"


def open_preferences(page, via_quick_pill: bool = False):
    ensure_drawer(page, True, via_quick_pill=via_quick_pill)


def close_preferences(page, via_escape: bool = False):
    ensure_drawer(page, False, via_escape=via_escape)


def get_target_piano_midis(page) -> list[int]:
    return page.evaluate("""() =>
        [...document.querySelectorAll('#pianoSvg .piano-key[data-key-state="target"]')]
            .map(g => Number(g.dataset.midi))
            .sort((a, b) => a - b)
    """)


def wait_for_condition(fn, timeout_sec: float, interval_sec: float = 0.05):
    deadline = time.monotonic() + timeout_sec
    last_val = None
    while time.monotonic() < deadline:
        last_val = fn()
        if last_val:
            return True, last_val
        time.sleep(interval_sec)
    return False, last_val


def start_live_frame_monitor(page):
    """Attach a read-only 60fps requestAnimationFrame DOM observer to catch even single-frame flickers."""
    page.evaluate("""() => {
        const frames = [];
        const t0 = performance.now();
        let active = true;
        function sample() {
            const keys = [...document.querySelectorAll('#pianoSvg .piano-key')];
            let matchedKeys = 0;
            let extraKeys = 0;
            let targetKeys = 0;
            for (const g of keys) {
                const rect = g.querySelector('rect');
                const fill = rect ? (rect.getAttribute('fill') || '') : '';
                if (fill.includes('--success') || g.classList.contains('is-matched') || g.dataset.keyState === 'matched') {
                    matchedKeys++;
                } else if (fill.includes('--warning') || g.classList.contains('is-extra') || g.dataset.keyState === 'extra') {
                    extraKeys++;
                } else if (fill.includes('--primary') || g.classList.contains('is-target') || g.dataset.keyState === 'target') {
                    targetKeys++;
                }
            }
            const rmsText = (document.getElementById('rmsReadout')?.textContent || '0').trim();
            const rms = parseFloat(rmsText.replace('%', '')) || 0;
            const holdRaw = document.getElementById('holdProgressBar')?.style.width || '0%';
            const holdPct = parseFloat(holdRaw.replace('%', '')) || 0;
            frames.push({
                t: Math.round((performance.now() - t0) * 10) / 10,
                progress: (document.getElementById('progressSummary')?.textContent || '').trim(),
                target: (document.getElementById('targetChordName')?.textContent || '').trim(),
                detected: (document.getElementById('detectedChordName')?.textContent || '').trim(),
                pill: (document.getElementById('matchStatusPill')?.textContent || '').trim(),
                state: document.getElementById('detectorPanel')?.getAttribute('data-detect-state') || '',
                rms,
                holdPct,
                heardPills: document.querySelectorAll('#targetNotesRow .target-note-pill.is-heard').length,
                matchedKeys,
                extraKeys,
                targetKeys,
            });
            if (active) requestAnimationFrame(sample);
        }
        window.__e2eFrameMonitor = {
            stop() { active = false; return frames; },
            peek() { return frames.length ? frames[frames.length - 1] : null; },
        };
        requestAnimationFrame(sample);
    }""")


install_frame_monitor = start_live_frame_monitor


def collect_frame_monitor(page) -> list[dict]:
    return page.evaluate("() => window.__e2eFrameMonitor ? window.__e2eFrameMonitor.stop() : []")


class E2ETestCase(unittest.TestCase):
    """Base unittest.TestCase providing the shared subpath server and Playwright lifecycle."""

    @classmethod
    def setUpClass(cls):
        cls.origin, cls.base_url = get_subpath_server()
        cls.playwright = sync_playwright().start()

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "playwright", None) is not None:
            cls.playwright.stop()
            cls.playwright = None
