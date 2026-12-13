# Piano Chords — Sequence Trainer

Real-time polyphonic piano chord progression trainer built as a zero-dependency Chrome Mobile PWA for GitHub Pages.

## Features
- **Piano Model Optimization (`Default Piano` & `Yamaha CLP-845`):** Calibrated FFT peak picking and MIDI-level overtone/VRM attenuation tuned for Yamaha Clavinova CLP-845 (CFX/Bösendorfer harmonics, VRM sympathetic resonance, deep bass response, and A4=440Hz precision).
- **Play Style Selector (`Block Chords` & `Broken / Any Timing`):** Unnormalized per-pitch-class onset-synchrony verification enforces simultaneous block chords by default (with clear guidance when chords are rolled/arpeggiated) or allows any timing on demand.
- **Sticky Anti-Flicker Detector:** Temporal stability debounce (`100 ms`) and spectral tonality gating keep the last recognized chord calmly highlighted through silence, room noise, or stray single notes while strictly gating step advancement on live audio.
- **Full Chord & Slash Support:** Recognizes major, minor, 7th, maj7, m7, dim, dim7, m7b5, aug, sus2, sus4, add9, 6, m6, power chords, and slash chords (with bass-note enforcement) in any octave or inversion.
- **Streamlined Chrome Mobile PWA:** Above-the-fold portrait and piano-stand landscape layouts, dark/light studio themes, zero external CDN/font dependencies, Screen Wake Lock, Mic Gain Boost (`0.5×–6.0×`), Raw Musical Audio toggle, and built-in Test Piano mode with multi-touch keyboard.

## Live App
`https://diegodantasf.github.io/piano-chord-trainer/`
