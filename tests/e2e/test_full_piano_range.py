"""Test 14 & 15: Full 88-key (A0-C8) progression recognition & out-of-range virtual piano feedback."""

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


class TestFullPianoRange(E2ETestCase):
    # =========================================================================
    # TEST 14: Full 88-key Height Progression (Low Am -> Wide 5-oct C -> High F to C8 -> Low Slash G/B)
    # =========================================================================
    def test_full_88_key_height_progression_clp845(self):
        wav_path = FIXTURES_DIR / "full_piano_height_progression.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"], color_scheme="dark")
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Configure Yamaha CLP-845 profile + full-range detection + custom sequence: Am -> C -> F -> G/B
            open_preferences(page, via_quick_pill=True)
            page.locator("#pianoProfileSelect").select_option("clp845")
            page.locator("#detectionRangeSelect").select_option("full")
            page.locator("#customSeqInput").fill("Am C F G/B")
            page.locator("#loadCustomSeqBtn").tap()
            assert not page.locator("#parseErrorMsg").is_visible(), "Custom full-range sequence failed to parse"
            assert page.locator("#enforceSlashChk").is_checked(), "Slash bass check should be enabled by default"
            close_preferences(page)

            assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Block"
            assert page.locator("#targetChordName").text_content().strip() == "Am"
            assert page.locator("#progressSummary").text_content().strip() == "Step 1 of 4"

            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok, "Never entered Listening (Mic) in full-range progression test"

            telemetry_text = page.locator("#audioTelemetryReadout").text_content().strip()
            assert "CLP-845" in telemetry_text and "48–4.5kHz BP" in telemetry_text, (
                f"Expected live telemetry to show CLP-845 and 48–4.5kHz BP, got: {telemetry_text}"
            )

            seen_targets = []
            seen_detected = []
            bass_by_chord = {}
            completed = False
            comp_stats = ""
            trace = []

            deadline = time.monotonic() + 12.0
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    progress: document.getElementById('progressSummary').textContent.trim(),
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    bass: document.getElementById('detectedBassReadout').textContent.trim(),
                    pill: document.getElementById('matchStatusPill').textContent.trim(),
                    state: document.getElementById('detectorPanel').getAttribute('data-detect-state'),
                    compHidden: document.getElementById('completionBanner').classList.contains('hidden'),
                    compStats: document.getElementById('completionStats').textContent.trim(),
                })""")
                entry = (snap["progress"], snap["target"], snap["detected"], snap["bass"], snap["state"])
                if not trace or trace[-1] != entry:
                    trace.append(entry)

                if not seen_targets or seen_targets[-1] != snap["target"]:
                    seen_targets.append(snap["target"])
                if snap["detected"] != "—":
                    if not seen_detected or seen_detected[-1] != snap["detected"]:
                        seen_detected.append(snap["detected"])
                    if snap["bass"]:
                        bass_by_chord.setdefault(snap["detected"], set()).add(snap["bass"])

                if not snap["compHidden"]:
                    completed = True
                    comp_stats = snap["compStats"]
                    break
                time.sleep(0.03)

            assert completed, (
                f"Full 88-key progression did not complete! seen_targets={seen_targets}, "
                f"seen_detected={seen_detected}, bass_by_chord={bass_by_chord}, trace={trace[:30]}"
            )
            assert seen_targets == ["Am", "C", "F", "G/B"], (
                f"Expected step progression ['Am', 'C', 'F', 'G/B'], got {seen_targets}"
            )
            for chord_name in ("Am", "C", "F", "G"):
                assert chord_name in seen_detected, (
                    f"Expected '{chord_name}' in seen_detected, got {seen_detected} (trace={trace[:25]})"
                )
            assert "4 chords" in comp_stats, f"Unexpected completion stats: {comp_stats}"
            assert "Misplays: 0" in comp_stats, (
                f"Full-range progression had unexpected misplays: {comp_stats} (detected={seen_detected}, trace={trace[:30]})"
            )

            # Verify authentic octave bass recovery across extreme low (A1, C1, B1) and high (F7) registers
            assert "Bass: A1" in bass_by_chord.get("Am", set()), (
                f"Expected low octave-1 bass 'Bass: A1' on Low Am, got {bass_by_chord}"
            )
            assert "Bass: C1" in bass_by_chord.get("C", set()), (
                f"Expected sub-C2 missing-fundamental bass 'Bass: C1' on Wide 5-oct C, got {bass_by_chord}"
            )
            assert "Bass: F7" in bass_by_chord.get("F", set()), (
                f"Expected high-treble bass 'Bass: F7' on High F (F7-A7-C8), got {bass_by_chord}"
            )
            assert "Bass: B1" in bass_by_chord.get("G", set()), (
                f"Expected sub-C2 slash bass 'Bass: B1' on Low Slash G/B, got {bass_by_chord}"
            )

            assert_clean_monitors(mon, "full-88-key-height-progression")
        finally:
            browser.close()

    # =========================================================================
    # TEST 15: Out-of-Range Wrong-Chord Extra-Key Folding on Virtual Piano
    # =========================================================================
    def test_out_of_range_wrong_chord_extra_key_feedback(self):
        wav_path = FIXTURES_DIR / "full_piano_height_progression.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"], color_scheme="dark")
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Use Full visible keyboard (C3=48..E5=76, 29 keys) and target E (E-G#-B) so:
            # - Low Am (A1-C2-E2, MIDI 33,36,40 < 48) triggers below-range extra folding for A (A3=57) & C (C3=48)
            # - High F (F7-A7-C8, MIDI 101,105,108 > 76) triggers above-range extra folding for F (F4=65), A (A4=69), C (C5=72)
            open_preferences(page)
            page.locator("#pianoProfileSelect").select_option("clp845")
            page.locator("#detectionRangeSelect").select_option("full")
            page.locator("#pianoRangeSelect").select_option("full")
            page.locator("#customSeqInput").fill("E")
            page.locator("#loadCustomSeqBtn").tap()
            close_preferences(page)

            assert page.locator("#targetChordName").text_content().strip() == "E"
            assert page.locator("#pianoSvg .piano-key").count() == 29

            # Attach 60fps observer recording exact matched/extra MIDI keys on the SVG piano
            page.evaluate("""() => {
                const frames = [];
                const t0 = performance.now();
                let active = true;
                function sample() {
                    const keys = [...document.querySelectorAll('#pianoSvg .piano-key')];
                    const extraMidis = [];
                    const matchedMidis = [];
                    for (const g of keys) {
                        const st = g.dataset.keyState || '';
                        const m = Number(g.dataset.midi);
                        if (st === 'extra') extraMidis.push(m);
                        else if (st === 'matched') matchedMidis.push(m);
                    }
                    extraMidis.sort((a, b) => a - b);
                    matchedMidis.sort((a, b) => a - b);
                    frames.push({
                        t: Math.round((performance.now() - t0) * 10) / 10,
                        progress: (document.getElementById('progressSummary')?.textContent || '').trim(),
                        target: (document.getElementById('targetChordName')?.textContent || '').trim(),
                        detected: (document.getElementById('detectedChordName')?.textContent || '').trim(),
                        bass: (document.getElementById('detectedBassReadout')?.textContent || '').trim(),
                        pill: (document.getElementById('matchStatusPill')?.textContent || '').trim(),
                        state: document.getElementById('detectorPanel')?.getAttribute('data-detect-state') || '',
                        extraMidis,
                        matchedMidis,
                    });
                    if (active) requestAnimationFrame(sample);
                }
                window.__oorMonitor = {
                    stop() { active = false; return frames; },
                    hasBoth() {
                        const sawLowAm = frames.some(f => f.detected === 'Am' && f.pill === 'Wrong chord' && f.extraMidis.length > 0);
                        const sawHighF = frames.some(f => f.detected === 'F' && f.pill === 'Wrong chord' && f.extraMidis.length > 0);
                        return sawLowAm && sawHighF;
                    },
                };
                requestAnimationFrame(sample);
            }""")

            page.locator("#toggleAudioBtn").tap()
            ok_mic, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok_mic, "Never entered Listening (Mic) in out-of-range feedback test"

            saw_both, _ = wait_for_condition(
                lambda: page.evaluate("() => window.__oorMonitor.hasBoth()"),
                timeout_sec=8.0,
                interval_sec=0.05,
            )
            page.wait_for_timeout(120)
            frames = page.evaluate("() => window.__oorMonitor.stop()")
            assert frames, "Captured 0 frames in out-of-range feedback test"

            # Never falsely advanced off target E
            bad_progress = [f for f in frames if f["progress"] != "Step 1 of 1" or f["target"] != "E"]
            assert not bad_progress, f"Wrong out-of-range chords falsely advanced target E: {bad_progress[:5]}"

            low_am_frames = [f for f in frames if f["detected"] == "Am" and f["pill"] == "Wrong chord"]
            high_f_frames = [f for f in frames if f["detected"] == "F" and f["pill"] == "Wrong chord"]
            sticky_frames = [f for f in frames if f["state"] == "sticky"]

            assert saw_both and low_am_frames, (
                f"Never observed octave-1 wrong chord Am extra-key feedback! "
                f"detected={sorted(set(f['detected'] for f in frames))}"
            )
            assert high_f_frames, (
                f"Never observed octave-7/8 wrong chord F extra-key feedback! "
                f"detected={sorted(set(f['detected'] for f in frames))}"
            )

            # Low Am (A1-C2-E2 < C3=48) must fold non-target A & C to the lowest visible keys (C3=48, A3=57)
            low_am_extra_sets = [f["extraMidis"] for f in low_am_frames]
            assert any(48 in s and 57 in s for s in low_am_extra_sets), (
                f"Expected below-range Am extra keys to fold C->48 (C3) and A->57 (A3), saw {low_am_extra_sets[:10]}"
            )
            assert all(all(48 <= m <= 76 for m in s) for s in low_am_extra_sets), (
                f"Out-of-bounds MIDI highlighted on low Am: {low_am_extra_sets[:5]}"
            )

            # High F (F7-A7-C8 > E5=76) must fold non-target F, A, C to highest visible keys (F4=65, A4=69, C5=72)
            high_f_extra_sets = [f["extraMidis"] for f in high_f_frames]
            assert any(s == [65, 69, 72] for s in high_f_extra_sets), (
                f"Expected above-range F (F7-A7-C8) extra keys to fold to [65, 69, 72] (F4, A4, C5), saw {high_f_extra_sets[:10]}"
            )

            # Sticky silence frames must clear extra/matched keys cleanly with zero spurious highlights
            assert sticky_frames, "Never observed sticky state between chords"
            sticky_leaks = [f for f in sticky_frames if f["extraMidis"] or f["matchedMidis"]]
            assert not sticky_leaks, f"Sticky silence leaked extra/matched piano keys: {sticky_leaks[:5]}"

            assert_clean_monitors(mon, "out-of-range-extra-key-feedback")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
