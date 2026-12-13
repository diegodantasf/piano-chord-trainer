"""Test 10: Yamaha CLP-845 Profile (CFX Overtones + VRM + Rich Bass + Reload Persistence)."""

import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    E2ETestCase,
    FIXTURES_DIR,
    assert_clean_monitors,
    attach_strict_monitors,
    close_preferences,
    launch_fake_mic_browser,
    mobile_context,
    open_preferences,
    wait_for_condition,
)


class TestClp845Profile(E2ETestCase):
    def test_yamaha_clp845_profile(self):
        wav_path = FIXTURES_DIR / "clp845_cfx_vrm_progression.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Select Yamaha CLP-845 and verify localStorage persistence across reload
            open_preferences(page, via_quick_pill=True)
            page.locator("#pianoProfileSelect").select_option("clp845")
            assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Block"
            close_preferences(page)

            page.reload(wait_until="networkidle")
            assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Block", (
                f"CLP-845 profile did not persist in quickSetupText: {page.locator('#quickSetupText').text_content()}"
            )
            open_preferences(page)
            assert page.locator("#pianoProfileSelect").input_value() == "clp845", "CLP-845 did not persist in #pianoProfileSelect"
            close_preferences(page)

            # Start fake-mic listening with CLP-845 CFX+VRM WAV (C -> G[bright B3 H3] -> Am -> F[sub-93Hz F2])
            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok, "Never entered Listening (Mic) in CLP-845 test"

            seen_targets = []
            seen_detected = []
            completed = False
            comp_stats = ""

            deadline = time.monotonic() + 12.0
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    compHidden: document.getElementById('completionBanner').classList.contains('hidden'),
                    compStats: document.getElementById('completionStats').textContent.trim(),
                })""")
                if not seen_targets or seen_targets[-1] != snap["target"]:
                    seen_targets.append(snap["target"])
                if snap["detected"] != "—" and (not seen_detected or seen_detected[-1] != snap["detected"]):
                    seen_detected.append(snap["detected"])
                if not snap["compHidden"]:
                    completed = True
                    comp_stats = snap["compStats"]
                    break
                time.sleep(0.04)

            false_maj7 = [c for c in seen_detected if "maj7" in c.lower()]
            assert completed, f"CLP-845 progression did not complete! seen_targets={seen_targets}, seen_detected={seen_detected}"
            assert seen_targets == ["C", "G", "Am", "F"], f"Expected ['C', 'G', 'Am', 'F'], got {seen_targets}"
            assert not false_maj7, f"False maj7 overtone misread(s) under CLP-845 profile: {false_maj7} (all={seen_detected})"
            assert "Misplays: 0" in comp_stats, f"CLP-845 CFX+VRM run had misplays: {comp_stats} (detected={seen_detected})"
            assert_clean_monitors(mon, "yamaha-clp845")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
