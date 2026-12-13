# Pipeline Test Audio Samples — Provenance & Manifest

Generated deterministically by `build_samples.py` (`48 kHz`, 16-bit PCM mono WAV).

## Real Acoustic Piano Source Recordings

1. **Salamander Grand Piano v3** — Real recorded **Yamaha C5 Concert Grand Piano** (`48 kHz 24-bit` lossless FLAC, recorded with AKG C414 stereo pair 12 cm above the strings, plus sympathetic resonance `harmL*` and damper pedal `pedalD1`).
   - Author: Alexander Holm
   - License: CC-BY 3.0
   - Upstream mirror: `https://github.com/sfzinstruments/SalamanderGrandPiano/tree/master/Samples`
2. **University of Iowa Electronic Music Studios (MIS Piano)** — Real recorded **Steinway & Sons Model B Grand Piano** (`44.1 kHz 16-bit` lossless AIFF, chromatically sampled on every MIDI key with zero pitch-shifting; uses pitch-verified `Piano.ff.{F7,A7,C8}` in octave 7–8 because upstream `Piano.mf.{G7,A7,B7,C8}` are shifted ~1 semitone flat).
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
| `09_yamaha_c5_low_a0_major.wav` | 1.8s | 0.1554 | Yamaha C5 (Salamander v12) bottom-of-piano A major [A0,E1,A1,C#2] (27.5-69.3 Hz) | `88e8b0a51b540d55` |
| `10_steinway_low_c1_phonemic_hp85.wav` | 1.8s | 0.1351 | Steinway Model B (UIowa MIS native) low C major [C1,G1,E2] + 85 Hz 2nd-order phone mic HPF (missing-fundamental sub-bass) | `2b466bfabdf1e500` |
| `11_steinway_high_c6_triad.wav` | 1.8s | 0.0579 | Steinway Model B (UIowa MIS native) high C major [C6,E6,G6] (1047-1568 Hz, hammer-thump resistance) | `713c969d7a38dd28` |
| `12_steinway_high_f7_c8_triad.wav` | 1.8s | 0.0441 | Steinway Model B (UIowa MIS ff pitch-verified) top-of-piano F major [F7,A7,C8] (2794-4186 Hz, +45c Railsback stretch & 180ms decay) | `332a102b29b8d274` |
| `13_yamaha_c5_wide_5oct_g.wav` | 1.8s | 0.1465 | Yamaha C5 (Salamander v12) 5-octave wide G major: LH [G1,D2] + RH [B5,D6,G6] (wide-voicing + sustain-tail subset guard) | `cb0ea28f05aa6235` |
| `14_steinway_wide_slash_g_b1.wav` | 1.8s | 0.1069 | Steinway Model B (UIowa MIS native) sub-C2 slash G/B: LH [B1] (61.7 Hz) + RH [G4,B4,D5] | `e60a0113e772fcfb` |
| `15_steinway_single_c1_adversarial.wav` | 1.8s | 0.1795 | Steinway Model B (UIowa MIS native) isolated single note C1 (32.7 Hz, sub-C2 overtone single-note rejection) | `6164d07befe0477b` |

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
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `A0v12.flac` | CC-BY 3.0 (Alexander Holm) | `25c3100c01a3ebfe` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `D#1v12.flac` | CC-BY 3.0 (Alexander Holm) | `e241dd62bea0ac9e` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `A1v12.flac` | CC-BY 3.0 (Alexander Holm) | `eebd4b102ae11018` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.C1.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `e30425350189828d` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.G1.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `e796e52a0bf27875` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.E2.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `303393356166e70f` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.C6.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `897480810c72f06e` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.G6.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `4ba2516bd67b315b` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.ff.F7.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `8571c14ef2e98c81` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.ff.A7.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `83291a6b0a161d04` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.ff.C8.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `1aef3a8d865749e0` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `F#1v12.flac` | CC-BY 3.0 (Alexander Holm) | `fe903a04b296bd7f` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `D#2v12.flac` | CC-BY 3.0 (Alexander Holm) | `5bef947e86d4577b` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `C6v12.flac` | CC-BY 3.0 (Alexander Holm) | `a3bd4d493607a668` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `D#6v12.flac` | CC-BY 3.0 (Alexander Holm) | `d4e2b79976564ea6` |
| Salamander Grand Piano v3 (Yamaha C5 Concert Grand, 48 kHz 24-bit) | `F#6v12.flac` | CC-BY 3.0 (Alexander Holm) | `cde3a16c0edacc9e` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.B1.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `0cf73af35d8a96ef` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.B4.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `9607371977074f8c` |
| University of Iowa MIS Piano (Steinway & Sons Model B, 44.1 kHz 16-bit) | `Piano.mf.D5.aiff` | Public Domain / Unrestricted (L. Fritts, UIowa EMS) | `8ae26cd843c218e4` |
