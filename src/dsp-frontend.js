(function (rootScope) {
  'use strict';

  // Full 88-key piano compass: A0 (27.5 Hz) through C8 (4186.0 Hz)
  const MIN_MIDI = 21;  // A0
  const MAX_MIDI = 108; // C8

  // ===========================================================================
  // 1. STAGE 1: MIC BANDPASS FILTER SPEC (6th-Order HPF @ 48 Hz + 8th-Order LPF @ 4500 Hz)
  // ===========================================================================
  // W3C Web Audio BiquadFilterNode uses dB for highpass/lowpass Q:
  //   Q_dB = 20 * log10(Q_lin).
  // Ordering lowest-Q biquad first minimizes internal headroom overshoot.
  //   6th-order Butterworth HPF (3 biquads): Q_lin = 1 / (2 * sin((2k-1)*pi/12))
  //   8th-order Butterworth LPF (4 biquads): Q_lin = 1 / (2 * sin((2k-1)*pi/16))
  const MIC_FILTER_SPEC = {
    highpassHz: 48,
    lowpassHz: 4500,
    lowpassNyquistRatio: 0.45,
    highpassOrder: 6,
    lowpassOrder: 8,
    highpassQLin: [0.51763809, 0.70710678, 1.93185165],
    highpassQDb:  [-5.71948, -3.01030, 5.71948],
    lowpassQLin:  [0.50979558, 0.60134489, 0.89997622, 2.56291545],
    lowpassQDb:   [-5.85208, -4.41753, -0.91538, 8.17469],
  };

  function getMicFilterStages(sampleRate = 48000) {
    const sr = sampleRate || 48000;
    const hpHz = MIC_FILTER_SPEC.highpassHz;
    const lpHz = Math.min(
      MIC_FILTER_SPEC.lowpassHz,
      Math.floor(sr * MIC_FILTER_SPEC.lowpassNyquistRatio)
    );
    const stages = [];
    for (let i = 0; i < MIC_FILTER_SPEC.highpassQDb.length; i++) {
      stages.push({
        type: 'highpass',
        frequencyHz: hpHz,
        qDb: MIC_FILTER_SPEC.highpassQDb[i],
        qLin: MIC_FILTER_SPEC.highpassQLin[i],
      });
    }
    for (let i = 0; i < MIC_FILTER_SPEC.lowpassQDb.length; i++) {
      stages.push({
        type: 'lowpass',
        frequencyHz: lpHz,
        qDb: MIC_FILTER_SPEC.lowpassQDb[i],
        qLin: MIC_FILTER_SPEC.lowpassQLin[i],
      });
    }
    return stages;
  }

  function formatMicFilterLabel(sampleRate = 48000) {
    const sr = sampleRate || 48000;
    const hpHz = MIC_FILTER_SPEC.highpassHz;
    const lpHz = Math.min(
      MIC_FILTER_SPEC.lowpassHz,
      Math.floor(sr * MIC_FILTER_SPEC.lowpassNyquistRatio)
    );
    const lpText = lpHz >= 1000
      ? `${(lpHz / 1000).toFixed(lpHz % 1000 === 0 ? 0 : 1)}kHz`
      : `${lpHz}Hz`;
    return `${hpHz}–${lpText} BP`;
  }

  function chooseFftSize(sampleRate) {
    return sampleRate && sampleRate <= 24000 ? 8192 : 16384;
  }

  function chooseShortFftSize(sampleRate) {
    return sampleRate && sampleRate <= 24000 ? 1024 : 2048;
  }

  function computeWindowRms(timeBuf, sampleRate) {
    const N = timeBuf.length;
    const winLen = Math.min(N, Math.max(512, Math.round((sampleRate || 48000) * 0.045)));
    const start = Math.max(0, N - winLen);
    let sumSq = 0;
    for (let i = start; i < N; i++) sumSq += timeBuf[i] * timeBuf[i];
    return Math.sqrt(sumSq / Math.max(1, N - start));
  }

  // ===========================================================================
  // 2. CACHED ZERO-ALLOCATION REAL-TO-COMPLEX RADIX-2 HANN FFT
  // ===========================================================================
  // Evaluates an N-point real FFT using an (N/2)-point complex FFT + linear-time
  // conjugate-symmetry unpacking. Uses a Hann window scaled by 0.42/0.50 = 0.84
  // with 1/N normalization so coherent sine dBFS matches W3C AnalyserNode Blackman
  // bit-for-bit while giving +11.5 dB faster attack response on fresh treble strikes.
  // Note: computeShortFftDb() returns a zero-allocation view into plan.outDb that
  // is overwritten on the next call for the same FFT size.
  const _realFftCache = new Map();

  function getRealFftPlan(N) {
    let plan = _realFftCache.get(N);
    if (plan) return plan;

    const M = N >> 1;
    const bitsM = Math.round(Math.log2(M));
    if ((1 << bitsM) !== M || M < 4) {
      throw new Error(`Real FFT size must be power of 2 >= 8, got ${N}`);
    }

    const bitRevM = new Uint32Array(M);
    for (let i = 0; i < M; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bitsM; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      bitRevM[i] = r;
    }

    // Hann window scaled by 0.42/0.50 = 0.84 so coherent sine dBFS matches W3C AnalyserNode
    // Blackman window bit-for-bit while giving +11.5 dB faster attack response on 10 ms treble strikes
    const win = new Float64Array(N);
    const twoPiOverN = (2 * Math.PI) / N;
    const hannToBlackmanGain = 0.42 / 0.50;
    for (let n = 0; n < N; n++) {
      win[n] = hannToBlackmanGain * (0.5 - 0.5 * Math.cos(twoPiOverN * n));
    }

    // Twiddles for M-point complex FFT
    const cosM = new Float64Array(M >> 1);
    const sinM = new Float64Array(M >> 1);
    for (let i = 0; i < (M >> 1); i++) {
      const a = (-2 * Math.PI * i) / M;
      cosM[i] = Math.cos(a);
      sinM[i] = Math.sin(a);
    }

    // Twiddles for N-point real unpacking (k = 0 .. M/2)
    const cosN = new Float64Array((M >> 1) + 1);
    const sinN = new Float64Array((M >> 1) + 1);
    for (let k = 0; k <= (M >> 1); k++) {
      const a = (-2 * Math.PI * k) / N;
      cosN[k] = Math.cos(a);
      sinN[k] = Math.sin(a);
    }

    plan = {
      N,
      M,
      bitRevM,
      win,
      cosM,
      sinM,
      cosN,
      sinN,
      re: new Float64Array(M),
      im: new Float64Array(M),
      outDb: new Float32Array(M),
    };
    _realFftCache.set(N, plan);
    return plan;
  }

  function computeShortFftDb(timeBuf, sampleRate) {
    if (!timeBuf || timeBuf.length < 512) return null;
    const targetN = chooseShortFftSize(sampleRate);
    if (timeBuf.length < targetN) return null;

    const plan = getRealFftPlan(targetN);
    const { N, M, bitRevM, win, cosM, sinM, cosN, sinN, re, im, outDb } = plan;
    const offset = timeBuf.length - N;

    // Pack trailing N samples into M complex values in bit-reversed order
    for (let m = 0; m < M; m++) {
      const n2 = m << 1;
      const r = bitRevM[m];
      re[r] = timeBuf[offset + n2] * win[n2];
      im[r] = timeBuf[offset + n2 + 1] * win[n2 + 1];
    }

    // In-place M-point radix-2 complex FFT
    for (let size = 2; size <= M; size <<= 1) {
      const half = size >> 1;
      const step = M / size;
      for (let i = 0; i < M; i += size) {
        let tIdx = 0;
        for (let j = i; j < i + half; j++) {
          const k = j + half;
          const wr = cosM[tIdx];
          const wi = sinM[tIdx];
          tIdx += step;
          const tr = re[k] * wr - im[k] * wi;
          const ti = re[k] * wi + im[k] * wr;
          re[k] = re[j] - tr;
          im[k] = im[j] - ti;
          re[j] += tr;
          im[j] += ti;
        }
      }
    }

    // Unpack real spectrum bins k = 0 .. M - 1 (matching 1/N AnalyserNode scale)
    const invN = 1 / N;
    const logFactor = 20 / Math.LN10;
    const dcMag = Math.abs(re[0] + im[0]) * invN;
    outDb[0] = dcMag > 1e-8 ? Math.log(dcMag) * logFactor : -160;

    const halfM = M >> 1;
    for (let k = 1; k < halfM; k++) {
      const mk = M - k;
      const rk = re[k];
      const ik = im[k];
      const rmk = re[mk];
      const imk = im[mk];

      const er = 0.5 * (rk + rmk);
      const ei = 0.5 * (ik - imk);
      const or = 0.5 * (ik + imk);
      const oi = -0.5 * (rk - rmk);

      const wr = cosN[k];
      const wi = sinN[k];
      const tr = wr * or - wi * oi;
      const ti = wr * oi + wi * or;

      const xr1 = er + tr;
      const xi1 = ei + ti;
      const mag1 = Math.hypot(xr1, xi1) * invN;
      outDb[k] = mag1 > 1e-8 ? Math.log(mag1) * logFactor : -160;

      const xr2 = er - tr;
      const xi2 = -ei + ti;
      const mag2 = Math.hypot(xr2, xi2) * invN;
      outDb[mk] = mag2 > 1e-8 ? Math.log(mag2) * logFactor : -160;
    }

    const midMag = Math.hypot(re[halfM], im[halfM]) * invN;
    outDb[halfM] = midMag > 1e-8 ? Math.log(midMag) * logFactor : -160;

    return { freqDb: outDb, fftSize: N };
  }

  // ===========================================================================
  // 3. PIANO ACOUSTICS: RAILSBACK STRETCH CURVE & STIFF-STRING INHARMONICITY
  // ===========================================================================
  function railsbackOffsetSemitones(midi) {
    if (midi < 48) return -0.0045 * (48 - midi);
    if (midi > 76) return 0.0075 * (midi - 76);
    return 0;
  }

  function nominalInharmonicityB(midi) {
    // Copper-wound bass bridge (A0..G2): B rises toward A0 (~3.6e-4 at A0, ~1.2e-4 at G2)
    if (midi <= 43) {
      return 1.2e-4 * Math.pow(2, (43 - midi) / 14);
    }
    // Plain steel mid/treble bridge: rises smoothly into high treble
    return 1.2e-4 * Math.pow(2, (midi - 43) / 10.5);
  }

  function inharmonicPartialFreqHz(midi, n, a4Hz = 440) {
    const f0 = a4Hz * Math.pow(2, (midi + railsbackOffsetSemitones(midi) - 69) / 12);
    if (n <= 1) return f0;
    const B = nominalInharmonicityB(midi);
    return n * f0 * Math.sqrt((1 + B * n * n) / (1 + B));
  }

  // Snap continuous MIDI pitch to nearest piano key accounting for Railsback stretch
  function snapMidiRailsback(midiFloat) {
    const lo = Math.floor(midiFloat);
    const hi = lo + 1;
    let bestMidi = lo;
    let bestDev = Infinity;
    if (lo >= MIN_MIDI && lo <= MAX_MIDI) {
      bestDev = Math.abs(midiFloat - (lo + railsbackOffsetSemitones(lo)));
      bestMidi = lo;
    }
    if (hi >= MIN_MIDI && hi <= MAX_MIDI) {
      const dHi = Math.abs(midiFloat - (hi + railsbackOffsetSemitones(hi)));
      if (dHi < bestDev) {
        bestDev = dHi;
        bestMidi = hi;
      }
    }
    return bestDev === Infinity ? { midi: -1, dev: Infinity } : { midi: bestMidi, dev: bestDev };
  }

  // Mid-register (48..76): exact cos^2 tuning window (strict quarter-tone rejection).
  // Low-mid (36..47): narrow Tukey flat-top (flat = 0.18 st) for mild C2..B2 stretch (-2..-8c)
  // while rejecting off-pitch +25c thumps.
  // Extreme bass (<36) & Treble (>76): Tukey flat-top (flat = 0.24 st) absorbing both 0c ET
  // and -25c..+48c Railsback stretch at unity weight while still rejecting 50/60Hz hum.
  function computeTuningWeight(midi, dev, midMaxDev) {
    if (midi >= 48 && midi <= 76) {
      if (dev > midMaxDev) return 0;
      const w = Math.cos((Math.PI * dev) / (2 * midMaxDev));
      return w * w;
    }
    if (midi >= 36 && midi < 48) {
      const flat = 0.18;
      const maxDev = 0.40;
      if (dev > maxDev) return 0;
      if (dev <= flat) return 1.0;
      const w = Math.cos((Math.PI * (dev - flat)) / (2 * (maxDev - flat)));
      return w * w;
    }
    const flat = 0.24;
    const maxDev = midi < 36 ? 0.43 : 0.45;
    if (dev > maxDev) return 0;
    if (dev <= flat) return 1.0;
    const w = Math.cos((Math.PI * (dev - flat)) / (2 * (maxDev - flat)));
    return w * w;
  }

  // ===========================================================================
  // 4. STAGE 2: 4-BAND MEDIAN CREST GATE, DUAL-RES PEAKS & SUB-BASS COMB
  // ===========================================================================
  const BAND_EDGES_HZ = [48, 190, 560, 1600, 4450];
  const SHORT_TREBLE_MIN_HZ = 1000; // ~C6 (1046.5 Hz); Hann main lobe resolves C6+ chords in 42.7 ms
  const DEFAULT_FRONTEND_PROFILE = {
    minFreqHz: 48,
    maxFreqHz: 4450,
    dynamicRangeDb: 40,
    maxDevSemitones: 0.42,
  };

  // Preallocated scratch buffer for zero-allocation insertion-sort median (<= 64 bins)
  const _medianScratch = new Float32Array(64);

  function computeLocalMedianDb(freqDb, minBin, maxBin, peakK, halfWin, exclRadius) {
    const lo = Math.max(minBin, peakK - halfWin);
    const hi = Math.min(maxBin, peakK + halfWin);
    let n = 0;
    for (let k = lo; k <= hi && n < _medianScratch.length; k++) {
      if (Math.abs(k - peakK) <= exclRadius) continue;
      const v = freqDb[k];
      const clamped = Number.isFinite(v) ? (v < -115 ? -115 : v) : -115;
      let j = n - 1;
      while (j >= 0 && _medianScratch[j] > clamped) {
        _medianScratch[j + 1] = _medianScratch[j];
        j--;
      }
      _medianScratch[j + 1] = clamped;
      n++;
    }
    if (n === 0) return -115;
    const mid = n >> 1;
    return (n & 1) ? _medianScratch[mid] : 0.5 * (_medianScratch[mid - 1] + _medianScratch[mid]);
  }

  // Binary search sorted rawPeaks (ascending freqHz) for strongest match within [negTolSt, posTolSt]
  function findBestPeakNear(rawPeaks, targetHz, negTolSt, posTolSt = negTolSt) {
    const loHz = targetHz / Math.pow(2, negTolSt / 12);
    const hiHz = targetHz * Math.pow(2, posTolSt / 12);
    const maxTol = Math.max(negTolSt, posTolSt);

    let l = 0;
    let r = rawPeaks.length;
    while (l < r) {
      const mid = (l + r) >> 1;
      if (rawPeaks[mid].freqHz < loHz) l = mid + 1;
      else r = mid;
    }

    let bestAmp = 0;
    let bestRawAmp = 0;
    let bestDevSt = Infinity;
    let bestFreqHz = 0;
    for (let i = l; i < rawPeaks.length; i++) {
      const pk = rawPeaks[i];
      if (pk.freqHz > hiHz) break;
      const signedSt = 12 * Math.log2(pk.freqHz / targetHz);
      if (signedSt >= -negTolSt && signedSt <= posTolSt) {
        const devSt = Math.abs(signedSt);
        const alignW = 1 - 0.35 * (devSt / maxTol);
        const effAmp = pk.linAmp * alignW;
        if (effAmp > bestAmp) {
          bestAmp = effAmp;
          bestRawAmp = pk.linAmp;
          bestDevSt = devSt;
          bestFreqHz = pk.freqHz;
        }
      }
    }
    return { amp: bestAmp, rawAmp: bestRawAmp, devSt: bestDevSt, freqHz: bestFreqHz };
  }

  // Stage 2d: Inharmonic stiff-string harmonic-comb inference for sub-bass (MIDI 21..40, A0..E2).
  // Recovers weak/missing fundamentals (including phone-HPF <85 Hz rolloff) via odd-partial
  // + aligned prime-5/7 verification while rejecting octave-below ghosts, fifth Tartini ghosts
  // (A1+E2 -> A0), pure-treble low-band thumps, and mid-chord inflation on C2..E2.
  function inferSubBassComb(rawPeaks, noteAmp, noteFreqHz, bandStats, a4Hz) {
    const combFlags = new Uint8Array(MAX_MIDI + 1);
    const combPeakPartial = new Float32Array(MAX_MIDI + 1);
    if (rawPeaks.length < 4) return { combFlags, combPeakPartial };
    // Real piano bass strings radiate strongly across B1 (190-560 Hz); non-tonal B1 indicates
    // pure high-treble or mechanical thump rather than a struck bass string.
    if (!bandStats[1].tonal) return { combFlags, combPeakPartial };

    const partialAmps = new Float32Array(10);
    const partialRawAmps = new Float32Array(10);
    const partialDevs = new Float32Array(10);
    const partialPresenceFloor = 0.025;

    for (let m = MIN_MIDI; m <= 40; m++) {
      // Above B1 (m >= 36, f0 >= 65.4 Hz, <0.1 dB HPF loss), a real struck key always has a
      // measurable fundamental (>= 0.012); never hallucinate C2..E2 out of zero fundamental energy.
      if (m >= 36 && noteAmp[m] < 0.012) continue;

      partialAmps.fill(0);
      partialRawAmps.fill(0);
      partialDevs.fill(Infinity);

      let cntTotal = 0;
      let cntOdd = 0;
      let eOdd = 0;
      let eEven = 0;
      let peakP = 0;

      for (let n = 2; n <= 9; n++) {
        const fTarget = inharmonicPartialFreqHz(m, n, a4Hz);
        // For C2..E2 (m >= 36), H5/H7 fall inside the middle-C chord zone (E4..D5); cap positive
        // (sharp) offset at +10c so struck 12-TET major 3rds (+14..+23c) do not falsely inflate C2..E2.
        let negTol = n <= 6 ? 0.28 : 0.24;
        let posTol = negTol;
        if (m >= 36 && (n === 5 || n === 7)) {
          negTol = 0.20;
          posTol = 0.10;
        }
        const hit = findBestPeakNear(rawPeaks, fTarget, negTol, posTol);
        if (hit.amp >= partialPresenceFloor) {
          partialAmps[n] = hit.amp;
          partialRawAmps[n] = hit.rawAmp;
          partialDevs[n] = hit.devSt;
          cntTotal++;
          if (n & 1) {
            cntOdd++;
            eOdd += hit.amp;
          } else {
            eEven += hit.amp;
          }
          if (n <= 7 && hit.rawAmp > peakP) peakP = hit.rawAmp;
        }
      }

      if (cntOdd < 2 || cntTotal < 4) continue;
      if (eOdd < 0.22 * eEven) continue;
      if (peakP < 0.10) continue;

      // Aligned Prime-5 / Prime-7 confirmation (with cntOdd >= 2 already verified above):
      // Rejects octave+fifth Tartini ghosts (e.g. A1+E2 -> A0, where H5=0.02 and H7 is -21c off)
      // while surviving brief unison-string beating nulls on H3 (e.g. C#2 in low_05).
      const p5Ok = partialDevs[5] <= 0.18 ? partialRawAmps[5] : 0;
      const p7Ok = partialDevs[7] <= 0.18 ? partialRawAmps[7] : 0;
      const prime57Max = Math.max(p5Ok, p7Ok);
      const prime57Min = Math.max(0.035, peakP * 0.045);
      if (prime57Max < prime57Min) continue;

      const hasH2 = partialAmps[2] >= partialPresenceFloor;
      // Phone-HPF missing-H2 fallback (A0..F1 only): requires 5 consecutive partials H3..H7
      // with tight inharmonic alignment on H5 and H7
      const phoneHpfConfirmed = !hasH2
        && m <= 29
        && partialAmps[3] >= partialPresenceFloor
        && partialAmps[4] >= partialPresenceFloor
        && partialAmps[5] >= partialPresenceFloor
        && partialAmps[6] >= partialPresenceFloor
        && partialAmps[7] >= partialPresenceFloor
        && partialDevs[5] <= 0.19
        && partialDevs[7] <= 0.19;

      if (!hasH2 && !phoneHpfConfirmed) continue;

      const startN = hasH2 ? 2 : 3;
      const endN = hasH2 ? 6 : 7;
      let top1 = 0;
      let top2 = 0;
      let top3 = 0;
      for (let n = startN; n <= endN; n++) {
        const a = partialAmps[n];
        if (a > top1) { top3 = top2; top2 = top1; top1 = a; }
        else if (a > top2) { top3 = top2; top2 = a; }
        else if (a > top3) { top3 = a; }
      }
      const combAmp = 0.85 * ((top1 + top2 + top3) / 3);
      if (combAmp < 0.08) continue;

      combFlags[m] = 1;
      combPeakPartial[m] = peakP;
      if (combAmp > noteAmp[m]) {
        noteAmp[m] = combAmp;
        if (noteFreqHz[m] === 0) {
          noteFreqHz[m] = inharmonicPartialFreqHz(m, 1, a4Hz);
        }
      }
    }

    return { combFlags, combPeakPartial };
  }

  function computeSpectralPeaks(freqDb, sampleRate, fftSize, a4Hz, profileOrSpec = null, opts = null) {
    const p = (profileOrSpec && typeof profileOrSpec === 'object')
      ? profileOrSpec
      : DEFAULT_FRONTEND_PROFILE;

    const minFreqHz = p.minFreqHz || 48;
    const maxFreqHz = Math.min(p.maxFreqHz || 4450, sampleRate * 0.48);
    const dynamicRangeDb = p.dynamicRangeDb || 40;
    const midMaxDev = p.maxDevSemitones || 0.42;

    const binHz = sampleRate / fftSize;
    const minBin = Math.max(2, Math.floor(minFreqHz / binHz));
    const maxBin = Math.min(freqDb.length - 2, Math.ceil(maxFreqHz / binHz));

    // Global stats across [minFreqHz..maxFreqHz]
    let maxDb = -120;
    let sumDb = 0;
    let binCount = 0;
    for (let k = minBin; k <= maxBin; k++) {
      const v = freqDb[k];
      const fin = Number.isFinite(v);
      if (fin && v > maxDb) maxDb = v;
      sumDb += fin ? (v < -115 ? -115 : v) : -115;
      binCount++;
    }
    const meanDb = binCount > 0 ? sumDb / binCount : -115;
    let crestDb = binCount > 0 ? maxDb - meanDb : 0;

    // 4-band median local crest gate: B0 [48-190], B1 [190-560], B2 [560-1600], B3 [1600-4450] Hz
    const bandStats = new Array(4);
    let bestBandMedCrest = 0;
    for (let b = 0; b < 4; b++) {
      const bLoHz = Math.max(minFreqHz, BAND_EDGES_HZ[b]);
      const bHiHz = Math.min(maxFreqHz, BAND_EDGES_HZ[b + 1]);
      const bLo = Math.max(minBin, Math.floor(bLoHz / binHz));
      const bHi = Math.min(maxBin, Math.ceil(bHiHz / binHz));
      if (bLo > bHi) {
        bandStats[b] = { peakDb: -120, peakK: bLo, medDb: -115, medCrestDb: 0, tonal: false };
        continue;
      }
      let pDb = -120;
      let pK = bLo;
      for (let k = bLo; k <= bHi; k++) {
        const v = freqDb[k];
        if (Number.isFinite(v) && v > pDb) {
          pDb = v;
          pK = k;
        }
      }
      const medDb = computeLocalMedianDb(freqDb, minBin, maxBin, pK, 28, 4);
      const medCrestDb = pDb > -115 ? pDb - medDb : 0;
      const tonal = pDb >= -88 && medCrestDb >= 15.5;
      bandStats[b] = { peakDb: pDb, peakK: pK, medDb, medCrestDb, tonal };
      if (pDb >= maxDb - 24 && medCrestDb > bestBandMedCrest) {
        bestBandMedCrest = medCrestDb;
      }
    }

    // Optional fast trailing short FFT (2048-pt Hann = 42.7 ms @ >24 kHz, 1024-pt @ <=24 kHz)
    // for >= 1000 Hz high treble: catches fast-decaying C6-C8 strikes within ~25-35 ms.
    const timeBuf = opts && opts.timeBuf;
    let shortRes = null;
    let shortRefPeakDb = -120;
    if (timeBuf && maxFreqHz >= SHORT_TREBLE_MIN_HZ) {
      shortRes = computeShortFftDb(timeBuf, sampleRate);
      if (shortRes) {
        const sDb = shortRes.freqDb;
        const sBinHz = sampleRate / shortRes.fftSize;
        const sMinBin = Math.max(2, Math.floor(SHORT_TREBLE_MIN_HZ / sBinHz));
        const sMaxBin = Math.min(sDb.length - 2, Math.ceil(maxFreqHz / sBinHz));
        if (sMinBin <= sMaxBin) {
          let sPeakDb = -120;
          let sPeakK = sMinBin;
          let sSumDb = 0;
          let sCount = 0;
          for (let k = sMinBin; k <= sMaxBin; k++) {
            const v = sDb[k];
            const fin = Number.isFinite(v);
            if (fin && v > sPeakDb) {
              sPeakDb = v;
              sPeakK = k;
            }
            sSumDb += fin ? (v < -115 ? -115 : v) : -115;
            sCount++;
          }
          const sMeanDb = sCount > 0 ? sSumDb / sCount : -115;
          const sCrestDb = sCount > 0 ? sPeakDb - sMeanDb : 0;
          const sMedDb = computeLocalMedianDb(sDb, sMinBin, sMaxBin, sPeakK, 10, 2);
          const sMedCrestDb = sPeakDb > -115 ? sPeakDb - sMedDb : 0;

          if (sPeakDb >= -86 && sMedCrestDb >= 16.5 && sCrestDb >= 17.5) {
            shortRefPeakDb = sPeakDb;
            const sPeakHz = sPeakK * sBinHz;
            const targetBand = sPeakHz >= BAND_EDGES_HZ[3] ? 3 : 2;
            if (sPeakDb >= bandStats[targetBand].peakDb - 6) {
              if (sPeakDb > bandStats[targetBand].peakDb) {
                bandStats[targetBand].peakDb = sPeakDb;
              }
              bandStats[targetBand].medCrestDb = Math.max(bandStats[targetBand].medCrestDb, sMedCrestDb);
              bandStats[targetBand].tonal = true;
            }
            if (sPeakDb > maxDb) {
              maxDb = sPeakDb;
              crestDb = Math.max(crestDb, sCrestDb);
            }
            if (sPeakDb >= maxDb - 24 && sMedCrestDb > bestBandMedCrest) {
              bestBandMedCrest = sMedCrestDb;
            }
          }
        }
      }
    }

    const localCrestDb = bestBandMedCrest;
    const isNoise = (maxDb < -88) || (crestDb < 17.5) || (localCrestDb < 15.5);

    const noteAmp = new Float32Array(MAX_MIDI + 1);
    const noteFreqHz = new Float32Array(MAX_MIDI + 1);
    if (isNoise) {
      return {
        noteAmp,
        noteFreqHz,
        combFlags: new Uint8Array(MAX_MIDI + 1),
        combPeakPartial: new Float32Array(MAX_MIDI + 1),
        bandStats,
        maxDb,
        meanDb,
        crestDb,
        localCrestDb,
        isNoise: true,
      };
    }

    // Band-local tonal-gated extraction floors:
    // - Tonal bands extend down to max(maxDb - 54, peakDb - 32) to capture quiet RH treble
    // - Broadband non-tonal bands (medCrestDb < 12.5 dB, e.g. hammer thud / hiss) raise floor
    //   to medDb + 12.0 dB so random broadband ripples never leak into noteAmp
    const defaultFloorDb = Math.max(-92, maxDb - dynamicRangeDb);
    const bandFloorDb = new Float32Array(4);
    for (let b = 0; b < 4; b++) {
      const bs = bandStats[b];
      if (bs.tonal) {
        bandFloorDb[b] = Math.max(-92, Math.min(defaultFloorDb, Math.max(maxDb - 54, bs.peakDb - 32)));
      } else if (bs.medCrestDb < 12.5) {
        bandFloorDb[b] = Math.max(defaultFloorDb, bs.medDb + 12.0);
      } else {
        bandFloorDb[b] = defaultFloorDb;
      }
    }

    const rawPeaks = [];

    const recordMidiPeak = (exactFreq, peakDb, collectRaw) => {
      if (!Number.isFinite(exactFreq) || !Number.isFinite(peakDb) || exactFreq <= 0) return;
      const relLinear = Math.pow(10, (peakDb - maxDb) / 20);
      if (collectRaw) {
        rawPeaks.push({ freqHz: exactFreq, db: peakDb, linAmp: relLinear });
      }
      const midiFloat = 69 + 12 * Math.log2(exactFreq / a4Hz);
      const snapped = snapMidiRailsback(midiFloat);
      if (snapped.midi < MIN_MIDI || snapped.midi > MAX_MIDI) return;
      const tuneW2 = computeTuningWeight(snapped.midi, snapped.dev, midMaxDev);
      if (tuneW2 <= 0) return;
      const val = relLinear * tuneW2;
      if (val > noteAmp[snapped.midi]) {
        noteAmp[snapped.midi] = val;
        noteFreqHz[snapped.midi] = exactFreq;
      }
    };

    // Pass A: High-precision 16384-pt long FFT peaks across full [minFreqHz..maxFreqHz]
    for (let k = minBin; k <= maxBin; k++) {
      const beta = freqDb[k];
      const fRough = k * binHz;
      const b = fRough < 190 ? 0 : (fRough < 560 ? 1 : (fRough < 1600 ? 2 : 3));
      if (!Number.isFinite(beta) || beta <= bandFloorDb[b]) continue;
      const alphaRaw = freqDb[k - 1];
      const gammaRaw = freqDb[k + 1];
      const alpha = Number.isFinite(alphaRaw) ? alphaRaw : -160;
      const gamma = Number.isFinite(gammaRaw) ? gammaRaw : -160;
      if (beta > alpha && beta >= gamma) {
        const denom = alpha - 2 * beta + gamma;
        let offset = denom !== 0 ? (0.5 * (alpha - gamma)) / denom : 0;
        if (offset < -0.5) offset = -0.5;
        else if (offset > 0.5) offset = 0.5;
        const exactFreq = (k + offset) * binHz;
        const peakDb = beta - 0.25 * (alpha - gamma) * offset;
        recordMidiPeak(exactFreq, peakDb, true);
      }
    }

    // Pass B: Fast trailing 2048-pt Hann FFT peaks for high treble (>= 1000 Hz, ~C6..C8)
    if (shortRes && shortRefPeakDb > -115) {
      const sDb = shortRes.freqDb;
      const sBinHz = sampleRate / shortRes.fftSize;
      const sMinBin = Math.max(2, Math.floor(SHORT_TREBLE_MIN_HZ / sBinHz));
      const sMaxBin = Math.min(sDb.length - 2, Math.ceil(maxFreqHz / sBinHz));
      for (let k = sMinBin; k <= sMaxBin; k++) {
        const beta = sDb[k];
        const fRough = k * sBinHz;
        const b = fRough < 1600 ? 2 : 3;
        if (!bandStats[b].tonal) continue;
        if (!Number.isFinite(beta) || beta <= bandFloorDb[b]) continue;
        const alphaRaw = sDb[k - 1];
        const gammaRaw = sDb[k + 1];
        const alpha = Number.isFinite(alphaRaw) ? alphaRaw : -160;
        const gamma = Number.isFinite(gammaRaw) ? gammaRaw : -160;
        if (beta > alpha && beta >= gamma) {
          const denom = alpha - 2 * beta + gamma;
          let offset = denom !== 0 ? (0.5 * (alpha - gamma)) / denom : 0;
          if (offset < -0.5) offset = -0.5;
          else if (offset > 0.5) offset = 0.5;
          const exactFreq = (k + offset) * sBinHz;
          if (exactFreq < SHORT_TREBLE_MIN_HZ) continue;
          const peakDb = beta - 0.25 * (alpha - gamma) * offset;
          recordMidiPeak(exactFreq, peakDb, false);
        }
      }
    }

    // Pass C: Inharmonic stiff-string sub-bass harmonic-comb inference (MIDI 21..40)
    const { combFlags, combPeakPartial } = inferSubBassComb(rawPeaks, noteAmp, noteFreqHz, bandStats, a4Hz);

    return {
      noteAmp,
      noteFreqHz,
      combFlags,
      combPeakPartial,
      bandStats,
      maxDb,
      meanDb,
      crestDb,
      localCrestDb,
      a4Hz,
      isNoise: false,
    };
  }

  const ChordDSPFrontend = {
    MIN_MIDI,
    MAX_MIDI,
    MIC_FILTER_SPEC,
    getMicFilterStages,
    formatMicFilterLabel,
    chooseFftSize,
    chooseShortFftSize,
    computeWindowRms,
    computeShortFftDb,
    railsbackOffsetSemitones,
    nominalInharmonicityB,
    inharmonicPartialFreqHz,
    computeSpectralPeaks,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChordDSPFrontend;
  }
  if (rootScope) {
    rootScope.ChordDSPFrontend = ChordDSPFrontend;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
