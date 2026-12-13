# Piano Chord Sequence Trainer

Real-time polyphonic piano chord progression trainer built as a zero-dependency Chrome Mobile PWA for GitHub Pages.

## Features
- **Live microphone chord detection:** 16384-point FFT (auto-switching to 8192-pt for `<= 24 kHz` Bluetooth mics) with parabolic spectral peak picking and MIDI-level overtone attenuation.
- **Any octave or inversion:** Recognizes major, minor, 7th, maj7, m7, dim, dim7, m7b5, aug, sus2, sus4, add9, 6, m6, power chords, and slash chords (with optional bass-note enforcement).
- **Chrome Mobile ready:** Zero external CDN dependencies, installable PWA (`Add to Home screen`), Screen Wake Lock while practicing, adjustable Mic Gain Boost (`0.5×–6.0×`), Raw Musical Audio toggle, mic device picker, and multi-touch piano keyboard.
- **Built-in Test Piano mode:** Web Audio synthesized piano routed directly through the same live FFT analyzer.

## Live App
Once GitHub Pages is enabled on branch `main` (`/ (root)`):
`https://diegodantasf.github.io/piano-chord-trainer/`
