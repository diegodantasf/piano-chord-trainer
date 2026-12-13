"""Tests 12 & 13: Sticky last-recognized chord, 60fps anti-flicker, mic bandpass filter (48-4500 Hz, 7-stage) & brief-burst (< T) rejection."""

import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    E2ETestCase,
    FIXTURES_DIR,
    SCREENSHOTS_DIR,
    assert_clean_monitors,
    attach_strict_monitors,
    collect_frame_monitor,
    launch_fake_mic_browser,
    mobile_context,
    start_live_frame_monitor,
    wait_for_condition,
)


class TestAntiFlickerFilter(E2ETestCase):
    # =========================================================================
    # TEST 12: Sticky Last Recognized Chord & Anti-Flicker + Sticky Screenshot
    # =========================================================================
    def test_sticky_chord_and_anti_flicker(self):
        wav_path = FIXTURES_DIR / "sticky_noise_test.wav"
        SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)

        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"], color_scheme="dark")
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")
            start_live_frame_monitor(page)

            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok, "Never entered Listening (Mic) in sticky test"

            saw_c_live = False
            saw_dm_update = False
            screenshot_taken = False

            t_start = time.monotonic()
            deadline = t_start + 8.5
            while time.monotonic() < deadline:
                snap = page.evaluate("""() => ({
                    target: document.getElementById('targetChordName').textContent.trim(),
                    detected: document.getElementById('detectedChordName').textContent.trim(),
                    state: document.getElementById('detectorPanel').getAttribute('data-detect-state'),
                    rms: document.getElementById('rmsReadout').textContent.trim(),
                })""")
                try:
                    rms_val = float(snap["rms"].rstrip("%"))
                except ValueError:
                    rms_val = 0.0

                if not saw_c_live and snap["detected"] == "C" and snap["state"] in ("match", "live"):
                    saw_c_live = True
                elif saw_c_live:
                    if not screenshot_taken and snap["state"] == "sticky" and rms_val < 0.8 and snap["target"] == "G":
                        page.screenshot(
                            path=str(SCREENSHOTS_DIR / "portrait_390_dark_sticky.png"),
                            full_page=False,
                        )
                        screenshot_taken = True
                    if snap["detected"] == "Dm":
                        saw_dm_update = True
                        break
                time.sleep(0.035)

            page.wait_for_timeout(80)
            frames = collect_frame_monitor(page)
            assert frames, "Frame monitor captured 0 frames"

            idx_c_live = next(
                (i for i, f in enumerate(frames) if f["detected"] == "C" and f["state"] in ("match", "live")),
                None,
            )
            assert idx_c_live is not None, f"Initial C chord never live-recognized! sample={frames[:20]}"

            idx_sticky_start = next(
                (i for i in range(idx_c_live, len(frames)) if frames[i]["state"] == "sticky" and frames[i]["rms"] < 0.8),
                None,
            )
            assert idx_sticky_start is not None, "Never observed sticky C during silence!"

            idx_dm_start = next(
                (i for i in range(idx_sticky_start, len(frames)) if frames[i]["detected"] == "Dm"),
                None,
            )
            assert saw_dm_update and idx_dm_start is not None, "Detector did not smoothly update from sticky C to Dm!"

            # Check zero chord flickers anywhere between live C and Dm
            chord_flickers = [f for f in frames[idx_c_live:idx_dm_start] if f["detected"] != "C"]
            assert not chord_flickers, f"Detector flickered away from C: {chord_flickers[:10]}"

            # Hardened 60fps anti-flicker checks across silence + broadband room noise + 400ms stray F#4 single note
            sticky_span = frames[idx_sticky_start:idx_dm_start]
            bad_state = [f for f in sticky_span if f["state"] != "sticky"]
            key_flashes = [f for f in sticky_span if f["matchedKeys"] > 0 or f["extraKeys"] > 0]
            pill_flashes = [f for f in sticky_span if f["heardPills"] > 0]
            hold_creeps = [f for f in sticky_span if f["holdPct"] > 0]

            assert not bad_state, f"State left 'sticky' during silence/room-noise/F#4: {bad_state[:8]}"
            assert not key_flashes, (
                f"Piano keys flashed Matched/Extra during silence/room-noise/F#4! "
                f"count={len(key_flashes)}, first={key_flashes[:5]}"
            )
            assert not pill_flashes, (
                f"Target note pills flashed .is-heard during silence/room-noise/F#4! "
                f"count={len(pill_flashes)}, first={pill_flashes[:5]}"
            )
            assert not hold_creeps, (
                f"Hold progress bar crept >0% during silence/room-noise/F#4! "
                f"count={len(hold_creeps)}, first={hold_creeps[:5]}"
            )

            # Positively verify active broadband room noise & stray F#4 RMS actually arrived inside sticky_span
            t_dm = frames[idx_dm_start]["t"]
            pre_dm_sticky = [f for f in sticky_span if f["t"] < t_dm - 280.0]
            active_sticky_rms = [f["rms"] for f in pre_dm_sticky if f["rms"] >= 2.0]
            assert active_sticky_rms, (
                f"Never observed sticky C holding through active room-noise/F#4 (rms>=2%)! "
                f"max_rms={max((f['rms'] for f in pre_dm_sticky), default=0):.1f}%"
            )
            peak_distractor_rms = max(active_sticky_rms)
            assert peak_distractor_rms >= 5.0, (
                f"Expected stray F#4 single note RMS >=5% in sticky window, saw peak={peak_distractor_rms:.1f}%"
            )

            assert screenshot_taken, "Did not capture portrait_390_dark_sticky.png during sticky C state"
            assert_clean_monitors(mon, "sticky-anti-flicker")
        finally:
            browser.close()

    # =========================================================================
    # TEST 13: Mic Bandpass Filter (48–4500 Hz, 7-stage) & Brief-Burst (< T) Rejection
    # =========================================================================
    def test_mic_bandpass_and_brief_burst_rejection(self):
        wav_path = FIXTURES_DIR / "filter_and_brief_burst_test.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"], color_scheme="dark")
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            # Verify upgraded 7-stage Butterworth bandpass spec (6th-order 48 Hz HPF + 8th-order 4500 Hz LPF)
            bp_spec = page.evaluate("""() => {
                const dsp = window.ChordDSP;
                const stages48 = dsp.getMicFilterStages(48000);
                return {
                    highpassHz: dsp.MIC_FILTER_SPEC.highpassHz,
                    lowpassHz: dsp.MIC_FILTER_SPEC.lowpassHz,
                    highpassOrder: dsp.MIC_FILTER_SPEC.highpassOrder,
                    lowpassOrder: dsp.MIC_FILTER_SPEC.lowpassOrder,
                    stageCount: stages48.length,
                    hpFreqs: stages48.filter(s => s.type === 'highpass').map(s => s.frequencyHz),
                    lpFreqs: stages48.filter(s => s.type === 'lowpass').map(s => s.frequencyHz),
                    label48k: dsp.formatMicFilterLabel(48000),
                    label8k: dsp.formatMicFilterLabel(8000),
                };
            }""")
            assert bp_spec["highpassHz"] == 48 and bp_spec["highpassOrder"] == 6, f"Unexpected HPF spec: {bp_spec}"
            assert bp_spec["lowpassHz"] == 4500 and bp_spec["lowpassOrder"] == 8, f"Unexpected LPF spec: {bp_spec}"
            assert bp_spec["stageCount"] == 7, f"Expected 7 Butterworth stages, got {bp_spec}"
            assert bp_spec["hpFreqs"] == [48, 48, 48], f"Expected 3x 48 Hz HPF biquads, got {bp_spec['hpFreqs']}"
            assert bp_spec["lpFreqs"] == [4500, 4500, 4500, 4500], f"Expected 4x 4500 Hz LPF biquads, got {bp_spec['lpFreqs']}"
            assert bp_spec["label48k"] == "48–4.5kHz BP", f"Unexpected 48 kHz filter label: {bp_spec['label48k']}"
            assert bp_spec["label8k"] == "48–3.6kHz BP", f"Unexpected 8 kHz Nyquist-clamped label: {bp_spec['label8k']}"

            start_live_frame_monitor(page)

            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok, "Never entered Listening (Mic) in bandpass/brief-burst test"

            # Verify live telemetry dynamically displays the upgraded 48–4.5kHz BP passband
            telemetry_text = page.locator("#audioTelemetryReadout").text_content().strip()
            assert "48–4.5kHz BP" in telemetry_text, (
                f"Expected live mic telemetry to include '48–4.5kHz BP', got: {telemetry_text}"
            )

            # Wait for full timeline: C -> silence -> 30Hz+6000Hz -> silence -> 110ms F#m -> silence -> G -> Step 3 (Am)
            advanced_to_am, _ = wait_for_condition(
                lambda: page.locator("#progressSummary").text_content().strip() == "Step 3 of 4"
                and page.locator("#targetChordName").text_content().strip() == "Am",
                timeout_sec=9.0,
                interval_sec=0.04,
            )
            page.wait_for_timeout(80)
            frames = collect_frame_monitor(page)
            assert frames, "Frame monitor captured 0 frames in Test 13"
            assert advanced_to_am, (
                f"Did not advance Step 2 (G) -> Step 3 (Am)! "
                f"final={frames[-1]}, targets={sorted(set(f['target'] for f in frames))}"
            )

            # (a) Verify clean block C advanced Step 1 -> Step 2 (G) and pinned sticky C
            idx_c_live = next(
                (i for i, f in enumerate(frames) if f["detected"] == "C" and f["state"] in ("match", "live")),
                None,
            )
            assert idx_c_live is not None, "Initial block C never live-recognized"

            idx_sticky_quiet = next(
                (
                    i
                    for i in range(idx_c_live, len(frames))
                    if frames[i]["target"] == "G" and frames[i]["state"] == "sticky" and frames[i]["rms"] < 0.4
                ),
                None,
            )
            assert idx_sticky_quiet is not None, "Never entered sticky C silence with target G after Step 1"
            t_quiet = frames[idx_sticky_quiet]["t"]

            # (g) Find when sustained block G confirmed
            idx_g_confirm = next(
                (i for i in range(idx_sticky_quiet, len(frames)) if frames[i]["detected"] == "G"),
                None,
            )
            assert idx_g_confirm is not None, "Sustained block G never confirmed in detector"

            # (b)-(f) Inspect EVERY 60fps frame between sticky C silence and G confirmation
            quiet_to_g = frames[idx_sticky_quiet:idx_g_confirm]

            # Strip G's own attack ramp (WAV 3.00-3.25s) so pre_g spans silence + OOB + silence + 110ms F#m + silence
            g_attack_idx = len(quiet_to_g) - 1
            while g_attack_idx > 0 and quiet_to_g[g_attack_idx]["rms"] >= 0.4:
                g_attack_idx -= 1
            pre_g = quiet_to_g[: g_attack_idx + 1]
            assert pre_g, "No pre-G frames captured between sticky C silence and G onset"

            # (e) Locate the 110ms loud accidental F#m blip (WAV 2.45-2.56s, < T=220ms) as the last >=2% burst before G
            blip_end_idx = max((i for i, f in enumerate(pre_g) if f["rms"] >= 2.0), default=None)
            assert blip_end_idx is not None, (
                f"110ms loud F#m blip never reached >=2.0% RMS before G! "
                f"peak={max((f['rms'] for f in pre_g), default=0):.2f}%"
            )
            blip_start_idx = blip_end_idx
            while blip_start_idx > 0 and pre_g[blip_start_idx - 1]["rms"] >= 0.4:
                blip_start_idx -= 1
            blip_frames = pre_g[blip_start_idx : blip_end_idx + 1]
            max_blip_rms = max(f["rms"] for f in blip_frames)
            assert max_blip_rms >= 4.0, (
                f"110ms loud F#m blip did not reach expected passband RMS >=4.0%! peak={max_blip_rms:.2f}%"
            )

            # (c) Out-of-band 30 Hz + >=6000 Hz burst (WAV 1.55-2.15s, unfiltered 8.0% RMS) sits strictly before
            # the F#m blip (separated by 300ms silence) -> must stay strongly attenuated (< 1.0% RMS, < 1.4% gate)!
            t_blip_start = pre_g[blip_start_idx]["t"]
            oob_frames = [f for f in pre_g[:blip_start_idx] if f["t"] <= t_blip_start - 100.0]
            assert oob_frames, (
                f"No frames captured in 30Hz+6000Hz window between t_quiet={t_quiet}ms and t_blip_start={t_blip_start}ms"
            )
            max_oob_rms = max(f["rms"] for f in oob_frames)
            assert max_oob_rms < 1.0, (
                f"Web Audio 48-4500 Hz 7-stage bandpass filter failed to strongly attenuate 30Hz+6000Hz (8% raw)! "
                f"Observed peak RMS={max_oob_rms:.2f}%"
            )
            assert max_oob_rms >= 0.15, (
                f"Expected residual filtered 30Hz+6000Hz signal >=0.15% RMS (proving burst played), got {max_oob_rms:.2f}%"
            )

            # Zero flickers across the ENTIRE sticky span (silence + 30Hz/6000Hz + silence + 110ms F#m + silence + pre-T G)
            non_c_flickers = [f for f in quiet_to_g if f["detected"] != "C"]
            bad_state = [f for f in quiet_to_g if f["state"] != "sticky"]
            key_flashes = [f for f in quiet_to_g if f["matchedKeys"] > 0 or f["extraKeys"] > 0]
            pill_flashes = [f for f in quiet_to_g if f["heardPills"] > 0]
            hold_creeps = [f for f in quiet_to_g if f["holdPct"] > 0]

            assert not non_c_flickers, (
                f"Detector flickered away from sticky C (e.g. F#m blip leaked)! flickers={non_c_flickers[:8]}"
            )
            assert not bad_state, f"State left 'sticky' during out-of-band noise or 110ms F#m blip: {bad_state[:8]}"
            assert not key_flashes, (
                f"Piano keys flashed Matched/Extra during 30Hz+6000Hz or 110ms F#m blip! "
                f"count={len(key_flashes)}, first={key_flashes[:5]}"
            )
            assert not pill_flashes, (
                f"Target note pills flashed .is-heard during 30Hz+6000Hz or 110ms F#m blip! "
                f"count={len(pill_flashes)}, first={pill_flashes[:5]}"
            )
            assert not hold_creeps, (
                f"Hold progress bar crept >0% during 30Hz+6000Hz or 110ms F#m blip! "
                f"count={len(hold_creeps)}, first={hold_creeps[:5]}"
            )

            # (g) Verify sustained G confirmed, lit matched keys & .is-heard target pills cleanly, and advanced to Am
            g_target_frames = [
                f for f in frames[idx_g_confirm:] if f["detected"] == "G" and f["target"] == "G"
            ]
            assert g_target_frames, "Never captured confirmed G frame while target was G"
            max_g_matched = max(f["matchedKeys"] for f in g_target_frames)
            max_g_pills = max(f["heardPills"] for f in g_target_frames)
            assert max_g_matched >= 1, (
                f"Confirmed G did not light matched piano keys! frames={g_target_frames[:5]}"
            )
            assert max_g_pills >= 1, (
                f"Confirmed G did not light .is-heard target note pills! frames={g_target_frames[:5]}"
            )

            assert_clean_monitors(mon, "mic-bandpass-and-brief-burst")
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
