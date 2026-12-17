# Piano Chords — Sequence Trainer

Real-time polyphonic piano chord progression trainer built as a zero-dependency Chrome Mobile PWA for GitHub Pages.

## Live App
`https://diegodantasf.github.io/piano-chord-trainer/`

## Features
- **Local GPU Server (Default, Auto-Fallback):** Connects by default over LAN `wss://` to the companion `chord-server/` (ByteDance CRNN on CUDA) for high-accuracy 88-key chord, inversion, and slash detection, and seamlessly falls back to the built-in browser Web Audio FFT pipeline whenever the server is offline or you're away from home Wi-Fi.
- **Full 88-Key (`A0–C8`) Mic Bandpass & Spectral Frontend:** 7-stage Web Audio Butterworth bandpass filter (6th-order `48 Hz` HPF + 8th-order `4500 Hz` LPF, Nyquist-clamped) rejects sub-48 Hz cabinet/pedal rumble and >5 kHz hammer clicks/hiss while preserving `C8` (`4186 Hz`). Paired with dual-resolution FFT (`16384-pt` Blackman + fast trailing `2048-pt` `0.84`-scaled Hann `>= 1000 Hz`), 4-band median local crest gating (`crestDb >= 17.5 dB`, `localCrestDb >= 15.5 dB`, `maxDb >= -88 dB`), Railsback/Tukey stretch tracking, and stiff-string inharmonic sub-bass harmonic-comb inference (`A0–E2`, including `85 Hz` smartphone-HPF missing-fundamental recovery) to reject white/pink/HVAC room noise and isolated bass/treble single notes.
- **Anti-Flicker Chord Confirmation (`T = 220 ms`):** Schmitt-trigger confirmation window (`0.50` entry / `0.42` sustain hysteresis, `80 ms` live / `55 ms` candidate beating grace, `0.55×` RMS sustain hysteresis for fast treble decay, and same-strike sustain-tail subset power-chord suppression) gates the chord readout, status pill, hold progress bar, target note pills, and piano keyboard highlights so brief transients, stray single notes, and `< 220 ms` blips never flicker while preserving zero added step-advance latency.
- **Piano Model Optimization (`Default Piano` & `Yamaha CLP-845`):** Calibrated parabolic FFT peak picking and non-cascading MIDI-level overtone/VRM de-emphasis with two-signal right-hand chord-tone protection tuned for both acoustic pianos and Yamaha Clavinova CLP-845 (CFX/Bösendorfer harmonics, VRM sympathetic resonance, deep bass response, wide 5-octave voicings, and A4=440Hz precision).
- **Play Style Selector (`Block Chords` & `Broken / Any Timing`):** Unnormalized per-pitch-class onset-synchrony verification enforces simultaneous block chords by default (with clear guidance when chords are rolled/arpeggiated) or allows any timing on demand.
- **Full 88-Key Chord & Slash Support:** Recognizes major, minor, 7th, maj7, m7, dim, dim7, m7b5, aug, sus2, sus4, add9, 6, m6, power chords, and slash chords (with full-compass bass-note enforcement down to sub-C2) across any octave or inversion, with out-of-range wrong-chord octave folding on the virtual keyboard.
- **Streamlined Chrome Mobile PWA:** Above-the-fold portrait and piano-stand landscape layouts, unified virtual piano + chord voicing guide (`Root`, `1st Inv`, `2nd Inv`, `3rd Inv` + `Hear`), prominent music-stand coaching banner, fullscreen Preferences modal with live calibration level meter, dark/light studio themes, zero external CDN/font dependencies, Screen Wake Lock, Mic Gain Boost (`0.5×–6.0×`), Raw Musical Audio toggle, and built-in Test Piano mode with multi-touch keyboard.

## Repository Structure

