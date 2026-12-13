# Pipeline Test Audio Samples — Provenance & Manifest

Generated deterministically by `build_samples.py` (`48 kHz`, 16-bit PCM mono WAV).

## Real Acoustic Piano Source Recordings

1. **Salamander Grand Piano v3** — Real recorded **Yamaha C5 Concert Grand Piano** (`48 kHz 24-bit` lossless FLAC, recorded with AKG C414 stereo pair 12 cm above the strings, plus sympathetic resonance `harmL*` and damper pedal `pedalD1`).
   - Author: Alexander Holm
   - License: CC-BY 3.0
   - Upstream mirror: `https://github.com/sfzinstruments/SalamanderGrandPiano/tree/master/Samples`
2. **University of Iowa Electronic Music Studios (MIS Piano)** — Real recorded **Steinway & Sons Model B Grand Piano** (`44.1 kHz 16-bit` lossless AIFF, chromatically sampled on every MIDI key with zero pitch-shifting).
   - Author: Lawrence Fritts, University of Iowa Electronic Music Studios
   - License: Unrestricted / Public Domain (`may be downloaded and used for any projects without restrictions`)
   - Upstream URL: `https://theremin.music.uiowa.edu/mispiano.html`

## Generated Composite WAV Test Clips

| File | Duration | RMS | Description | SHA-256 (prefix) |
|------|----------|-----|-------------|------------------|
| `01_yamaha_c5_c_major_noisy.wav` | 1.5s | 0.1663 | Yamaha C5 (Salamander v12) C major [C2,C3,G3,C4,E4,G4] + real pedalD1 thump + 30Hz rumble + >4.5kHz/5.5kHz hiss | `7c9a918c45dc739b` |
| `02_yamaha_c5_g_major_h3.wav` | 1.5s | 0.1148 | Yamaha C5 (Salamander v12) G major [G2,G3,B3,D4,G4] + sympathetic resonance + 28Hz rumble (B3 H3=F#5 test) | `c46d7e2688dcc3cf` |
| `03_steinway_slash_g_over_b.wav` | 1.5s | 0.1153 | Steinway Model B (UIowa MIS native chromatic, 0 pitch-shift) G/B [B2,D3,G3,B3,D4] | `7fe98c82037b3d74` |
| `04_steinway_passband_c2_e6.wav` | 1.5s | 0.2155 | Steinway Model B (UIowa MIS native) C2(65.4Hz)+C4+G4+E6(1318.5Hz) + 25/38Hz thump + 5000/6800Hz hiss | `cf64bf71db535ff2` |
| `05_room_noise_and_hiss.wav` | 2.4s | 0.1144 | Broadband room noise + 32Hz HVAC rumble + >4.5kHz hiss (0-1.2s moderate, 1.25-2.35s quiet -68dB crest-gate test) | `c279423cc9f6536b` |
| `06_yamaha_c5_temporal_blip_and_sticky.wav` | 5.6s | 0.0830 | Yamaha C5 temporal stress: block C (0.2-1.4s) -> silence -> noise+30Hz (1.9-2.38s) -> 110ms F blip (2.5s) -> 110ms F#4 stray (3.0s) -> block G (3.5-4.7s) | `eeef0303cebc496b` |
| `07_yamaha_c5_arpeggio_c.wav` | 2.5s | 0.1444 | Yamaha C5 broken arpeggio C major: C3@0.2s, E3@0.5s, G3@0.8s, C4@1.1s sustaining to 2.3s | `026c721d8125e975` |
| `08_yamaha_c5_clp845_progression.wav` | 5.4s | 0.1082 | Yamaha C5 C->G->Am->F progression with real sympathetic resonance + subtle 30Hz floor rumble | `94d6fb3c2acdbb29` |

## Upstream Source File Checksums

| Collection | File | License | SHA-256 (prefix) |
|------------|------|---------|------------------|
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `C2v12.flac` | CC-BY 3.0 (Alexander Holm) | `dcbafcb704b7e155` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `C3v12.flac` | CC-BY 3.0 (Alexander Holm) | `1250eceb6bc80b2a` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `F#3v12.flac` | CC-BY 3.0 (Alexander Holm) | `230d44d27106f66b` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `C4v12.flac` | CC-BY 3.0 (Alexander Holm) | `21ebd25176ad28fa` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `D#4v12.flac` | CC-BY 3.0 (Alexander Holm) | `78bc671f77911b07` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `F#4v12.flac` | CC-BY 3.0 (Alexander Holm) | `dd0d513f3187457e` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `pedalD1.flac` | CC-BY 3.0 (Alexander Holm) | `cbd65f1156cdca61` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `F#2v12.flac` | CC-BY 3.0 (Alexander Holm) | `075f000a9bc1813c` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `harmLF#2.flac` | CC-BY 3.0 (Alexander Holm) | `e714047d395497c5` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.B2.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `156afd87ce8714ed` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.D3.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `16d31f05f130cac5` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.G3.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `6ad72b234d9a33a8` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.B3.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `14b9b21000cead5a` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.D4.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `0f52646523349063` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.C2.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `a794e41d4a1f6726` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.C4.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `1a7d8ddea94a3639` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.G4.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `0bf10e0279d77cec` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.E6.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `04994729611273ff` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `D#3v12.flac` | CC-BY 3.0 (Alexander Holm) | `0681df11bb97982d` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `A3v12.flac` | CC-BY 3.0 (Alexander Holm) | `d1fbc87c103c7c04` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `harmLC3.flac` | CC-BY 3.0 (Alexander Holm) | `4133db0ebced0a80` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `A2v12.flac` | CC-BY 3.0 (Alexander Holm) | `f51451e0661c762b` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `harmLA2.flac` | CC-BY 3.0 (Alexander Holm) | `c9dc35931473b477` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `harmLF#3.flac` | CC-BY 3.0 (Alexander Holm) | `999d6eee587854f7` |
