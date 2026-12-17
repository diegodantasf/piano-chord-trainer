"""Tests 3, 4, 5, 6: Real fake-mic WAV -> Web Audio FFT chord recognition, rejection, slash bass, and mic gain boost."""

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
    set_range_value,
    wait_for_condition,
)


class TestMicRecognition(E2ETestCase):
    # =========================================================================
    # TEST 3: Real Fake-Mic WAV -> Web Audio FFT -> C -> G -> Am -> F (Block)
    # =========================================================================
    def test_real_mic_progression_c_g_am_f(self):
        wav_path = FIXTURES_DIR / "progression_c_g_am_f.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            assert page.locator("#targetChordName").text_content().strip() == "C"
            assert page.locator("#playStyleSelect").input_value() == "block"
            page.locator("#toggleAudioBtn").tap()

            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok, f"Never entered Listening (Mic), status={page.locator('#statusBadgeText').text_content()}"

            seen_targets = []
            max_rms_seen = 0.0
            completed = False
            comp_stats = ""
            telemetry_text = ""

            deadline = time.monotonic() + 12.0
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    progress: document.getElementById('progressSummary').textContent.trim(),
                    rms: document.getElementById('rmsReadout').textContent.trim(),
                    compHidden: document.getElementById('completionBanner').classList.contains('hidden'),
                    compStats: document.getElementById('completionStats').textContent.trim(),
                    telemetry: document.getElementById('audioTelemetryReadout').textContent.trim(),
                })""")
                if not seen_targets or seen_targets[-1] != snap["target"]:
                    seen_targets.append(snap["target"])
                try:
                    max_rms_seen = max(max_rms_seen, float(snap["rms"].rstrip("%")))
                except ValueError:
                    pass
                telemetry_text = snap["telemetry"]
                if not snap["compHidden"]:
                    completed = True
                    comp_stats = snap["compStats"]
                    break
                time.sleep(0.05)

            assert completed, (
                f"Did not reach Sequence Complete! seen_targets={seen_targets}, "
                f"max_rms={max_rms_seen:.1f}%, telemetry={telemetry_text}"
            )
            assert seen_targets == ["C", "G", "Am", "F"], (
                f"Expected step-by-step progression ['C', 'G', 'Am', 'F'], got {seen_targets}"
            )
            assert "4 chords" in comp_stats, f"Unexpected completion stats: {comp_stats}"
            assert "Misplays: 0" in comp_stats, f"Clean progression should have 0 misplays, got: {comp_stats}"
            assert "FFT" in telemetry_text and "kHz" in telemetry_text, f"Telemetry missing sampleRate/FFT: {telemetry_text}"
            assert_clean_monitors(mon, "real-mic-progression")
        finally:
            browser.close()

    # =========================================================================
    # TEST 4: Real Fake-Mic Wrong Chord (Dm) Rejected, Then Right Chord (C)
    # =========================================================================
    def test_real_mic_wrong_then_right(self):
        wav_path = FIXTURES_DIR / "wrong_then_right.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            page.locator("#toggleAudioBtn").tap()

            saw_wrong_dm = False
            stayed_on_step1_during_dm = True
            advanced_to_g = False
            trace = []

            deadline = time.monotonic() + 9.0
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    pill: document.getElementById('matchStatusPill').textContent.trim(),
                    progress: document.getElementById('progressSummary').textContent.trim(),
                })""")
                entry = (snap["progress"], snap["target"], snap["detected"], snap["pill"])
                if not trace or trace[-1] != entry:
                    trace.append(entry)

                if snap["detected"] == "Dm" and snap["pill"] == "Wrong chord":
                    saw_wrong_dm = True
                    if snap["progress"] != "Step 1 of 4" or snap["target"] != "C":
                        stayed_on_step1_during_dm = False

                if saw_wrong_dm and snap["progress"] == "Step 2 of 4" and snap["target"] == "G":
                    advanced_to_g = True
                    break
                time.sleep(0.04)

            assert saw_wrong_dm, f"Never detected wrong chord Dm! trace={trace[:20]}"
            assert stayed_on_step1_during_dm, f"Falsely advanced during wrong chord Dm! trace={trace[:20]}"
            assert advanced_to_g, f"Did not advance to Step 2 (G) after C played! trace={trace[:25]}"
            assert_clean_monitors(mon, "real-mic-wrong-then-right")
        finally:
            browser.close()

    # =========================================================================
    # TEST 5: Real Fake-Mic Slash Chord (G/B): G rejected -> G/B matches
    # =========================================================================
    def test_real_mic_slash_chord(self):
        wav_path = FIXTURES_DIR / "slash_g_over_b.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Load custom slash sequence "G/B C" inside Preferences (fixture bass B2 = MIDI 47 < C3)
            open_preferences(page)
            page.locator("#detectionRangeSelect").select_option("full")
            page.locator("#customSeqInput").fill("G/B C")
            page.locator("#loadCustomSeqBtn").tap()
            close_preferences(page)
            assert page.locator("#targetChordName").text_content().strip() == "G/B"

            page.locator("#toggleAudioBtn").tap()

            saw_wrong_bass = False
            advanced_after_gb = False
            trace = []

            deadline = time.monotonic() + 9.0
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    bass: document.getElementById('detectedBassReadout').textContent.trim(),
                    pill: document.getElementById('matchStatusPill').textContent.trim(),
                    progress: document.getElementById('progressSummary').textContent.trim(),
                })""")
                entry = (snap["progress"], snap["target"], snap["detected"], snap["bass"], snap["pill"])
                if not trace or trace[-1] != entry:
                    trace.append(entry)

                if snap["target"] == "G/B" and snap["pill"] == "Check bass note":
                    saw_wrong_bass = True

                if saw_wrong_bass and snap["progress"] == "Step 2 of 2" and snap["target"] == "C":
                    advanced_after_gb = True
                    break
                time.sleep(0.04)

            assert saw_wrong_bass, f"Never caught wrong bass on G vs G/B! trace={trace[:25]}"
            assert advanced_after_gb, f"Did not advance on genuine G/B! trace={trace[:30]}"
            assert_clean_monitors(mon, "real-mic-slash-chord")
        finally:
            browser.close()

    # =========================================================================
    # TEST 6: Real Fake-Mic Quiet Audio + Live Mic Gain Boost (GainNode)
    # =========================================================================
    def test_real_mic_gain_boost(self):
        wav_path = FIXTURES_DIR / "quiet_c_chord.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok

            # At default 1.0x gain, quiet C (~0.5% RMS) stays below 1.4% noise gate and does NOT advance
            rms_at_1x = 0.0
            for _ in range(30):
                r = float(page.locator("#rmsReadout").text_content().strip().rstrip("%"))
                rms_at_1x = max(rms_at_1x, r)
                time.sleep(0.05)
            assert page.locator("#progressSummary").text_content().strip() == "Step 1 of 4", (
                f"Quiet audio unexpectedly advanced at 1.0x gain (rms={rms_at_1x:.1f}%)"
            )

            # Open Fullscreen Preferences and raise Mic Gain Boost to 5.5x -> clears gate and advances C -> G!
            open_preferences(page)
            set_range_value(page, "#micGainRange", 5.5)
            assert page.locator("#micGainReadout").text_content().strip() == "5.5×"

            rms_at_5x = 0.0
            max_meter_width_pct = 0.0
            advanced = False
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                snap_lvl = page.evaluate("""() => ({
                    rms: document.getElementById('rmsReadout').textContent.trim(),
                    meterW: document.getElementById('levelMeterFill').style.width || '0%',
                    progress: document.getElementById('progressSummary').textContent.trim(),
                })""")
                r = float(snap_lvl["rms"].rstrip("%"))
                w = float(snap_lvl["meterW"].rstrip("%") or "0")
                rms_at_5x = max(rms_at_5x, r)
                max_meter_width_pct = max(max_meter_width_pct, w)
                if snap_lvl["progress"] == "Step 2 of 4":
                    advanced = True
                    break
                time.sleep(0.05)

            assert advanced, f"Raising Mic Gain Boost to 5.5x did not advance quiet C! rms_1x={rms_at_1x:.1f}%, rms_5x={rms_at_5x:.1f}%"
            assert rms_at_5x > rms_at_1x * 2.5, f"Mic Gain Boost did not visibly boost RMS: 1x={rms_at_1x:.1f}% -> 5.5x={rms_at_5x:.1f}%"
            assert max_meter_width_pct > 10.0, f"Relocated #levelMeterFill in Preferences did not visually fill: peak={max_meter_width_pct:.1f}%"
            assert_clean_monitors(mon, "real-mic-gain-boost")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
