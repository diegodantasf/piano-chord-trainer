"""Test 11: Block Chords (Reject Arpeggio -> Accept Block) vs Broken/Any Timing Play Style."""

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


class TestPlayStyleBlock(E2ETestCase):
    def test_block_vs_broken_play_style(self):
        arp_then_block_wav = FIXTURES_DIR / "arpeggio_then_block_c.wav"
        arp_only_wav = FIXTURES_DIR / "arpeggio_c_only.wav"

        # --- Part A: Default Block Chords mode rejects broken C, accepts simultaneous block C ---
        browser_a = launch_fake_mic_browser(self.playwright, arp_then_block_wav)
        try:
            ctx = mobile_context(browser_a, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            assert page.locator("#playStyleSelect").input_value() == "block", "Play Style should default to 'block'"
            assert "Block" in page.locator("#quickSetupText").text_content().strip()

            page.locator("#toggleAudioBtn").tap()
            t_start = time.monotonic()

            saw_block_reject = False
            advanced_time = None
            trace = []

            deadline = time.monotonic() + 9.0
            while time.monotonic() < deadline:
                t_now = time.monotonic() - t_start
                snap = page.evaluate("""() => ({
                    progress: document.getElementById('progressSummary').textContent.trim(),
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    pill: document.getElementById('matchStatusPill').textContent.trim(),
                    hint: document.getElementById('feedbackHint').textContent.trim(),
                    state: document.getElementById('detectorPanel').getAttribute('data-detect-state'),
                })""")
                entry = (round(t_now, 2), snap["progress"], snap["detected"], snap["pill"], snap["state"])
                if not trace or trace[-1][1:] != entry[1:]:
                    trace.append(entry)

                if (
                    snap["progress"] == "Step 1 of 4"
                    and snap["state"] == "warn"
                    and "block" in snap["pill"].lower()
                ):
                    saw_block_reject = True

                if snap["progress"] == "Step 2 of 4" and snap["target"] == "G":
                    advanced_time = t_now
                    break
                time.sleep(0.04)

            assert saw_block_reject, f"Broken/arpeggiated C was NOT rejected with block guidance! trace={trace}"
            assert advanced_time is not None, f"Simultaneous block C never advanced to Step 2! trace={trace}"
            assert advanced_time >= 2.7, (
                f"Advanced too early ({advanced_time:.2f}s) — arpeggio may have leaked through! trace={trace}"
            )
            assert_clean_monitors(mon, "block-mode-reject-then-accept")
        finally:
            browser_a.close()

        # --- Part B: Broken / Any Timing mode persists across reload & accepts arpeggio-only C ---
        browser_b = launch_fake_mic_browser(self.playwright, arp_only_wav)
        try:
            ctx = mobile_context(browser_b, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            open_preferences(page)
            page.locator("#playStyleSelect").select_option("free")
            assert page.locator("#quickSetupText").text_content().strip() == "Default · Broken"
            close_preferences(page)

            # Verify localStorage persistence across reload
            page.reload(wait_until="networkidle")
            assert page.locator("#quickSetupText").text_content().strip() == "Default · Broken"
            open_preferences(page)
            assert page.locator("#playStyleSelect").input_value() == "free"
            close_preferences(page)

            page.locator("#toggleAudioBtn").tap()
            ok_arp, _ = wait_for_condition(
                lambda: page.locator("#progressSummary").text_content().strip() == "Step 2 of 4"
                and page.locator("#targetChordName").text_content().strip() == "G",
                timeout_sec=6.0,
                interval_sec=0.04,
            )
            assert ok_arp, (
                f"Arpeggio-only C did not advance in 'Broken / Any Timing' mode! "
                f"progress={page.locator('#progressSummary').text_content()}, "
                f"detected={page.locator('#detectedChordName').text_content()}"
            )
            assert_clean_monitors(mon, "broken-mode-accept")
        finally:
            browser_b.close()


if __name__ == "__main__":
    unittest.main()
