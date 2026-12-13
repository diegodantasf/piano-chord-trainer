"""Test 2: Mobile Viewports, Above-the-Fold UI Audit, Touch Targets & Visual QA Screenshots."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from helpers import (
    E2ETestCase,
    SCREENSHOTS_DIR,
    assert_clean_monitors,
    attach_strict_monitors,
    close_preferences,
    mobile_context,
    open_preferences,
)


class TestMobileLayoutUI(E2ETestCase):
    def test_mobile_viewports_and_layout(self):
        SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)
        viewports = [
            ("portrait_360x780", {"width": 360, "height": 780}),
            ("portrait_390x844", {"width": 390, "height": 844}),
            ("landscape_844x390", {"width": 844, "height": 390}),
        ]
        browser = self.playwright.chromium.launch(headless=True)
        try:
            for name, vp in viewports:
                ctx = mobile_context(browser, vp, color_scheme="dark")
                page = ctx.new_page()
                mon = attach_strict_monitors(page, self.origin)
                page.goto(self.base_url, wait_until="networkidle")
                page.wait_for_timeout(180)

                metrics = page.evaluate("""() => {
                    const vw = window.innerWidth;
                    const vh = window.innerHeight;
                    const docOverflow = document.documentElement.scrollWidth - vw;
                    const bodyOverflow = document.body.scrollWidth - vw;
                    const headerRect = document.querySelector('header').getBoundingClientRect();
                    const titleEl = document.querySelector('.brand-title');
                    const titleRect = titleEl.getBoundingClientRect();
                    const foldIds = [
                        'targetChordName', 'detectedChordName', 'toggleAudioBtn',
                        'coachingBanner', 'feedbackHint', 'voicingSegmented', 'hearTargetBtn', 'pianoSvg'
                    ];
                    const fold = {};
                    for (const id of foldIds) {
                        const r = document.getElementById(id).getBoundingClientRect();
                        fold[id] = {
                            top: Math.round(r.top * 10) / 10,
                            bottom: Math.round(r.bottom * 10) / 10,
                            left: Math.round(r.left * 10) / 10,
                            right: Math.round(r.right * 10) / 10,
                        };
                    }
                    const visibleControlIds = [
                        'presetSelect', 'quickSetupBtn', 'toggleAudioBtn', 'settingsToggleBtn',
                        'resetSeqBtn', 'skipChordBtn', 'hearTargetBtn'
                    ];
                    const controls = {};
                    for (const id of visibleControlIds) {
                        const el = document.getElementById(id);
                        const r = el.getBoundingClientRect();
                        const cs = getComputedStyle(el);
                        controls[id] = {
                            w: Math.round(r.width * 10) / 10,
                            h: Math.round(r.height * 10) / 10,
                            fontSize: parseFloat(cs.fontSize),
                            rightOverflow: Math.round((r.right - vw) * 10) / 10,
                        };
                    }
                    const voicingBtns = [...document.querySelectorAll('#voicingSegmented .voicing-btn:not(.hidden)')].map(btn => {
                        const r = btn.getBoundingClientRect();
                        return {
                            inv: btn.dataset.inversion,
                            text: btn.textContent.trim(),
                            w: Math.round(r.width * 10) / 10,
                            h: Math.round(r.height * 10) / 10,
                            truncated: btn.scrollWidth > btn.clientWidth + 1,
                            rightOverflow: Math.round((r.right - vw) * 10) / 10,
                        };
                    });
                    const stageKb = document.querySelector('.stage-keyboard');
                    const stageKbRect = stageKb.getBoundingClientRect();
                    const stageBottom = Math.round(document.querySelector('.practice-stage').getBoundingClientRect().bottom * 10) / 10;
                    const feedbackEl = document.getElementById('feedbackHint');
                    const feedbackCs = getComputedStyle(feedbackEl);
                    const coachingBanner = document.getElementById('coachingBanner');
                    const coachingRect = coachingBanner.getBoundingClientRect();
                    const playHead = document.querySelector('.hero-target .hero-eyebrow');
                    const heardHead = document.querySelector('.hero-detector .hero-eyebrow');
                    const firstStep = document.querySelector('#sequenceRail .step-card').getBoundingClientRect();
                    const pianoSvgCs = getComputedStyle(document.getElementById('pianoSvg'));
                    const whiteKeyRects = [...document.querySelectorAll('#pianoSvg .piano-key rect')]
                        .filter(r => parseFloat(r.getAttribute('height')) > 120)
                        .map(r => r.getBoundingClientRect().width);
                    return {
                        vw, vh,
                        docScrollWidth: document.documentElement.scrollWidth,
                        docOverflow,
                        bodyOverflow,
                        spectrumDomCount: document.querySelectorAll('#chromaCanvas, #chromaBody, #chromaToggleBtn, .chroma-card').length,
                        theme: document.documentElement.getAttribute('data-theme'),
                        bodyBg: getComputedStyle(document.body).backgroundColor,
                        headerHeight: Math.round(headerRect.height),
                        titleText: titleEl.textContent.trim(),
                        titleTruncated: titleEl.scrollWidth > titleEl.clientWidth + 1,
                        titleWidth: Math.round(titleRect.width),
                        feedbackFontSize: parseFloat(feedbackCs.fontSize),
                        feedbackWhiteSpace: feedbackCs.whiteSpace,
                        feedbackTextOverflow: feedbackCs.textOverflow,
                        feedbackTruncated: feedbackEl.scrollWidth > feedbackEl.clientWidth + 2,
                        feedbackText: feedbackEl.textContent.trim(),
                        coachState: coachingBanner.getAttribute('data-coach-state'),
                        coachingHeight: Math.round(coachingRect.height * 10) / 10,
                        eyebrowDeltaY: Math.round(Math.abs(playHead.getBoundingClientRect().top - heardHead.getBoundingClientRect().top) * 10) / 10,
                        stageBottom,
                        voicingInsideStageKb: Boolean(stageKb.querySelector('#voicingSegmented') && stageKb.querySelector('#hearTargetBtn')),
                        stageKbLeft: Math.round(stageKbRect.left * 10) / 10,
                        stageKbRight: Math.round(stageKbRect.right * 10) / 10,
                        voicingBtns,
                        fold,
                        controls,
                        stepCardHeight: Math.round(firstStep.height),
                        pianoTouchAction: pianoSvgCs.touchAction,
                        minWhiteKeyPx: whiteKeyRects.length ? Math.round(Math.min(...whiteKeyRects) * 10) / 10 : 0,
                    };
                }""")

                assert metrics["spectrumDomCount"] == 0, f"{name}: Spectrum elements still in DOM ({metrics['spectrumDomCount']})"
                assert metrics["theme"] == "dark", f"{name}: auto theme should resolve dark, got {metrics['theme']}"
                assert metrics["docOverflow"] <= 0, (
                    f"{name}: horizontal document overflow {metrics['docOverflow']}px "
                    f"(scrollWidth={metrics['docScrollWidth']} > innerWidth={metrics['vw']})"
                )
                assert metrics["bodyOverflow"] <= 0, f"{name}: horizontal body overflow {metrics['bodyOverflow']}px"
                assert not metrics["titleTruncated"], f"{name}: .brand-title truncated ('{metrics['titleText']}')"
                assert metrics["eyebrowDeltaY"] <= 3.0, f"{name}: PLAY vs HEARD eyebrows vertically misaligned by {metrics['eyebrowDeltaY']}px"

                # Prominent Coaching Hint Banner checks (>= 15px, zero truncation/ellipsis)
                assert metrics["feedbackFontSize"] >= 15.0, (
                    f"{name}: #feedbackHint font-size {metrics['feedbackFontSize']}px < 15px"
                )
                assert not metrics["feedbackTruncated"], f"{name}: #feedbackHint truncated ('{metrics['feedbackText']}')"
                assert metrics["feedbackWhiteSpace"] != "nowrap", f"{name}: #feedbackHint must wrap cleanly (got white-space: nowrap)"
                assert metrics["feedbackTextOverflow"] != "ellipsis", f"{name}: #feedbackHint must not ellipsis-clip text"
                assert metrics["coachState"] == "ready", f"{name}: #coachingBanner expected data-coach-state='ready', got {metrics['coachState']}"
                assert metrics["coachingHeight"] >= 44.0, f"{name}: #coachingBanner height {metrics['coachingHeight']}px < 44px"

                # Unified Voicing + Piano physical attachment & proximity checks (including landscape 844x390!)
                assert metrics["voicingInsideStageKb"], f"{name}: #voicingSegmented and #hearTargetBtn must live inside .stage-keyboard"
                voicing_gap = metrics["fold"]["pianoSvg"]["top"] - metrics["fold"]["voicingSegmented"]["bottom"]
                assert -2.0 <= voicing_gap <= 28.0, (
                    f"{name}: #voicingSegmented should sit directly above #pianoSvg (gap={voicing_gap:.1f}px)"
                )
                assert metrics["fold"]["voicingSegmented"]["left"] >= metrics["stageKbLeft"] - 2.0, (
                    f"{name}: #voicingSegmented detached left of .stage-keyboard"
                )
                assert metrics["fold"]["hearTargetBtn"]["right"] <= metrics["stageKbRight"] + 2.0, (
                    f"{name}: #hearTargetBtn overflows .stage-keyboard right edge"
                )
                assert len(metrics["voicingBtns"]) == 3, f"{name}: expected 3 visible voicing buttons on triad C, got {metrics['voicingBtns']}"
                for vb in metrics["voicingBtns"]:
                    assert vb["h"] >= 43.5, f"{name}: voicing button '{vb['text']}' height {vb['h']}px < 44px"
                    assert not vb["truncated"], f"{name}: voicing button '{vb['text']}' text truncated"
                    assert vb["rightOverflow"] <= 1.0, f"{name}: voicing button '{vb['text']}' overflows right edge (+{vb['rightOverflow']}px)"

                # Above-the-fold framing check on all 3 viewports!
                assert metrics["stageBottom"] <= metrics["vh"] + 2.0, (
                    f"{name}: .practice-stage bottom pushed below fold ({metrics['stageBottom']}px > vh={metrics['vh']}px)"
                )
                for fid, fr in metrics["fold"].items():
                    assert fr["top"] >= -1.0, f"{name}: #{fid} clipped above viewport top ({fr['top']}px)"
                    assert fr["bottom"] <= metrics["vh"] + 2.0, (
                        f"{name}: #{fid} pushed below the fold! bottom={fr['bottom']}px > vh={metrics['vh']}px"
                    )

                # Check always-visible touch targets (>= 44px) and right-edge bounds
                small_controls = []
                clipped_controls = []
                for cid, info in metrics["controls"].items():
                    if info["h"] < 43.5:
                        small_controls.append(f"{cid}={info['h']}px")
                    if info["rightOverflow"] > 1.0:
                        clipped_controls.append(f"{cid}(+{info['rightOverflow']}px)")
                assert not small_controls, f"{name}: visible controls shorter than 44px: {small_controls}"
                assert not clipped_controls, f"{name}: visible controls overflow right edge: {clipped_controls}"
                assert metrics["stepCardHeight"] >= 44, f"{name}: step card height {metrics['stepCardHeight']}px < 44px"
                assert metrics["pianoTouchAction"] == "none", f"{name}: #pianoSvg touch-action should be 'none', got {metrics['pianoTouchAction']}"

                if vp["width"] <= 480:
                    fs = metrics["controls"]["presetSelect"]["fontSize"]
                    assert fs >= 16.0, f"{name}: presetSelect font-size {fs}px < 16px"

                # Capture default dark screenshots for Visual QA
                if name == "portrait_360x780":
                    page.screenshot(path=str(SCREENSHOTS_DIR / "portrait_360_dark.png"), full_page=False)
                elif name == "landscape_844x390":
                    page.screenshot(path=str(SCREENSHOTS_DIR / "landscape_844_dark.png"), full_page=False)

                # Open Fullscreen Preferences modal via #quickSetupBtn and audit fullscreen geometry & controls
                open_preferences(page, via_quick_pill=True)
                drawer_metrics = page.evaluate("""() => {
                    const vw = window.innerWidth;
                    const vh = window.innerHeight;
                    const panel = document.getElementById('settingsPanel');
                    const panelRect = panel.getBoundingClientRect();
                    const panelCs = getComputedStyle(panel);
                    const closeBtn = document.getElementById('closeSettingsBtn');
                    const closeRect = closeBtn.getBoundingClientRect();
                    const titleEl = document.getElementById('preferencesTitle');
                    const levelTrack = panel.querySelector('.level-track');
                    const levelTrackRect = levelTrack ? levelTrack.getBoundingClientRect() : null;
                    const drawerIds = [
                        'closeSettingsBtn', 'modeMicBtn', 'modeSynthBtn', 'pianoProfileSelect', 'playStyleSelect',
                        'customSeqInput', 'loadCustomSeqBtn', 'metroToggleBtn', 'bpmSelect',
                        'micDeviceSelect', 'pianoRangeSelect', 'strictnessSelect', 'themeSelect'
                    ];
                    const controls = {};
                    for (const id of drawerIds) {
                        const el = document.getElementById(id);
                        const r = el.getBoundingClientRect();
                        const cs = getComputedStyle(el);
                        controls[id] = {
                            w: Math.round(r.width * 10) / 10,
                            h: Math.round(r.height * 10) / 10,
                            fontSize: parseFloat(cs.fontSize),
                            rightOverflow: Math.round((r.right - vw) * 10) / 10,
                        };
                    }
                    const loopTop = document.getElementById('loopToggle').closest('label').getBoundingClientRect().top;
                    const bpmTop = document.getElementById('bpmSelect').getBoundingClientRect().top;
                    return {
                        vw, vh,
                        overflow: document.documentElement.scrollWidth - vw,
                        bodyModalOpen: document.body.classList.contains('modal-open'),
                        appShellAriaHidden: document.getElementById('appShell').getAttribute('aria-hidden'),
                        panelPos: panelCs.position,
                        panelRole: panel.getAttribute('role'),
                        panelAriaModal: panel.getAttribute('aria-modal'),
                        panelRect: {
                            top: Math.round(panelRect.top * 10) / 10,
                            left: Math.round(panelRect.left * 10) / 10,
                            width: Math.round(panelRect.width * 10) / 10,
                            height: Math.round(panelRect.height * 10) / 10,
                        },
                        prefsTitle: titleEl ? titleEl.textContent.trim() : '',
                        closeText: closeBtn.textContent.trim(),
                        closeTop: Math.round(closeRect.top * 10) / 10,
                        closeBottom: Math.round(closeRect.bottom * 10) / 10,
                        pianoRangeInPanel: Boolean(panel.querySelector('#pianoRangeSelect')),
                        levelMeterInPanel: Boolean(
                            panel.querySelector('#rmsReadout') &&
                            panel.querySelector('#levelMeterFill') &&
                            panel.querySelector('#levelGateMarker')
                        ),
                        levelTrackW: levelTrackRect ? Math.round(levelTrackRect.width * 10) / 10 : 0,
                        levelTrackH: levelTrackRect ? Math.round(levelTrackRect.height * 10) / 10 : 0,
                        rmsVisible: document.getElementById('rmsReadout').offsetParent !== null,
                        controls,
                        rhythmRowDeltaY: Math.round(Math.abs(loopTop - bpmTop) * 10) / 10,
                        micGainVisible: document.getElementById('micGainRange').offsetParent !== null,
                        rawAudioVisible: document.getElementById('rawAudioChk').offsetParent !== null,
                    };
                }""")
                assert drawer_metrics["overflow"] <= 0, f"{name}: overflow when Preferences modal open: {drawer_metrics['overflow']}px"
                assert drawer_metrics["panelPos"] == "fixed", (
                    f"{name}: #settingsPanel must use position: fixed for fullscreen modal, got {drawer_metrics['panelPos']}"
                )
                assert drawer_metrics["panelRole"] == "dialog" and drawer_metrics["panelAriaModal"] == "true", (
                    f"{name}: #settingsPanel missing dialog/aria-modal attributes"
                )
                pr = drawer_metrics["panelRect"]
                assert pr["top"] <= 1.0 and pr["left"] <= 1.0, f"{name}: fullscreen modal not anchored at (0,0): {pr}"
                assert pr["width"] >= drawer_metrics["vw"] - 1.0 and pr["height"] >= drawer_metrics["vh"] - 1.0, (
                    f"{name}: #settingsPanel not fullscreen ({pr['width']}x{pr['height']} vs {drawer_metrics['vw']}x{drawer_metrics['vh']})"
                )
                assert drawer_metrics["bodyModalOpen"], f"{name}: body.modal-open scroll lock missing while Preferences open"
                assert drawer_metrics["appShellAriaHidden"] == "true", f"{name}: #appShell missing aria-hidden='true' while modal open"
                assert drawer_metrics["prefsTitle"] == "Preferences", f"{name}: unexpected modal title '{drawer_metrics['prefsTitle']}'"
                assert drawer_metrics["closeText"] == "Done", f"{name}: expected Done close button, got '{drawer_metrics['closeText']}'"
                assert drawer_metrics["closeTop"] >= 0 and drawer_metrics["closeBottom"] <= 90, (
                    f"{name}: #closeSettingsBtn not in sticky top header (top={drawer_metrics['closeTop']}, bottom={drawer_metrics['closeBottom']})"
                )
                assert drawer_metrics["pianoRangeInPanel"], f"{name}: #pianoRangeSelect must live inside fullscreen Preferences"
                assert drawer_metrics["levelMeterInPanel"] and drawer_metrics["rmsVisible"], (
                    f"{name}: live Input Level meter must live and be visible inside fullscreen Preferences"
                )
                assert drawer_metrics["levelTrackW"] >= 100 and drawer_metrics["levelTrackH"] >= 4, (
                    f"{name}: Input Level meter track too small ({drawer_metrics['levelTrackW']}x{drawer_metrics['levelTrackH']}px)"
                )
                assert drawer_metrics["rhythmRowDeltaY"] <= 6.0, (
                    f"{name}: Rhythm tools (Loop/Metronome/BPM) wrapped to multiple rows (deltaY={drawer_metrics['rhythmRowDeltaY']}px)"
                )
                assert drawer_metrics["micGainVisible"], f"{name}: #micGainRange not visible in Preferences"
                assert drawer_metrics["rawAudioVisible"], f"{name}: #rawAudioChk not visible in Preferences"

                small_drawer = [f"{cid}={i['h']}px" for cid, i in drawer_metrics["controls"].items() if i["h"] < 43.5]
                clipped_drawer = [f"{cid}(+{i['rightOverflow']}px)" for cid, i in drawer_metrics["controls"].items() if i["rightOverflow"] > 1.0]
                assert not small_drawer, f"{name}: Preferences controls shorter than 44px: {small_drawer}"
                assert not clipped_drawer, f"{name}: Preferences controls overflow right edge: {clipped_drawer}"

                if vp["width"] <= 480:
                    for fid in (
                        "pianoProfileSelect",
                        "playStyleSelect",
                        "customSeqInput",
                        "bpmSelect",
                        "micDeviceSelect",
                        "pianoRangeSelect",
                        "strictnessSelect",
                        "themeSelect",
                    ):
                        fs = drawer_metrics["controls"][fid]["fontSize"]
                        assert fs >= 16.0, f"{name}: Preferences {fid} font-size {fs}px < 16px (triggers mobile zoom)"

                # Capture fullscreen Preferences dark screenshot on 360x780
                if name == "portrait_360x780":
                    page.evaluate("""() => {
                        if (document.activeElement) document.activeElement.blur();
                        const body = document.getElementById('prefsBody');
                        if (body) body.scrollTop = 0;
                    }""")
                    page.wait_for_timeout(80)
                    page.screenshot(path=str(SCREENSHOTS_DIR / "portrait_360_prefs_dark.png"), full_page=False)

                # Verify Escape key closes fullscreen Preferences cleanly & unlocks body scroll
                close_preferences(page, via_escape=True)
                assert not page.evaluate("() => document.body.classList.contains('modal-open')"), (
                    f"{name}: body.modal-open remained set after Escape close"
                )
                assert page.evaluate("() => document.getElementById('appShell').getAttribute('aria-hidden')") is None, (
                    f"{name}: #appShell aria-hidden not cleared after Escape close"
                )

                # Reopen via #settingsToggleBtn & verify Quick Setup summary pill updates live
                open_preferences(page)
                page.locator("#pianoProfileSelect").select_option("clp845")
                page.locator("#playStyleSelect").select_option("free")
                assert page.locator("#quickSetupText").text_content().strip() == "CLP-845 · Broken", (
                    f"{name}: quickSetupText did not update: {page.locator('#quickSetupText').text_content()}"
                )

                # Switch to Test Piano mode inside Preferences, close via Done (#closeSettingsBtn), verify pads fit & >= 44px
                page.locator("#modeSynthBtn").tap()
                page.wait_for_timeout(100)
                assert "Synth" in page.locator("#quickSetupText").text_content().strip(), (
                    f"{name}: quickSetupText missing Synth badge: {page.locator('#quickSetupText').text_content()}"
                )
                close_preferences(page)
                synth_metrics = page.evaluate("""() => {
                    const pads = [...document.querySelectorAll('#synthChordPads .synth-pad-btn')];
                    return {
                        overflow: document.documentElement.scrollWidth - window.innerWidth,
                        count: pads.length,
                        minH: pads.length ? Math.min(...pads.map(b => b.getBoundingClientRect().height)) : 0,
                    };
                }""")
                assert synth_metrics["overflow"] <= 0, f"{name}: overflow in Test Piano mode: {synth_metrics['overflow']}px"
                assert synth_metrics["count"] >= 4, f"{name}: expected >=4 synth pads, got {synth_metrics['count']}"
                assert synth_metrics["minH"] >= 43.5, f"{name}: synth pad height {synth_metrics['minH']}px < 44px"

                # Reset to defaults & test Light theme on 360x780 (+ capture portrait_360_prefs_light.png & portrait_360_light.png)
                open_preferences(page)
                page.locator("#modeMicBtn").tap()
                page.locator("#pianoProfileSelect").select_option("default")
                page.locator("#playStyleSelect").select_option("block")
                if name == "portrait_360x780":
                    page.locator("#themeSelect").select_option("light")
                    page.evaluate("""() => {
                        if (document.activeElement) document.activeElement.blur();
                        const body = document.getElementById('prefsBody');
                        if (body) body.scrollTop = 0;
                    }""")
                    page.wait_for_timeout(150)
                    light_prefs_info = page.evaluate("""() => ({
                        theme: document.documentElement.getAttribute('data-theme'),
                        bg: getComputedStyle(document.body).backgroundColor,
                        overflow: document.documentElement.scrollWidth - window.innerWidth,
                    })""")
                    assert light_prefs_info["theme"] == "light", f"Expected data-theme='light' with Preferences open, got {light_prefs_info}"
                    assert light_prefs_info["bg"] != metrics["bodyBg"], (
                        f"Light and dark themes must be visually distinct: dark={metrics['bodyBg']}, light={light_prefs_info['bg']}"
                    )
                    assert light_prefs_info["overflow"] <= 0, f"Light theme Preferences overflow: {light_prefs_info['overflow']}px"
                    page.screenshot(path=str(SCREENSHOTS_DIR / "portrait_360_prefs_light.png"), full_page=False)

                    close_preferences(page)
                    page.evaluate("() => { if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0); }")
                    page.wait_for_timeout(150)
                    light_info = page.evaluate("""() => ({
                        theme: document.documentElement.getAttribute('data-theme'),
                        bg: getComputedStyle(document.body).backgroundColor,
                        overflow: document.documentElement.scrollWidth - window.innerWidth,
                    })""")
                    assert light_info["theme"] == "light", f"Expected data-theme='light', got {light_info}"
                    assert light_info["bg"] != metrics["bodyBg"], (
                        f"Light and dark themes must be visually distinct: dark={metrics['bodyBg']}, light={light_info['bg']}"
                    )
                    assert light_info["overflow"] <= 0, f"Light theme overflow: {light_info['overflow']}px"
                    page.screenshot(path=str(SCREENSHOTS_DIR / "portrait_360_light.png"), full_page=False)

                    # Also verify all 4 voicing buttons on 4-note chord (Dm7) fit at 360px with 0 overflow/truncation
                    page.locator("#presetSelect").select_option("jazz-c")
                    page.wait_for_timeout(100)
                    v4 = page.evaluate("""() => {
                        const vw = window.innerWidth;
                        const btns = [...document.querySelectorAll('#voicingSegmented .voicing-btn:not(.hidden)')].map(b => {
                            const r = b.getBoundingClientRect();
                            return {
                                text: b.textContent.trim(),
                                h: Math.round(r.height * 10) / 10,
                                truncated: b.scrollWidth > b.clientWidth + 1,
                                rightOverflow: Math.round((r.right - vw) * 10) / 10,
                            };
                        });
                        return {
                            target: document.getElementById('targetChordName').textContent.trim(),
                            overflow: document.documentElement.scrollWidth - vw,
                            btns,
                        };
                    }""")
                    assert v4["target"] == "Dm7" and len(v4["btns"]) == 4, f"360px Dm7 should show 4 voicing buttons, got {v4}"
                    assert v4["overflow"] <= 0, f"360px 4-button voicing overflow: {v4['overflow']}px"
                    for b in v4["btns"]:
                        assert b["h"] >= 43.5 and not b["truncated"] and b["rightOverflow"] <= 1.0, (
                            f"360px Dm7 voicing button failed layout: {b}"
                        )
                else:
                    close_preferences(page)

                assert_clean_monitors(mon, name)
                ctx.close()
        finally:
            browser.close()


if __name__ == "__main__":
    unittest.main()
