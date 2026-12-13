"""Test 7: Test Piano (Synth -> Live FFT) Mobile Touch Pads + Multi-Touch Interactive SVG Piano Keys."""

import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    E2ETestCase,
    assert_clean_monitors,
    attach_strict_monitors,
    close_preferences,
    mobile_context,
    open_preferences,
    wait_for_condition,
)


class TestSynthKeyboard(E2ETestCase):
    def test_synth_mobile_touch_and_pads(self):
        browser = self.playwright.chromium.launch(
            headless=True,
            args=["--autoplay-policy=no-user-gesture-required"],
        )
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844})
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Switch to Test Piano mode via Preferences & load Jazz ii-V-I (Dm7 G7 Cmaj7)
            open_preferences(page)
            page.locator("#modeSynthBtn").tap()
            close_preferences(page)
            page.locator("#presetSelect").select_option("jazz-c")
            assert page.locator("#targetChordName").text_content().strip() == "Dm7"
            assert page.locator("#synthControlsBar").is_visible()

            # First tap a distractor pad (Am) -> verify detected & does NOT advance Dm7
            page.locator("#synthChordPads .synth-pad-btn", has_text=re.compile(r"^Am$")).tap()
            ok_wrong, _ = wait_for_condition(
                lambda: page.locator("#detectedChordName").text_content().strip() == "Am"
                and page.locator("#matchStatusPill").text_content().strip() == "Wrong chord",
                timeout_sec=2.5,
            )
            assert ok_wrong, "Distractor pad Am was not detected as wrong chord in Test Piano mode"
            assert page.locator("#progressSummary").text_content().strip() == "Step 1 of 3"

            # Now tap Dm7 -> G7 -> Cmaj7 pads in sequence to complete!
            for pad_label, next_expected in [
                ("Dm7", "G7"),
                ("G7", "Cmaj7"),
                ("Cmaj7", None),
            ]:
                page.locator("#synthChordPads .synth-pad-btn", has_text=re.compile(rf"^{re.escape(pad_label)}$")).tap()
                if next_expected:
                    ok, _ = wait_for_condition(
                        lambda ne=next_expected: page.locator("#targetChordName").text_content().strip() == ne,
                        timeout_sec=3.0,
                    )
                    assert ok, f"Synth pad {pad_label} did not advance to {next_expected} (current={page.locator('#targetChordName').text_content()})"
                else:
                    ok, _ = wait_for_condition(
                        lambda: not page.locator("#completionBanner").evaluate("e => e.classList.contains('hidden')"),
                        timeout_sec=3.0,
                    )
                    assert ok, "Synth pad Cmaj7 did not trigger Sequence Complete!"

            # Multi-touch interactive SVG piano keys test: load single chord C, hold C4+E4+G4 via 3 pointerIds!
            open_preferences(page)
            page.locator("#customSeqInput").fill("C")
            page.locator("#loadCustomSeqBtn").tap()
            close_preferences(page)
            assert page.locator("#targetChordName").text_content().strip() == "C"

            page.evaluate("""() => {
                const midis = [60, 64, 67];
                midis.forEach((m, i) => {
                    const g = document.querySelector(`#pianoSvg .piano-key[data-midi="${m}"]`);
                    if (!g) throw new Error('Missing piano key MIDI ' + m);
                    g.dispatchEvent(new PointerEvent('pointerdown', {
                        bubbles: true, cancelable: true, pointerId: 10 + i, pointerType: 'touch', isPrimary: i === 0
                    }));
                });
            }""")
            ok_mt, _ = wait_for_condition(
                lambda: not page.locator("#completionBanner").evaluate("e => e.classList.contains('hidden')"),
                timeout_sec=3.0,
            )
            page.evaluate("""() => {
                [60, 64, 67].forEach((m, i) => {
                    const g = document.querySelector(`#pianoSvg .piano-key[data-midi="${m}"]`);
                    if (g) g.dispatchEvent(new PointerEvent('pointerup', {
                        bubbles: true, cancelable: true, pointerId: 10 + i, pointerType: 'touch'
                    }));
                });
            }""")
            assert ok_mt, "Multi-touch SVG piano keys (C4+E4+G4) did not complete chord C via live FFT!"

            assert_clean_monitors(mon, "synth-mobile-touch")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
