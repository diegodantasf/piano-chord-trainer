# Piano Chords — Sequence Trainer

Real-time polyphonic piano chord progression trainer built as a zero-dependency Chrome Mobile PWA for GitHub Pages.

## Live App
`https://diegodantasf.github.io/piano-chord-trainer/`

## Features
- **Mic Input Bandpass & Hardened Noise Gate:** 4th-order Butterworth `52–3000 Hz` Web Audio bandpass filter rejects sub-50 Hz cabinet/pedal thumps and >4.5 kHz hammer clicks/hiss before FFT analysis, paired with full-range global + local spectral prominence gating (`crestDb >= 17.5 dB`, `localCrestDb >= 15.0 dB`, `maxDb >= -88 dB`) to reject both white and `1/f` pink/HVAC room noise.
- **Anti-Flicker Chord Confirmation (`T = 220 ms`):** Schmitt-trigger confirmation window (`0.50` entry / `0.42` sustain hysteresis + `80 ms` live beat-node grace) gates the chord readout, status pill, hold progress bar, target note pills, and piano keyboard highlights so brief transients, stray single notes, and `< 220 ms` blips never flicker while preserving zero added step-advance latency.
- **Piano Model Optimization (`Default Piano` & `Yamaha CLP-845`):** Calibrated parabolic FFT peak picking and MIDI-level overtone/VRM attenuation tuned for Yamaha Clavinova CLP-845 (CFX/Bösendorfer harmonics, VRM sympathetic resonance, deep bass response, and A4=440Hz precision).
- **Play Style Selector (`Block Chords` & `Broken / Any Timing`):** Unnormalized per-pitch-class onset-synchrony verification enforces simultaneous block chords by default (with clear guidance when chords are rolled/arpeggiated) or allows any timing on demand.
- **Full Chord & Slash Support:** Recognizes major, minor, 7th, maj7, m7, dim, dim7, m7b5, aug, sus2, sus4, add9, 6, m6, power chords, and slash chords (with bass-note enforcement) in any octave or inversion.
- **Streamlined Chrome Mobile PWA:** Above-the-fold portrait and piano-stand landscape layouts, unified virtual piano + chord voicing guide (`Root`, `1st Inv`, `2nd Inv`, `3rd Inv` + `Hear`), prominent music-stand coaching banner, fullscreen Preferences modal with live calibration level meter, dark/light studio themes, zero external CDN/font dependencies, Screen Wake Lock, Mic Gain Boost (`0.5×–6.0×`), Raw Musical Audio toggle, and built-in Test Piano mode with multi-touch keyboard.

## Repository Structure

