"""Test 1: Static GitHub Pages subpath, reorganized modular CSS/JS/assets, sw.js v6, zero external net."""

import json
import re
import sys
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    APP_DIR,
    E2ETestCase,
    assert_clean_monitors,
    attach_strict_monitors,
    mobile_context,
    wait_for_condition,
)


class TestSubpathPwa(E2ETestCase):
    def test_subpath_and_offline_integrity(self):
        root_files = [
            "index.html",
            "manifest.webmanifest",
            "sw.js",
            ".nojekyll",
        ]
        asset_files = [
            "assets/icon.svg",
        ]
        css_files = [
            "styles/tokens.css",
            "styles/primitives.css",
            "styles/app.css",
        ]
        js_modules = [
            "src/theory.js",
            "src/dsp-frontend.js",
            "src/dsp.js",
            "src/gpu-client.js",
            "src/audio-engine.js",
            "src/session.js",
            "src/views.js",
            "src/stage-view.js",
            "src/app.js",
        ]
        required_files = [
            *root_files,
            *asset_files,
            *css_files,
            *js_modules,
        ]
        for fname in required_files:
            assert (APP_DIR / fname).exists(), f"Missing required GitHub Pages file: {fname}"

        legacy_flat_files = [
            "styles.css",
            "tokens.css",
            "primitives.css",
            "app.css",
            "theory.js",
            "dsp-frontend.js",
            "dsp.js",
            "audio-engine.js",
            "session.js",
            "views.js",
            "stage-view.js",
            "app.js",
            "icon.svg",
        ]
        for legacy in legacy_flat_files:
            assert not (APP_DIR / legacy).exists(), (
                f"Legacy flat root file should be removed after reorganization: {legacy}"
            )

        index_html = (APP_DIR / "index.html").read_text(encoding="utf-8")
        css_contents = {fname: (APP_DIR / fname).read_text(encoding="utf-8") for fname in css_files}
        sw_js = (APP_DIR / "sw.js").read_text(encoding="utf-8")
        manifest_raw = (APP_DIR / "manifest.webmanifest").read_text(encoding="utf-8")

        # Verify modular stylesheets are linked in exact cascade order via relative ./styles/ paths
        stylesheet_links = []
        for tag in re.findall(r"<link\b[^>]*>", index_html, re.I):
            if re.search(r'\brel\s*=\s*["\']stylesheet["\']', tag, re.I):
                href_match = re.search(r'\bhref\s*=\s*["\']([^"\']+)["\']', tag, re.I)
                if href_match:
                    stylesheet_links.append(href_match.group(1))
        assert stylesheet_links == [f"./{c}" for c in css_files], (
            f"index.html must link modular CSS in exact order {[f'./{c}' for c in css_files]}, got {stylesheet_links}"
        )

        # Verify classic <script defer> order for ./src/*.js (no type="module" that breaks file:// CORS)
        script_srcs = re.findall(r'<script\b[^>]*\bsrc\s*=\s*["\']([^"\']+)["\'][^>]*>', index_html, re.I)
        assert script_srcs == [f"./{m}" for m in js_modules], (
            f"index.html must load modular JS in exact order {[f'./{m}' for m in js_modules]}, got {script_srcs}"
        )
        assert not re.search(r'<script[^>]+type\s*=\s*["\']module["\']', index_html, re.I), (
            "index.html must use classic <script defer> instead of type='module' so file:// works without CORS errors"
        )

        # Verify sw.js cache version is piano-chord-trainer-v10
        cache_match = re.search(r"CACHE_NAME\s*=\s*['\"]([^'\"]+)['\"]", sw_js)
        assert cache_match, "sw.js missing CACHE_NAME constant"
        cache_name = cache_match.group(1)
        assert cache_name == "piano-chord-trainer-v10", (
            f"sw.js CACHE_NAME must be 'piano-chord-trainer-v10', got '{cache_name}'"
        )

        # Verify sw.js CORE_ASSETS precaches ALL 15 reorganized relative paths (including ./src/dsp-frontend.js)
        core_assets_match = re.search(r"CORE_ASSETS\s*=\s*\[([^\]]*)\]", sw_js, re.S)
        assert core_assets_match, "sw.js missing CORE_ASSETS array"
        core_assets = re.findall(r"['\"]([^'\"]+)['\"]", core_assets_match.group(1))

        html_assets = re.findall(r'(?:src|href)\s*=\s*["\'](\./[^"\']+\.(?:js|css|svg|webmanifest))["\']', index_html)
        expected_precache = sorted(
            set(
                ["./", "./index.html", "./manifest.webmanifest", "./assets/icon.svg"]
                + [f"./{c}" for c in css_files]
                + [f"./{m}" for m in js_modules]
                + html_assets
            )
        )
        assert len(expected_precache) == 16, f"Expected 16 precached relative assets, got {len(expected_precache)}: {expected_precache}"
        assert "./src/dsp-frontend.js" in core_assets, f"sw.js CORE_ASSETS missing './src/dsp-frontend.js': {core_assets}"
        missing_precache = [asset for asset in expected_precache if asset not in core_assets]
        assert not missing_precache, f"sw.js CORE_ASSETS missing required precache assets: {missing_precache}"
        for stale in ("./styles.css", "./tokens.css", "./app.js", "./icon.svg"):
            assert stale not in sw_js, f"sw.js must not reference removed legacy flat path {stale}"

        # Zero external CDN/font links in HTML or modular CSS files
        ext_in_html = re.findall(r'(?:src|href)\s*=\s*["\'](https?:)?//[^"\']+["\']', index_html, re.I)
        assert not ext_in_html, f"External asset URLs found in index.html: {ext_in_html}"
        for fname, css_text in css_contents.items():
            ext_in_css = re.findall(r'(?:url\(\s*["\']?|@import\s+["\'])(?:https?:)?//[^)"\']+', css_text, re.I)
            assert not ext_in_css, f"External URLs found in {fname}: {ext_in_css}"
            root_rel_css = re.findall(r'url\(\s*["\']?(/[^/"\'][^)"\']*)', css_text, re.I)
            assert not root_rel_css, f"Root-relative URLs in {fname} break GitHub Pages subpaths: {root_rel_css}"

        # Zero root-relative asset paths (/foo) in index.html
        root_rel_html = re.findall(r'(?:src|href)\s*=\s*["\'](/[^/"\'][^"\']*)["\']', index_html, re.I)
        assert not root_rel_html, f"Root-relative URLs in index.html break GitHub Pages subpaths: {root_rel_html}"

        # Valid manifest.webmanifest with subpath-safe ./ URLs pointing icon to ./assets/icon.svg
        manifest = json.loads(manifest_raw)
        assert manifest.get("start_url") == "./", f"manifest start_url should be './', got {manifest.get('start_url')}"
        assert manifest.get("scope") == "./", f"manifest scope should be './', got {manifest.get('scope')}"
        assert manifest.get("display") == "standalone", f"manifest display should be 'standalone', got {manifest.get('display')}"
        assert manifest.get("icons"), "manifest icons list is empty"
        assert any(icon.get("src") == "./assets/icon.svg" for icon in manifest["icons"]), (
            f"manifest icons must reference './assets/icon.svg', got {manifest['icons']}"
        )
        for icon in manifest["icons"]:
            assert icon["src"].startswith("./"), f"manifest icon src must be relative './', got {icon['src']}"
            assert (APP_DIR / icon["src"].removeprefix("./")).exists(), f"manifest icon missing: {icon['src']}"

        # Verify SubpathHandler returns 404 outside /piano-chord-trainer/
        for outside_path in ("/", "/index.html", "/styles/tokens.css"):
            with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                urllib.request.urlopen(f"{self.origin}{outside_path}")
            assert ctx_err.exception.code == 404, (
                f"Expected 404 outside mount for {outside_path}, got {ctx_err.exception.code}"
            )

        # Browser subpath load with strict external-request blocking
        browser = self.playwright.chromium.launch(headless=True)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844})
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            loaded_responses = {}
            page.on("response", lambda res: loaded_responses.__setitem__(res.url, res.status))

            resp = page.goto(self.base_url, wait_until="networkidle")
            assert resp and resp.status == 200, f"Subpath index returned {resp.status if resp else None}"

            # Verify ./src/dsp-frontend.js (and all JS modules) actually loaded over HTTP 200 during page boot
            for mod in js_modules:
                expected_url = f"{self.base_url}{mod}"
                assert loaded_responses.get(expected_url) == 200, (
                    f"Expected initial page load HTTP 200 for {expected_url}, got {loaded_responses.get(expected_url)}"
                )

            # Explicitly verify ALL 16 static files (+ .nojekyll) fetch HTTP 200 under /piano-chord-trainer/
            fetch_paths = [
                "./",
                "./index.html",
                "./manifest.webmanifest",
                "./sw.js",
                "./assets/icon.svg",
                *[f"./{c}" for c in css_files],
                *[f"./{m}" for m in js_modules],
                "./.nojekyll",
            ]
            asset_checks = page.evaluate(
                """async (paths) => {
                    const results = {};
                    for (const path of paths) {
                        const r = await fetch(path);
                        results[path] = { status: r.status, length: (await r.text()).length };
                    }
                    return results;
                }""",
                fetch_paths,
            )
            for path, info in asset_checks.items():
                min_len = 0 if path == "./.nojekyll" else 50
                assert info["status"] == 200 and info["length"] >= min_len, f"Asset {path} failed: {info}"

            # Verify modular exports, DSP pipeline stages, Spectrum purge, fullscreen modal & voicing defaults
            ui_check = page.evaluate("""() => {
                const bodyStyle = getComputedStyle(document.body);
                const dsp = window.ChordDSP;
                const frontend = window.ChordDSPFrontend;
                const settingsPanel = document.getElementById('settingsPanel');
                const voicingBtns = [...document.querySelectorAll('#voicingSegmented .voicing-btn')];
                return {
                    hasModules: Boolean(
                        window.ChordTheory &&
                        frontend &&
                        window.AudioEngine &&
                        window.PracticeSession &&
                        window.PianoKeyboardView &&
                        window.StageView
                    ),
                    hasChromagramGlobal: typeof window.ChromagramView !== 'undefined',
                    spectrumDomCount: document.querySelectorAll('#chromaCanvas, #chromaBody, #chromaToggleBtn, .chroma-card').length,
                    legacyVoicingCount: document.querySelectorAll('#cycleInversionBtn, #inversionLabel').length,
                    hasDsp: Boolean(
                        dsp &&
                        dsp.MIN_MIDI === 21 &&
                        dsp.MAX_MIDI === 108 &&
                        dsp.MIC_FILTER_SPEC &&
                        dsp.TIMING_DEFAULTS &&
                        typeof dsp.getMicFilterStages === 'function' &&
                        dsp.getMicFilterStages(48000).length === 7 &&
                        typeof dsp.formatMicFilterLabel === 'function' &&
                        dsp.formatMicFilterLabel(48000) === '48–4.5kHz BP' &&
                        typeof dsp.chooseShortFftSize === 'function' &&
                        typeof dsp.computeShortFftDb === 'function' &&
                        typeof dsp.railsbackOffsetSemitones === 'function' &&
                        typeof dsp.computeSpectralPeaks === 'function' &&
                        typeof dsp.attenuateHarmonics === 'function' &&
                        typeof dsp.foldChromaAndBass === 'function' &&
                        typeof dsp.extractChroma === 'function' &&
                        typeof dsp.detectChordFromChroma === 'function' &&
                        typeof dsp.createOnsetTracker === 'function' &&
                        typeof dsp.updateOnsetTracker === 'function' &&
                        typeof dsp.checkBlockSynchrony === 'function' &&
                        typeof dsp.ChordStabilityGate === 'function' &&
                        dsp.PIANO_PROFILES &&
                        dsp.PIANO_PROFILES.default &&
                        dsp.PIANO_PROFILES.clp845
                    ),
                    confirmMs: dsp && dsp.TIMING_DEFAULTS ? dsp.TIMING_DEFAULTS.CHORD_CONFIRM_MS : null,
                    bodyBg: bodyStyle.backgroundColor,
                    alertDisplay: getComputedStyle(document.getElementById('micAlertBanner')).display,
                    settingsDisplay: getComputedStyle(settingsPanel).display,
                    settingsRole: settingsPanel.getAttribute('role'),
                    settingsAriaModal: settingsPanel.getAttribute('aria-modal'),
                    settingsIsBodyChild: settingsPanel.parentElement === document.body,
                    settingsHasLevelMeter: Boolean(
                        settingsPanel.querySelector('#rmsReadout') &&
                        settingsPanel.querySelector('#levelMeterFill') &&
                        settingsPanel.querySelector('#levelGateMarker')
                    ),
                    settingsHasPianoRange: Boolean(settingsPanel.querySelector('#pianoRangeSelect')),
                    settingsHasDoneBtn: Boolean(settingsPanel.querySelector('#closeSettingsBtn')),
                    compDisplay: getComputedStyle(document.getElementById('completionBanner')).display,
                    coachState: document.getElementById('coachingBanner').getAttribute('data-coach-state'),
                    feedbackHint: document.getElementById('feedbackHint').textContent.trim(),
                    voicingTotal: voicingBtns.length,
                    voicingVisible: voicingBtns.filter(b => !b.classList.contains('hidden')).length,
                    voicingHint: document.getElementById('voicingNotesHint').textContent.trim(),
                    targetChord: document.getElementById('targetChordName').textContent.trim(),
                    pianoProfile: document.getElementById('pianoProfileSelect').value,
                    playStyle: document.getElementById('playStyleSelect').value,
                    quickSetupText: document.getElementById('quickSetupText').textContent.trim(),
                    detectState: document.getElementById('detectorPanel').getAttribute('data-detect-state'),
                    pianoKeys: document.querySelectorAll('#pianoSvg .piano-key').length,
                    stepCards: document.querySelectorAll('#sequenceRail .step-card').length,
                };
            }""")
            assert ui_check["hasModules"], "Missing one or more modular globals (ChordTheory/ChordDSPFrontend/AudioEngine/PracticeSession/Views)"
            assert not ui_check["hasChromagramGlobal"], "window.ChromagramView should be removed"
            assert ui_check["spectrumDomCount"] == 0, (
                f"Spectrum/Chromagram elements must be completely absent from DOM, found {ui_check['spectrumDomCount']}"
            )
            assert ui_check["legacyVoicingCount"] == 0, (
                f"Legacy #cycleInversionBtn/#inversionLabel should be replaced by #voicingSegmented, found {ui_check['legacyVoicingCount']}"
            )
            assert ui_check["hasDsp"], "window.ChordDSP missing required full-88-key filter spec, frontend helpers, stage helpers, or stability gate"
            assert ui_check["bodyBg"] not in ("", "rgba(0, 0, 0, 0)", "transparent"), f"CSS not applied: {ui_check['bodyBg']}"
            assert ui_check["alertDisplay"] == "none", f"micAlertBanner should be hidden, got {ui_check['alertDisplay']}"
            assert ui_check["settingsDisplay"] == "none", f"settingsPanel should be hidden initially, got {ui_check['settingsDisplay']}"
            assert ui_check["settingsRole"] == "dialog" and ui_check["settingsAriaModal"] == "true", (
                f"settingsPanel must be role='dialog' aria-modal='true', got role={ui_check['settingsRole']}, aria-modal={ui_check['settingsAriaModal']}"
            )
            assert ui_check["settingsIsBodyChild"], "#settingsPanel fullscreen modal should be a direct child of <body>"
            assert ui_check["settingsHasLevelMeter"], "Live Input Level meter (#rmsReadout/#levelMeterFill/#levelGateMarker) must live inside Preferences"
            assert ui_check["settingsHasPianoRange"], "#pianoRangeSelect must live inside Preferences"
            assert ui_check["settingsHasDoneBtn"], "#closeSettingsBtn (Done) must live inside Preferences"
            assert ui_check["compDisplay"] == "none", f"completionBanner should be hidden, got {ui_check['compDisplay']}"
            assert ui_check["coachState"] == "ready", f"Expected coachingBanner data-coach-state='ready', got {ui_check['coachState']}"
            assert ui_check["feedbackHint"] == "Tap Listen to start", f"Unexpected initial #feedbackHint: {ui_check['feedbackHint']}"
            assert ui_check["voicingTotal"] == 4 and ui_check["voicingVisible"] == 3, (
                f"Expected 3 visible voicing segments (4 total, 3rd inv hidden on triad C), got {ui_check['voicingVisible']}/{ui_check['voicingTotal']}"
            )
            assert ui_check["voicingHint"], "Expected non-empty #voicingNotesHint for initial chord C"
            assert ui_check["targetChord"] == "C", f"Expected initial target C, got {ui_check['targetChord']}"
            assert ui_check["pianoProfile"] == "default", f"Expected default pianoProfile='default', got {ui_check['pianoProfile']}"
            assert ui_check["playStyle"] == "block", f"Expected default playStyle='block', got {ui_check['playStyle']}"
            assert "Default" in ui_check["quickSetupText"] and "Block" in ui_check["quickSetupText"], (
                f"Unexpected quickSetupText: {ui_check['quickSetupText']}"
            )
            assert ui_check["detectState"] == "idle", f"Expected initial data-detect-state='idle', got {ui_check['detectState']}"
            assert ui_check["pianoKeys"] >= 18, f"Expected piano SVG keys rendered, got {ui_check['pianoKeys']}"
            assert ui_check["stepCards"] == 4, f"Expected 4 initial sequence cards, got {ui_check['stepCards']}"

            # Verify Service Worker registers cleanly under the /piano-chord-trainer/ subpath scope
            def check_sw_scopes():
                scopes = page.evaluate("""async () => {
                    if (!('serviceWorker' in navigator)) return 'unsupported';
                    const regs = await navigator.serviceWorker.getRegistrations();
                    return regs.map(r => r.scope);
                }""")
                return scopes if isinstance(scopes, list) and len(scopes) > 0 else None

            ok_sw, sw_scope = wait_for_condition(
                check_sw_scopes,
                timeout_sec=3.0,
                interval_sec=0.1,
            )
            assert ok_sw and self.base_url in sw_scope, (
                f"Service Worker did not register cleanly at {self.base_url}: got {sw_scope}"
            )
            assert_clean_monitors(mon, "subpath-offline")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