```text
piano-chord-trainer/
├── index.html                        # PWA entry point (strictly relative ./ paths)
├── manifest.webmanifest              # Web App Manifest (scope "./", icon ./assets/icon.svg)
├── sw.js                             # Service Worker (network-first + offline precache v6)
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
│   ├── dsp-frontend.js               # Stage 1–2 bandpass spec, dual-res FFT, Railsback & sub-bass comb (ChordDSPFrontend)
│   ├── dsp.js                        # Stages 3–6 harmonic cleaning, chroma/bass, scoring, onsets & gate (ChordDSP)
│   ├── gpu-client.js                 # WebSocket GPU server client + frame adapter (GpuChordClient)
│   ├── audio-engine.js               # Web Audio 7-stage mic bandpass chain, PCM tap, synth & Wake Lock (AudioEngine)
│   ├── session.js                    # Zero-DOM progression state machine, RMS hysteresis & stats (PracticeSession)
│   ├── views.js                      # Multi-touch SVG piano keyboard with inclusive color+shape keys (PianoKeyboardView)
│   ├── stage-view.js                 # Practice stage DOM view, voicing selector & coaching banner (StageView)
│   └── app.js                        # Thin UI coordinator, fullscreen Preferences modal & rAF loop (ChordTrainerApp)
├── chord-server/                     # Local-network FastAPI + WSS CUDA piano chord server & Windows Tray app
└── tests/
    ├── unit/                         # Fast pure-JS unit tests (node:test — 71 tests across 5 modules)
    │   ├── theory.test.mjs           # ChordTheory parsing, presets, slash chords & voicings
    │   ├── dsp-frontend.test.mjs     # ChordDSPFrontend A0–C8 bounds, short FFT, Railsback, sub-bass comb & NaN guards
    │   ├── dsp.test.mjs              # ChordDSP filter spec, crest gate, harmonics, chroma, scoring & onsets
    │   ├── stability-gate.test.mjs   # ChordStabilityGate T=220ms hysteresis, beating grace, subset guard & sticky
    │   └── session.test.mjs          # PracticeSession progression, Block vs Broken, RMS hysteresis, reattack & misplays
    ├── pipeline/                     # Stage-by-stage real-piano DSP golden suite (node:test — 152 tests across 7 modules)
    │   ├── harness.mjs               # Shared WAV reader, RBJ biquads, Blackman FFT & golden verifier
    │   ├── stage0_raw.test.mjs       # Stage 0: Raw PCM RMS, band energies & spectral peaks
    │   ├── stage1_bandpass.test.mjs  # Stage 1: 6th-order 48 Hz HPF + 8th-order 4500 Hz LPF Butterworth transfer
    │   ├── stage2_fft_peaks.test.mjs # Stage 2: Dual-res FFT, 4-band median crest gate, Railsback & sub-bass comb
    │   ├── stage3_harmonic_clean.test.mjs # Stage 3: Non-cascading overtone/VRM de-emphasis & RH tone protection
    │   ├── stage4_chroma_bass.test.mjs    # Stage 4: Register-balanced octave folding, chroma & full-compass bass
    │   ├── stage5_chord_score.test.mjs    # Stage 5: Template scoring top-3 candidates, margin & slash match
    │   ├── stage6_temporal.test.mjs  # Stage 6: 60fps onset synchrony, T=220ms confirm, A0–C8 & adversarial guards
    │   ├── build_samples.py          # Deterministic builder for real acoustic piano WAV clips
    │   ├── samples/                  # 15 real-piano composite WAV clips (A0–C8, phone HPF, 5-oct wide), manifest & SOURCES
    │   └── goldens/                  # Locked stage0_raw.json .. stage6_temporal.json references
    └── e2e/                          # Chromium Mobile E2E suite (Python unittest + Playwright — 15 tests across 9 modules)
        ├── helpers.py                # Subpath HTTP server (/piano-chord-trainer/), mobile context & monitors
        ├── generate_fixtures.py      # Deterministic synthetic fake-mic WAV fixture generator
        ├── test_subpath_pwa.py       # Subpath asset loading, sw.js v6 precache, zero external net & zero Spectrum
        ├── test_mobile_layout_ui.py  # 360×780, 390×844 & 844×390 layouts, touch targets & QA screenshots
        ├── test_mic_recognition.py   # Fake-mic C→G→Am→F, wrong→right, slash G/B & Mic Gain Boost
        ├── test_synth_keyboard.py    # Test Piano multi-touch SVG keyboard & synth pads
        ├── test_preferences_state.py # Fullscreen Preferences, voicings, custom progressions, persistence & file://
        ├── test_clp845_profile.py    # Yamaha CLP-845 CFX+VRM profile & reload persistence
        ├── test_play_style_block.py  # Block Chords arpeggio rejection vs Broken / Any Timing acceptance
        ├── test_anti_flicker_filter.py # Sticky anti-flicker, 48–4500 Hz 7-stage bandpass & < T brief-burst rejection
        ├── test_full_piano_range.py  # Full 88-key A0–C8 progression (CLP-845) & out-of-range extra-key folding
        ├── fixtures/                 # 10 deterministic fake-mic WAV fixtures
        └── screenshots/              # 6 verified mobile QA screenshots (portrait/landscape, dark/light, Preferences)
```

## Architecture
Classic relative `<script defer>` modules and modular design-system stylesheets work out of the box over GitHub Pages subpaths (`/piano-chord-trainer/`), offline via `sw.js` (`piano-chord-trainer-v6`), and locally via `file://` — with zero build step and zero external dependencies.

## Testing & Verification

Run all checks from the repository root (`piano-chord-trainer/`):

```bash
# 1. JavaScript syntax check
node --check src/*.js sw.js

# 2. Pure-JS unit tests (71 tests across 5 modules)
node --test tests/unit/*.test.mjs

# 3. Stage-by-stage real-piano audio pipeline tests & locked goldens (152 tests across Stages 0–6)
node --test tests/pipeline/*.test.mjs

# 4. Chromium Mobile E2E tests (15 tests across 9 unittest modules; requires Playwright + Chromium)
python3 -m unittest discover -s tests/e2e -v
```

### Regenerating Test Audio Assets (Optional)
- Synthetic E2E fake-mic fixtures: `python3 tests/e2e/generate_fixtures.py`
- Real acoustic piano pipeline samples (Salamander Yamaha C5 + UIowa Steinway Model B; see [`tests/pipeline/samples/SOURCES.md`](tests/pipeline/samples/SOURCES.md)): `python3 tests/pipeline/build_samples.py`
- Refreshing locked DSP stage goldens after intentional DSP tuning: `UPDATE_GOLDENS=1 node --test tests/pipeline/*.test.mjs`