```text
piano-chord-trainer/
├── index.html                        # PWA entry point (strictly relative ./ paths)
├── manifest.webmanifest              # Web App Manifest (scope "./", icon ./assets/icon.svg)
├── sw.js                             # Service Worker (network-first + offline precache v5)
├── .nojekyll                         # Static GitHub Pages marker
├── .gitignore
├── README.md
├── assets/
│   └── icon.svg                      # Maskable PWA app icon
├── styles/
│   ├── tokens.css                    # Design tokens (dark & light studio palettes, spacing, radii, typography)
│   ├── primitives.css                # 9 composable ds-* UI primitives
│   └── app.css                       # Practice stage, piano voicing guide, coaching banner & fullscreen Preferences
├── src/
│   ├── theory.js                     # Music theory tables, chord parser, presets & voicings (ChordTheory)
│   ├── dsp.js                        # Pure DSP pipeline stages, onset synchrony & ChordStabilityGate (ChordDSP)
│   ├── audio-engine.js               # Web Audio mic bandpass chain, synth, metronome & Wake Lock (AudioEngine)
│   ├── session.js                    # Zero-DOM progression state machine & completion stats (PracticeSession)
│   ├── views.js                      # Multi-touch SVG piano keyboard with inclusive color+shape keys (PianoKeyboardView)
│   ├── stage-view.js                 # Practice stage DOM view, voicing selector & coaching banner (StageView)
│   └── app.js                        # Thin UI coordinator, fullscreen Preferences modal & rAF loop (ChordTrainerApp)
└── tests/
    ├── unit/                         # Fast pure-JS unit tests (node:test)
    │   ├── theory.test.mjs           # ChordTheory parsing, presets, slash chords & voicings
    │   ├── dsp.test.mjs              # ChordDSP filter spec, crest gate, harmonics, chroma, scoring & onsets
    │   ├── stability-gate.test.mjs   # ChordStabilityGate T=220ms hysteresis, glitch grace & sticky behavior
    │   └── session.test.mjs          # PracticeSession progression, Block vs Broken, reattack & misplays
    ├── pipeline/                     # Stage-by-stage real-piano DSP golden suite (node:test)
    │   ├── harness.mjs               # Shared WAV reader, RBJ biquads, Blackman FFT & golden verifier
    │   ├── stage0_raw.test.mjs       # Stage 0: Raw PCM RMS, band energies & spectral peaks
    │   ├── stage1_bandpass.test.mjs  # Stage 1: 4th-order Butterworth 52–3000 Hz bandpass transfer & attenuation
    │   ├── stage2_fft_peaks.test.mjs # Stage 2: 16384-pt Blackman FFT, crest noise gate & parabolic peaks
    │   ├── stage3_harmonic_clean.test.mjs # Stage 3: MIDI overtone & VRM sympathetic resonance attenuation
    │   ├── stage4_chroma_bass.test.mjs    # Stage 4: Octave folding, 12-bin chroma separation & bass MIDI
    │   ├── stage5_chord_score.test.mjs    # Stage 5: Template scoring top-3 candidates, margin & slash match
    │   ├── stage6_temporal.test.mjs  # Stage 6: 60fps onset synchrony, T=220ms confirm & anti-flicker
    │   ├── build_samples.py          # Deterministic builder for real acoustic piano WAV clips
    │   ├── samples/                  # 8 real-piano composite WAV clips, manifest.json & SOURCES.md
    │   └── goldens/                  # Locked stage0_raw.json .. stage6_temporal.json references
    └── e2e/                          # Chromium Mobile E2E suite (Python unittest + Playwright)
        ├── helpers.py                # Subpath HTTP server (/piano-chord-trainer/), mobile context & monitors
        ├── generate_fixtures.py      # Deterministic synthetic fake-mic WAV fixture generator
        ├── test_subpath_pwa.py       # Subpath asset loading, sw.js v5 precache, zero external net & zero Spectrum
        ├── test_mobile_layout_ui.py  # 360×780, 390×844 & 844×390 layouts, touch targets & QA screenshots
        ├── test_mic_recognition.py   # Fake-mic C→G→Am→F, wrong→right, slash G/B & Mic Gain Boost
        ├── test_synth_keyboard.py    # Test Piano multi-touch SVG keyboard & synth pads
        ├── test_preferences_state.py # Fullscreen Preferences, voicings, custom progressions, persistence & file://
        ├── test_clp845_profile.py    # Yamaha CLP-845 CFX+VRM profile & reload persistence
        ├── test_play_style_block.py  # Block Chords arpeggio rejection vs Broken / Any Timing acceptance
        ├── test_anti_flicker_filter.py # Sticky anti-flicker, 52–3000 Hz bandpass & < T brief-burst rejection
        ├── fixtures/                 # 9 deterministic fake-mic WAV fixtures
        └── screenshots/              # 6 verified mobile QA screenshots (portrait/landscape, dark/light, Preferences)
```

## Architecture
Classic relative `<script defer>` modules and modular design-system stylesheets work out of the box over GitHub Pages subpaths (`/piano-chord-trainer/`), offline via `sw.js` (`piano-chord-trainer-v5`), and locally via `file://` — with zero build step and zero external dependencies.

## Testing & Verification

Run all checks from the repository root (`piano-chord-trainer/`):

```bash
# 1. JavaScript syntax check
node --check src/*.js sw.js

# 2. Pure-JS unit tests (ChordTheory, ChordDSP, ChordStabilityGate, PracticeSession)
node --test tests/unit/*.test.mjs

# 3. Stage-by-stage real-piano audio pipeline tests & locked goldens (Stages 0–6)
node --test tests/pipeline/*.test.mjs

# 4. Chromium Mobile E2E tests (13 tests across 8 unittest modules; requires Playwright + Chromium)
python3 -m unittest discover -s tests/e2e -v
```

### Regenerating Test Audio Assets (Optional)
- Synthetic E2E fake-mic fixtures: `python3 tests/e2e/generate_fixtures.py`
- Real acoustic piano pipeline samples (Salamander Yamaha C5 + UIowa Steinway Model B; see [`tests/pipeline/samples/SOURCES.md`](tests/pipeline/samples/SOURCES.md)): `python3 tests/pipeline/build_samples.py`
- Refreshing locked DSP stage goldens after intentional DSP tuning: `UPDATE_GOLDENS=1 node --test tests/pipeline/*.test.mjs`
