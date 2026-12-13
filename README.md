# Piano Chords — Sequence Trainer

Real-time polyphonic piano chord progression trainer built as a zero-dependency Chrome Mobile PWA for GitHub Pages.

## Features
- **Mic Input Bandpass & Hardened Noise Gate:** 4th-order Butterworth `52–3000 Hz` Web Audio bandpass filter rejects sub-50 Hz cabinet/pedal thumps and >4.5 kHz hammer clicks/hiss before FFT analysis, paired with full-range global + local spectral prominence gating (`crestDb >= 17.5 dB`, `localCrestDb >= 15.0 dB`, `maxDb >= -88 dB`) to reject both white and `1/f` pink/HVAC room noise.
- **Anti-Flicker Chord Confirmation (`T = 220 ms`):** Schmitt-trigger confirmation window (`0.50` entry / `0.42` sustain hysteresis + `80 ms` live beat-node grace) gates the chord readout, status pill, hold progress bar, target note pills, and piano keyboard highlights so brief transients, stray single notes, and `< 220 ms` blips never flicker while preserving zero added step-advance latency.
- **Piano Model Optimization (`Default Piano` & `Yamaha CLP-845`):** Calibrated parabolic FFT peak picking and MIDI-level overtone/VRM attenuation tuned for Yamaha Clavinova CLP-845 (CFX/Bösendorfer harmonics, VRM sympathetic resonance, deep bass response, and A4=440Hz precision).
- **Play Style Selector (`Block Chords` & `Broken / Any Timing`):** Unnormalized per-pitch-class onset-synchrony verification enforces simultaneous block chords by default (with clear guidance when chords are rolled/arpeggiated) or allows any timing on demand.
- **Full Chord & Slash Support:** Recognizes major, minor, 7th, maj7, m7, dim, dim7, m7b5, aug, sus2, sus4, add9, 6, m6, power chords, and slash chords (with bass-note enforcement) in any octave or inversion.
- **Streamlined Chrome Mobile PWA:** Above-the-fold portrait and piano-stand landscape layouts, dark/light studio themes, zero external CDN/font dependencies, Screen Wake Lock, Mic Gain Boost (`0.5×–6.0×`), Raw Musical Audio toggle, and built-in Test Piano mode with multi-touch keyboard.

## Architecture
Classic relative `<script defer>` modules (works over GitHub Pages subpaths, offline via `sw.js`, and directly via `file://`):
- `theory.js` — Music theory tables, chord parser, presets, and keyboard voicing helpers (`ChordTheory`).
- `dsp.js` — Pure DSP pipeline stages (`MIC_FILTER_SPEC`, `computeSpectralPeaks`, `attenuateHarmonics`, `foldChromaAndBass`, `detectChordFromChroma`, onset synchrony, and `ChordStabilityGate`).
- `audio-engine.js` — Web Audio context, 4th-order Butterworth mic bandpass chain, mic capture/diagnostics, piano synth, metronome, and Screen Wake Lock (`AudioEngine`).
- `session.js` — Zero-DOM progression state machine, hold lock-in, Block vs Broken synchrony, and completion stats (`PracticeSession`).
- `views.js` — Multi-touch SVG keyboard (`PianoKeyboardView`) and collapsible live spectrum canvas (`ChromagramView`).
- `stage-view.js` — Practice stage DOM view owning sequence rail, target chord & pills, confirmed-gated sticky detector panel, synth pads, and level meter (`StageView`).
- `app.js` — Thin UI coordinator wiring DOM controls, `localStorage` preferences, themes, and the rAF loop (`ChordTrainerApp`).

## Live App
`https://diegodantasf.github.io/piano-chord-trainer/`
