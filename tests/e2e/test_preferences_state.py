"""Tests 8 & 9: Custom sequences, fullscreen Preferences, voicings, themes, persistence, and file:// recovery."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    APP_DIR,
    E2ETestCase,
    FIXTURES_DIR,
    assert_clean_monitors,
    attach_strict_monitors,
    close_preferences,
    get_target_piano_midis,
    launch_fake_mic_browser,
    mobile_context,
    open_preferences,
    set_range_value,
    wait_for_condition,
)


class TestPreferencesState(E2ETestCase):
    # =========================================================================
    # TEST 8: Custom Sequences, Fullscreen Preferences, Voicings, Themes & Persist
    # =========================================================================
    def test_options_and_custom_progression(self):
        wav_path = FIXTURES_DIR / "progression_c_g_am_f.wav"
        browser = launch_fake_mic_browser(self.playwright, wav_path)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844}, permissions=["microphone"])
            page = ctx.new_page()
            mon = attach_strict_monitors(page, self.origin)
            page.goto(self.base_url, wait_until="networkidle")

            open_preferences(page)

            # Verify #settingsPanel opens as true fullscreen fixed modal
            modal_box = page.evaluate("""() => {
                const p = document.getElementById('settingsPanel');
                const r = p.getBoundingClientRect();
                return {
                    vw: window.innerWidth,
                    vh: window.innerHeight,
                    pos: getComputedStyle(p).position,
                    w: r.width,
                    h: r.height,
                };
            }""")
            assert modal_box["pos"] == "fixed", f"Expected position: fixed, got {modal_box['pos']}"
            assert modal_box["w"] >= modal_box["vw"] - 1 and modal_box["h"] >= modal_box["vh"] - 1, (
                f"Preferences modal not fullscreen: {modal_box}"
            )

            # Verify Escape closes Preferences cleanly, then reopen via settings button
            close_preferences(page, via_escape=True)
            open_preferences(page)

            # Invalid custom progression shows parse error without crashing
            page.locator("#customSeqInput").fill("C H#invalid G")
            page.locator("#loadCustomSeqBtn").tap()
            assert page.locator("#parseErrorMsg").is_visible()
            assert "H#invalid" in page.locator("#parseErrorMsg").text_content()

            # Valid custom progression with slash chord clears error
            page.locator("#customSeqInput").fill("C G/B Am F")
            page.locator("#loadCustomSeqBtn").tap()
            assert not page.locator("#parseErrorMsg").is_visible()
            assert page.locator("#sequenceRail .step-card").count() == 4

            # Metronome toggle + BPM change + Loop toggle
            page.locator("#bpmSelect").select_option("120")
            page.locator("#metroToggleBtn").tap()
            page.wait_for_timeout(150)
            page.locator("#metroToggleBtn").tap()
            page.locator("#loopToggle").check()
            assert page.locator("#loopToggle").is_checked()

            # Test every Preferences control + Piano Profile, Play Style & relocated Keyboard Range
            page.locator("#pianoProfileSelect").select_option("clp845")
            page.locator("#playStyleSelect").select_option("free")
            assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Broken"

            set_range_value(page, "#holdTimeRange", 500)
            assert page.locator("#holdTimeReadout").text_content().strip() == "500 ms"

            set_range_value(page, "#micGainRange", 2.75)
            assert page.locator("#micGainReadout").text_content().strip() == "2.75×"

            set_range_value(page, "#gateRange", 2.4)
            assert page.locator("#gateReadout").text_content().strip() == "2.4%"

            set_range_value(page, "#a4Range", 442)
            assert page.locator("#a4Readout").text_content().strip() == "442 Hz"

            page.locator("#pianoRangeSelect").select_option("full")
            page.locator("#strictnessSelect").select_option("relaxed")
            page.locator("#enforceSlashChk").uncheck()
            assert not page.locator("#enforceSlashChk").is_checked()

            # Test Theme switching (light -> dark)
            page.locator("#themeSelect").select_option("light")
            light_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            page.locator("#themeSelect").select_option("dark")
            dark_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
            assert light_bg != dark_bg, f"Theme toggle had no visual effect: light={light_bg}, dark={dark_bg}"

            # Close fullscreen Preferences via Done (#closeSettingsBtn) before tapping stage Listen button
            close_preferences(page)
            assert page.locator("#pianoSvg .piano-key").count() == 29  # Full range C3..E5 = 29 keys

            # Test Raw Audio toggle while live mic is running (restarts mic stream cleanly!)
            page.locator("#toggleAudioBtn").tap()
            ok, _ = wait_for_condition(
                lambda: page.locator("#statusBadgeText").text_content().strip() == "Listening (Mic)",
                timeout_sec=3.0,
            )
            assert ok
            open_preferences(page)
            page.locator("#rawAudioChk").uncheck()
            ok_dsp, _ = wait_for_condition(
                lambda: "Browser DSP" in page.locator("#audioTelemetryReadout").text_content(),
                timeout_sec=3.0,
            )
            assert ok_dsp, f"Toggling Raw Audio OFF did not update telemetry: {page.locator('#audioTelemetryReadout').text_content()}"
            close_preferences(page)
            page.locator("#toggleAudioBtn").tap()  # Stop mic

            # Reset to Step 1 (C) and verify Voicing segmented control on 3-note triad (Root -> 1st -> 2nd)
            page.locator("#resetSeqBtn").tap()
            assert page.locator("#targetChordName").text_content().strip() == "C"

            triad_btns = page.evaluate("""() => [...document.querySelectorAll('#voicingSegmented .voicing-btn')].map(b => ({
                inv: Number(b.dataset.inversion),
                hidden: b.classList.contains('hidden'),
                active: b.classList.contains('is-active'),
                pressed: b.getAttribute('aria-pressed'),
            }))""")
            assert [b["inv"] for b in triad_btns if not b["hidden"]] == [0, 1, 2], (
                f"3-note triad C must show Root/1st/2nd and hide 3rd inv: {triad_btns}"
            )
            assert triad_btns[3]["hidden"], "3rd inv button must be hidden on 3-note triad"
            assert triad_btns[0]["active"] and triad_btns[0]["pressed"] == "true"

            root_midis = get_target_piano_midis(page)
            root_hint = page.locator("#voicingNotesHint").text_content().strip()
            assert root_midis == [60, 64, 67] and root_hint == "C4 – E4 – G4", (
                f"Unexpected C Root voicing: midis={root_midis}, hint='{root_hint}'"
            )

            # Direct switch: Root -> 1st inv -> 2nd inv updates highlighted piano keys & voicing notes
            page.locator('#voicingSegmented .voicing-btn[data-inversion="1"]').tap()
            assert page.locator('#voicingSegmented .voicing-btn[data-inversion="1"]').get_attribute("aria-pressed") == "true"
            assert page.locator('#voicingSegmented .voicing-btn[data-inversion="0"]').get_attribute("aria-pressed") == "false"
            inv1_midis = get_target_piano_midis(page)
            inv1_hint = page.locator("#voicingNotesHint").text_content().strip()
            assert inv1_midis == [64, 67, 72] and inv1_hint == "E4 – G4 – C5", (
                f"1st inv did not update C voicing keys/hint: midis={inv1_midis}, hint='{inv1_hint}'"
            )

            page.locator('#voicingSegmented .voicing-btn[data-inversion="2"]').tap()
            assert page.locator('#voicingSegmented .voicing-btn[data-inversion="2"]').get_attribute("aria-pressed") == "true"
            inv2_midis = get_target_piano_midis(page)
            inv2_hint = page.locator("#voicingNotesHint").text_content().strip()
            assert inv2_midis == [67, 72, 76] and inv2_hint == "G4 – C5 – E5", (
                f"2nd inv did not update C voicing keys/hint: midis={inv2_midis}, hint='{inv2_hint}'"
            )
            page.locator("#hearTargetBtn").tap()

            # Step navigation: skip chord to G/B and verify Bass B badge
            page.locator("#skipChordBtn").tap()
            assert page.locator("#targetChordName").text_content().strip() == "G/B"
            notes_text = page.locator("#targetNotesRow").text_content()
            assert "Bass" in notes_text and "B" in notes_text, f"Expected Bass B pill, got {notes_text}"

            # Verify 4-note chords (Dm7 & Cmaj7 in jazz-c) reveal 3rd inv and update highlighted piano keys!
            page.locator("#presetSelect").select_option("jazz-c")
            assert page.locator("#targetChordName").text_content().strip() == "Dm7"
            inv3_btn = page.locator('#voicingSegmented .voicing-btn[data-inversion="3"]')
            assert not inv3_btn.evaluate("e => e.classList.contains('hidden')"), (
                "3rd inv button must be visible on 4-note chord Dm7"
            )
            dm7_before = get_target_piano_midis(page)
            inv3_btn.tap()
            assert inv3_btn.get_attribute("aria-pressed") == "true"
            dm7_inv3 = get_target_piano_midis(page)
            assert len(dm7_inv3) == 4 and dm7_inv3 != dm7_before, (
                f"Dm7 3rd inv did not update 4 piano keys: before={dm7_before}, inv3={dm7_inv3}"
            )
            page.locator("#hearTargetBtn").tap()

            # Advance to Cmaj7 (skip G7 -> Cmaj7) and verify 3rd inv remains visible on Cmaj7
            page.locator("#skipChordBtn").tap()
            page.locator("#skipChordBtn").tap()
            assert page.locator("#targetChordName").text_content().strip() == "Cmaj7"
            assert not inv3_btn.evaluate("e => e.classList.contains('hidden')"), (
                "3rd inv button must be visible on 4-note chord Cmaj7"
            )

            # Switching back to a 3-note triad (Pop C) re-hides 3rd inv and clamps active inversion cleanly
            page.locator("#presetSelect").select_option("pop-c")
            assert page.locator("#targetChordName").text_content().strip() == "C"
            assert inv3_btn.evaluate("e => e.classList.contains('hidden')"), (
                "3rd inv button should hide again on 3-note triad C"
            )
            assert page.locator('#voicingSegmented .voicing-btn[data-inversion="0"]').get_attribute("aria-pressed") == "true"

            # Verify preferences survive reload (including relocated #pianoRangeSelect!)
            page.reload(wait_until="networkidle")
            assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Broken"
            assert page.locator("#pianoSvg .piano-key").count() == 29
            open_preferences(page)
            assert page.locator("#pianoProfileSelect").input_value() == "clp845"
            assert page.locator("#playStyleSelect").input_value() == "free"
            assert page.locator("#holdTimeReadout").text_content().strip() == "500 ms"
            assert page.locator("#micGainReadout").text_content().strip() == "2.75×"
            assert page.locator("#a4Readout").text_content().strip() == "442 Hz"
            assert not page.locator("#rawAudioChk").is_checked()
            assert page.locator("#themeSelect").input_value() == "dark"
            assert page.locator("#pianoRangeSelect").input_value() == "full"
            close_preferences(page)

            assert_clean_monitors(mon, "options-and-custom")
        finally:
            browser.close()

    # =========================================================================
    # TEST 9: file:// Local-URI Error Banner & Zero Unhandled Exceptions
    # =========================================================================
    def test_file_uri_error_banner(self):
        file_url = (APP_DIR / "index.html").as_uri()
        browser = self.playwright.chromium.launch(headless=True)
        try:
            ctx = mobile_context(browser, {"width": 390, "height": 844})
            page = ctx.new_page()
            console_errors = []
            page_errors = []
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            page.goto(file_url, wait_until="load")
            page.wait_for_timeout(200)

            assert page.locator("#targetChordName").text_content().strip() == "C", "Page failed to init under file://"
            page.locator("#toggleAudioBtn").tap()

            ok, _ = wait_for_condition(
                lambda: not page.locator("#micAlertBanner").evaluate("e => e.classList.contains('hidden')"),
                timeout_sec=3.0,
            )
            assert ok, "Local file:// URI did not display #micAlertBanner on Listen"

            title = page.locator("#micAlertTitle").text_content().strip()
            body = page.locator("#micAlertBody").text_content().strip()
            assert "file:" in title.lower(), f"Expected file: local-URI explanation in title, got: {title}"
            assert "https" in body.lower() or "github pages" in body.lower(), f"Expected HTTPS/GitHub Pages guidance, got: {body}"
            assert "iframe" not in (title + body).lower(), f"Should NOT blame embedded iframe on file://: {title} | {body}"

            page.locator("#switchSynthFromAlert").tap()
            page.wait_for_timeout(150)
            assert page.locator("#micAlertBanner").evaluate("e => e.classList.contains('hidden')")
            assert page.locator("#statusBadgeText").text_content().strip() == "Listening (Synth)"

            assert not page_errors, f"Uncaught pageerrors under file://: {page_errors}"
            assert not console_errors, f"Console errors under file://: {console_errors}"
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
