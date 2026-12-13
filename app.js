(() => {
  'use strict';

  const DSP = window.ChordDSP;
  if (!DSP) {
    throw new Error('ChordDSP module failed to load.');
  }

  const {
    SHARP_NAMES,
    PRESETS,
    formatPc,
    parseChordToken,
    parseSequenceString,
    getSuggestedPianoMidis,
    chooseFftSize,
    computeWindowRms,
    extractChroma,
    detectChordFromChroma,
    chordMatchesTarget,
  } = DSP;

  const STORAGE_KEY = 'piano_chord_trainer_prefs_v1';

  // ===========================================================================
  // 1. APPLICATION STATE
  // ===========================================================================
  const state = {
    mode: 'mic', // 'mic' | 'synth'
    running: false,
    sequence: [],
    preferFlats: false,
    stepIndex: 0,
    completed: false,
    loop: false,
    lapCount: 1,
    inversion: 0,

    // Settings
    holdTimeMs: 300,
    micGain: 1.0,
    gateRms: 0.014,
    a4Hz: 440,
    rawAudio: true,
    selectedDeviceId: '',
    strictness: 'exact',
    enforceSlash: true,
    theme: 'auto', // 'auto' | 'dark' | 'light'
    pianoRange: 'auto', // 'auto' | 'low' | 'mid' | 'high' | 'full'

    // Timing & Progress
    sessionStartMs: null,
    stepStartMs: null,
    stepTimes: [],
    wrongChordEvents: 0,
    lastWrongKey: null,
    prevCompletedKey: null,
    wrongCandidateKey: null,
    wrongCandidateMs: 0,
    holdAccumMs: 0,
    lastFrameMs: 0,
    needReattack: false,
    reattackReady: false,
    peakRmsSinceAdvance: 0,
    micMuteUntilMs: 0,

    // Live audio snapshot
    smoothChroma: new Float32Array(12),
    activeMidis: new Set(),
    rms: 0,
    lastDetection: null,
    lastLowestBassPc: -1,
    lastLowestBassMidi: -1,

    // Audio objects
    audioCtx: null,
    analyser: null,
    silentSink: null,
    micGainNode: null,
    micStream: null,
    micSource: null,
    synthBus: null,
    freqBuf: null,
    timeBuf: null,
    rafId: null,
    startSeqId: 0,

    // Screen Wake Lock
    wakeLock: null,

    // Piano SVG layout cache
    pianoBoundsKey: '',

    // Metronome
    metroOn: false,
    bpm: 90,
    metroTimer: null,
    metroBeat: 0,
  };

  // ===========================================================================
  // 2. DOM REFERENCES
  // ===========================================================================
  const el = {
    statusBadge: document.getElementById('statusBadge'),
    statusDot: document.getElementById('statusDot'),
    statusBadgeText: document.getElementById('statusBadgeText'),
    modeMicBtn: document.getElementById('modeMicBtn'),
    modeSynthBtn: document.getElementById('modeSynthBtn'),
    toggleAudioBtn: document.getElementById('toggleAudioBtn'),
    toggleAudioText: document.getElementById('toggleAudioText'),
    settingsToggleBtn: document.getElementById('settingsToggleBtn'),
    settingsPanel: document.getElementById('settingsPanel'),

    micAlertBanner: document.getElementById('micAlertBanner'),
    micAlertTitle: document.getElementById('micAlertTitle'),
    micAlertBody: document.getElementById('micAlertBody'),
    dismissMicAlert: document.getElementById('dismissMicAlert'),
    switchSynthFromAlert: document.getElementById('switchSynthFromAlert'),

    holdTimeRange: document.getElementById('holdTimeRange'),
    holdTimeReadout: document.getElementById('holdTimeReadout'),
    micGainRange: document.getElementById('micGainRange'),
    micGainReadout: document.getElementById('micGainReadout'),
    gateRange: document.getElementById('gateRange'),
    gateReadout: document.getElementById('gateReadout'),
    a4Range: document.getElementById('a4Range'),
    a4Readout: document.getElementById('a4Readout'),
    micDeviceSelect: document.getElementById('micDeviceSelect'),
    rawAudioChk: document.getElementById('rawAudioChk'),
    strictnessSelect: document.getElementById('strictnessSelect'),
    enforceSlashChk: document.getElementById('enforceSlashChk'),
    themeSelect: document.getElementById('themeSelect'),
    lowSampleRateWarn: document.getElementById('lowSampleRateWarn'),
    audioTelemetryReadout: document.getElementById('audioTelemetryReadout'),

    presetSelect: document.getElementById('presetSelect'),
    customSeqForm: document.getElementById('customSeqForm'),
    customSeqInput: document.getElementById('customSeqInput'),
    parseErrorMsg: document.getElementById('parseErrorMsg'),
    loopToggle: document.getElementById('loopToggle'),
    metroToggleBtn: document.getElementById('metroToggleBtn'),
    metroBeatDot: document.getElementById('metroBeatDot'),
    bpmSelect: document.getElementById('bpmSelect'),
    resetSeqBtn: document.getElementById('resetSeqBtn'),

    progressSummary: document.getElementById('progressSummary'),
    lapBadge: document.getElementById('lapBadge'),
    timerReadout: document.getElementById('timerReadout'),
    skipChordBtn: document.getElementById('skipChordBtn'),
    sequenceRail: document.getElementById('sequenceRail'),
    completionBanner: document.getElementById('completionBanner'),
    completionStats: document.getElementById('completionStats'),
    playAgainBtn: document.getElementById('playAgainBtn'),
    nextPresetBtn: document.getElementById('nextPresetBtn'),

    targetChordName: document.getElementById('targetChordName'),
    targetChordDesc: document.getElementById('targetChordDesc'),
    targetNotesRow: document.getElementById('targetNotesRow'),
    hearTargetBtn: document.getElementById('hearTargetBtn'),
    cycleInversionBtn: document.getElementById('cycleInversionBtn'),
    inversionLabel: document.getElementById('inversionLabel'),

    detectedChordName: document.getElementById('detectedChordName'),
    detectedBassReadout: document.getElementById('detectedBassReadout'),
    matchStatusPill: document.getElementById('matchStatusPill'),
    feedbackHint: document.getElementById('feedbackHint'),
    confidenceReadout: document.getElementById('confidenceReadout'),
    holdProgressBar: document.getElementById('holdProgressBar'),

    pianoRangeTitle: document.getElementById('pianoRangeTitle'),
    pianoRangeSelect: document.getElementById('pianoRangeSelect'),
    pianoFrame: document.getElementById('pianoFrame'),
    pianoSvg: document.getElementById('pianoSvg'),
    pianoHintText: document.getElementById('pianoHintText'),
    synthControlsBar: document.getElementById('synthControlsBar'),
    synthChordPads: document.getElementById('synthChordPads'),

    levelMeterFill: document.getElementById('levelMeterFill'),
    levelGateMarker: document.getElementById('levelGateMarker'),
    rmsReadout: document.getElementById('rmsReadout'),
    chromaCanvas: document.getElementById('chromaCanvas'),
  };

  // ===========================================================================
  // 3. PREFERENCES & CACHED THEME COLORS
  // ===========================================================================
  const themeColors = {
    border: '#1e2c44',
    muted: '#94a3b8',
    fg: '#f8fafc',
    primary: '#38bdf8',
    success: '#22c55e',
    warning: '#f59e0b',
    secondary: '#1e293b',
  };

  function readCssVar(name, fallback) {
    const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return val || fallback;
  }

  function refreshThemeColors() {
    themeColors.border = readCssVar('--card-border', '#1e2c44');
    themeColors.muted = readCssVar('--muted-foreground', '#94a3b8');
    themeColors.fg = readCssVar('--foreground', '#f8fafc');
    themeColors.primary = readCssVar('--primary', '#38bdf8');
    themeColors.success = readCssVar('--success', '#22c55e');
    themeColors.warning = readCssVar('--warning', '#f59e0b');
    themeColors.secondary = readCssVar('--secondary', '#1e293b');
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' || theme === 'light' ? theme : 'auto';
    if (state.theme === 'auto') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', state.theme);
    }
    el.themeSelect.value = state.theme;
    refreshThemeColors();
    drawChromagram();
  }

  function loadPreferences() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (typeof saved.holdTimeMs === 'number' && saved.holdTimeMs >= 150 && saved.holdTimeMs <= 750) {
        state.holdTimeMs = saved.holdTimeMs;
      }
      if (typeof saved.micGain === 'number' && saved.micGain >= 0.5 && saved.micGain <= 6.0) {
        state.micGain = saved.micGain;
      }
      if (typeof saved.gateRms === 'number' && saved.gateRms >= 0.004 && saved.gateRms <= 0.06) {
        state.gateRms = saved.gateRms;
      }
      if (typeof saved.a4Hz === 'number' && saved.a4Hz >= 432 && saved.a4Hz <= 446) {
        state.a4Hz = saved.a4Hz;
      }
      if (typeof saved.rawAudio === 'boolean') {
        state.rawAudio = saved.rawAudio;
      }
      if (saved.strictness === 'exact' || saved.strictness === 'relaxed') {
        state.strictness = saved.strictness;
      }
      if (typeof saved.enforceSlash === 'boolean') {
        state.enforceSlash = saved.enforceSlash;
      }
      if (saved.theme === 'auto' || saved.theme === 'dark' || saved.theme === 'light') {
        state.theme = saved.theme;
      }
      if (['auto', 'low', 'mid', 'high', 'full'].includes(saved.pianoRange)) {
        state.pianoRange = saved.pianoRange;
      }
    } catch {
      // Storage may be disabled in private browsing; ignore gracefully.
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        holdTimeMs: state.holdTimeMs,
        micGain: state.micGain,
        gateRms: state.gateRms,
        a4Hz: state.a4Hz,
        rawAudio: state.rawAudio,
        strictness: state.strictness,
        enforceSlash: state.enforceSlash,
        theme: state.theme,
        pianoRange: state.pianoRange,
      }));
    } catch {
      // Ignore quota or storage restriction errors.
    }
  }

  function formatMicGain(val) {
    return `${val.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1')}×`;
  }

  function syncSettingsInputs() {
    el.holdTimeRange.value = String(state.holdTimeMs);
    el.holdTimeReadout.textContent = `${state.holdTimeMs} ms`;
    el.micGainRange.value = String(state.micGain);
    el.micGainReadout.textContent = formatMicGain(state.micGain);
    const gatePct = state.gateRms * 100;
    el.gateRange.value = gatePct.toFixed(1);
    el.gateReadout.textContent = `${gatePct.toFixed(1)}%`;
    el.levelGateMarker.style.left = Math.min(98, (state.gateRms / 0.12) * 100).toFixed(1) + '%';
    el.a4Range.value = String(state.a4Hz);
    el.a4Readout.textContent = `${state.a4Hz} Hz`;
    el.rawAudioChk.checked = state.rawAudio;
    el.strictnessSelect.value = state.strictness;
    el.enforceSlashChk.checked = state.enforceSlash;
    el.themeSelect.value = state.theme;
    el.pianoRangeSelect.value = state.pianoRange;
  }

  // ===========================================================================
  // 4. SCREEN WAKE LOCK & TELEMETRY
  // ===========================================================================
  function updateAudioTelemetry() {
    if (!state.audioCtx || !state.analyser) {
      el.audioTelemetryReadout.textContent = 'Audio idle';
      el.lowSampleRateWarn.classList.add('hidden');
      return;
    }
    const sr = state.audioCtx.sampleRate;
    const srKhz = (sr / 1000).toFixed(1);
    const fft = state.analyser.fftSize;
    const parts = [`${srKhz} kHz`, `${fft}-pt FFT`];
    if (state.mode === 'mic' && state.running) {
      parts.push(state.rawAudio ? 'Raw mic' : 'Browser DSP');
    }
    if (state.wakeLock) {
      parts.push('Screen awake');
    }
    el.audioTelemetryReadout.textContent = parts.join(' · ');

    if (state.running && state.mode === 'mic' && sr <= 16000) {
      el.lowSampleRateWarn.classList.remove('hidden');
    } else {
      el.lowSampleRateWarn.classList.add('hidden');
    }
  }

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator) || !state.running || document.hidden) return;
    if (state.wakeLock) return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!state.running) {
        try { await sentinel.release(); } catch {}
        return;
      }
      state.wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        if (state.wakeLock === sentinel) {
          state.wakeLock = null;
          updateAudioTelemetry();
        }
      });
      updateAudioTelemetry();
    } catch {
      // Wake Lock may be unavailable or denied in battery saver mode.
    }
  }

  async function releaseWakeLock() {
    if (!state.wakeLock) return;
    const sentinel = state.wakeLock;
    state.wakeLock = null;
    try { await sentinel.release(); } catch {}
    updateAudioTelemetry();
  }

  // ===========================================================================
  // 5. WEB AUDIO ENGINE (HARDENED FOR CHROME MOBILE + BUILT-IN PIANO SYNTH)
  // ===========================================================================
  function ensureAudioContext() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AudioCtx();
    }

    if (!state.analyser) {
      state.analyser = state.audioCtx.createAnalyser();
      const targetFft = chooseFftSize(state.audioCtx.sampleRate);
      try {
        state.analyser.fftSize = targetFft;
      } catch {
        state.analyser.fftSize = 8192;
      }
      state.analyser.smoothingTimeConstant = 0.25;
      state.freqBuf = new Float32Array(state.analyser.frequencyBinCount);
      state.timeBuf = new Float32Array(state.analyser.fftSize);

      // Muted GainNode(0) sink keeps Chrome Mobile's MediaStream pull graph active
      // without outputting anything to speakers (zero acoustic feedback).
      state.silentSink = state.audioCtx.createGain();
      state.silentSink.gain.value = 0;
      state.analyser.connect(state.silentSink);
      state.silentSink.connect(state.audioCtx.destination);
    }

    if (!state.micGainNode) {
      state.micGainNode = state.audioCtx.createGain();
      state.micGainNode.gain.value = state.micGain;
      state.micGainNode.connect(state.analyser);
    }

    if (!state.synthBus) {
      state.synthBus = state.audioCtx.createGain();
      state.synthBus.gain.value = 0.55;
      state.synthBus.connect(state.audioCtx.destination);
    }

    updateAudioTelemetry();
    return state.audioCtx;
  }

  function applyMicGain(value) {
    state.micGain = value;
    if (state.micGainNode && state.audioCtx) {
      try {
        state.micGainNode.gain.setTargetAtTime(value, state.audioCtx.currentTime, 0.015);
      } catch {
        state.micGainNode.gain.value = value;
      }
    }
  }

  function buildMicConstraints(rawAudio, deviceId) {
    const audio = rawAudio
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      : {};
    if (deviceId) {
      audio.deviceId = { exact: deviceId };
    }
    return Object.keys(audio).length > 0 ? { audio } : { audio: true };
  }

  async function requestMicStream() {
    const primary = buildMicConstraints(state.rawAudio, state.selectedDeviceId);
    try {
      return await navigator.mediaDevices.getUserMedia(primary);
    } catch (err) {
      const name = err && err.name ? err.name : '';
      // If a previously selected device disappeared, retry on default device
      if (state.selectedDeviceId && (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'TypeError')) {
        state.selectedDeviceId = '';
        el.micDeviceSelect.value = '';
        try {
          return await navigator.mediaDevices.getUserMedia(buildMicConstraints(state.rawAudio, ''));
        } catch (err2) {
          const name2 = err2 && err2.name ? err2.name : '';
          if (name2 === 'OverconstrainedError' || name2 === 'TypeError') {
            return await navigator.mediaDevices.getUserMedia({ audio: true });
          }
          throw err2;
        }
      }
      if (name === 'OverconstrainedError' || name === 'TypeError') {
        return await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      throw err;
    }
  }

  async function refreshAudioDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(d => d.kind === 'audioinput');
      const prev = state.selectedDeviceId;

      el.micDeviceSelect.innerHTML = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = 'Default Microphone';
      el.micDeviceSelect.appendChild(defOpt);

      let foundPrev = false;
      inputs.forEach((dev, idx) => {
        if (!dev.deviceId) return;
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `Microphone ${idx + 1}`;
        if (dev.deviceId === prev) foundPrev = true;
        el.micDeviceSelect.appendChild(opt);
      });

      el.micDeviceSelect.value = foundPrev ? prev : '';
      if (!foundPrev) state.selectedDeviceId = '';
    } catch {
      // Device enumeration may be unavailable in restricted contexts.
    }
  }

  function disconnectMicNodes() {
    if (state.micSource) {
      try { state.micSource.disconnect(); } catch {}
      state.micSource = null;
    }
    if (state.micStream) {
      state.micStream.getTracks().forEach(t => {
        try { t.stop(); } catch {}
      });
      state.micStream = null;
    }
  }

  function attachMicStream(ctx, stream) {
    disconnectMicNodes();
    state.micStream = stream;
    state.micSource = ctx.createMediaStreamSource(stream);
    state.micSource.connect(state.micGainNode);

    stream.getAudioTracks().forEach(track => {
      track.addEventListener('ended', () => {
        if (state.running && state.mode === 'mic' && state.micStream === stream) {
          stopListening();
          showMicError(
            'Microphone stream interrupted',
            'Your device paused or disconnected the microphone (e.g., incoming call, another app, or headset switch). Tap Start Listening to resume.'
          );
        }
      });
    });
  }

  function classifyMicError(err, proto, isLocalFileUri, isSecure) {
    const errName = err && err.name ? err.name : 'Error';
    const errMsg = err && err.message ? err.message : String(err || '');

    if (isLocalFileUri) {
      return {
        title: `Microphone blocked on ${proto}// local file URL`,
        body: `Chrome Mobile blocks live microphone access when opening HTML files directly via ${proto}// (${errName}). Open this app from your GitHub Pages HTTPS URL (or http://localhost) for live microphone access, or use Test Piano mode below.`,
      };
    }
    if (!isSecure) {
      return {
        title: 'HTTPS required for live microphone access',
        body: `Browsers only allow microphone capture on HTTPS pages (such as GitHub Pages) or http://localhost — plain HTTP (${window.location.origin}) is blocked. Open over HTTPS or use Test Piano mode below.`,
      };
    }
    if (errName === 'NotAllowedError' || errName === 'SecurityError') {
      return {
        title: 'Microphone permission denied',
        body: `Browser returned ${errName}. Tap the site settings / lock icon in Chrome's address bar to allow Microphone for this page (and check that Chrome has Microphone permission in Android Settings), then tap Start Listening again.`,
      };
    }
    if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
      return {
        title: 'No microphone detected',
        body: 'No audio input device was found. Connect or enable a microphone, or switch to Test Piano mode below.',
      };
    }
    if (errName === 'NotReadableError' || errName === 'AbortError') {
      return {
        title: 'Microphone is busy or unavailable',
        body: `Another app or phone call may be using the microphone (${errName}). Close other audio apps and tap Start Listening again.`,
      };
    }
    return {
      title: 'Microphone access failed',
      body: `Browser returned ${errName}: ${errMsg}. Try again or switch to Test Piano mode below.`,
    };
  }

  // Play realistic multi-harmonic acoustic piano note via Web Audio.
  // When routeToAnalyser is true (Test Piano mode), the exact same FFT detector analyzes this audio!
  function triggerPianoNote(midi, durationSec = 1.25, routeToAnalyser = false, velocity = 0.22) {
    const ctx = ensureAudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    const freq = state.a4Hz * Math.pow(2, (midi - 69) / 12);

    const noteGain = ctx.createGain();
    noteGain.gain.setValueAtTime(0.0001, now);
    noteGain.gain.linearRampToValueAtTime(velocity, now + 0.014);
    noteGain.gain.exponentialRampToValueAtTime(velocity * 0.55, now + 0.25);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(6000, freq * 6.5), now);
    filter.frequency.exponentialRampToValueAtTime(Math.min(2800, freq * 3.0), now + durationSec * 0.8);

    const harmonicAmps = [1.0, 0.52, 0.26, 0.12];
    const oscs = [];
    harmonicAmps.forEach((amp, idx) => {
      const h = idx + 1;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * h * (1 + 0.00016 * h * h), now);
      const hGain = ctx.createGain();
      hGain.gain.value = amp / 1.9;
      osc.connect(hGain);
      hGain.connect(filter);
      osc.start(now);
      osc.stop(now + durationSec + 0.05);
      oscs.push(osc);
    });

    filter.connect(noteGain);
    noteGain.connect(state.synthBus);
    if (routeToAnalyser && state.analyser) {
      const tapGain = ctx.createGain();
      tapGain.gain.value = 1.25;
      noteGain.connect(tapGain);
      tapGain.connect(state.analyser);
    }
    return { oscs, noteGain };
  }

  function releaseVoiceSmoothly(voice, fadeSec = 0.10) {
    if (!voice || !state.audioCtx) return;
    const now = state.audioCtx.currentTime;
    try {
      voice.noteGain.gain.cancelScheduledValues(now);
      voice.noteGain.gain.setValueAtTime(Math.max(0.0001, voice.noteGain.gain.value), now);
      voice.noteGain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
      voice.oscs.forEach(o => { try { o.stop(now + fadeSec + 0.03); } catch {} });
    } catch {}
  }

  let activePadVoices = [];
  let pendingPadTimers = [];

  function fadeOutPadVoices() {
    for (const id of pendingPadTimers) clearTimeout(id);
    pendingPadTimers = [];
    if (!state.audioCtx || activePadVoices.length === 0) {
      activePadVoices = [];
      return;
    }
    for (const v of activePadVoices) {
      releaseVoiceSmoothly(v, 0.045);
    }
    activePadVoices = [];
  }

  function playPreviewChord(chord, routeToAnalyser = false, durationSec = 1.35) {
    if (routeToAnalyser) fadeOutPadVoices();
    const { midis } = getSuggestedPianoMidis(chord, state.inversion);
    // If mic is live and this is a speaker reference preview, briefly pause mic detection so speakers don't self-match
    if (!routeToAnalyser && state.running && state.mode === 'mic') {
      state.micMuteUntilMs = performance.now() + durationSec * 1000 + 250;
    }
    const created = [];
    midis.forEach((m, i) => {
      const timerId = setTimeout(() => {
        const voice = triggerPianoNote(m, durationSec, routeToAnalyser, 0.26 / Math.sqrt(midis.length));
        if (routeToAnalyser) created.push(voice);
      }, i * 18);
      if (routeToAnalyser) pendingPadTimers.push(timerId);
    });
    if (routeToAnalyser) activePadVoices = created;
  }

  async function startListening() {
    const seqId = ++state.startSeqId;

    // Synchronously create & unlock AudioContext inside user gesture BEFORE any await!
    const ctx = ensureAudioContext();
    const resumePromise = ctx.state === 'suspended' ? ctx.resume().catch(() => {}) : Promise.resolve();

    if (state.mode === 'mic') {
      const proto = window.location.protocol;
      const isLocalFileUri = proto === 'content:' || proto === 'file:';
      const isSecure = window.isSecureContext !== false;

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (isLocalFileUri) {
          showMicError(
            `Microphone blocked on ${proto}// local file URL`,
            `Chrome Mobile blocks live microphone access when opening HTML files directly via ${proto}//. Open this app from your GitHub Pages HTTPS URL (or http://localhost) for live microphone access, or use Test Piano mode below.`
          );
        } else if (!isSecure) {
          showMicError(
            'HTTPS required for live microphone access',
            `Browsers require HTTPS (such as GitHub Pages) or http://localhost to expose the Microphone API — plain HTTP (${window.location.origin}) is blocked. Open over HTTPS or use Test Piano mode below.`
          );
        } else {
          showMicError(
            'Microphone API unavailable in this browser',
            'This browser context does not expose navigator.mediaDevices.getUserMedia. Switch to Test Piano mode below to test live FFT chord detection.'
          );
        }
        return;
      }

      try {
        const stream = await requestMicStream();
        if (seqId !== state.startSeqId) {
          stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
          return;
        }
        await resumePromise;
        // Android Chrome permission modal can suspend AudioContext — resume again post-prompt!
        if (ctx.state !== 'running') {
          try { await ctx.resume(); } catch {}
        }
        attachMicStream(ctx, stream);
        hideMicError();
        refreshAudioDevices();
      } catch (err) {
        if (seqId !== state.startSeqId) return;
        const info = classifyMicError(err, proto, isLocalFileUri, isSecure);
        showMicError(info.title, info.body);
        return;
      }
    } else {
      hideMicError();
      // Start Synth mode immediately without awaiting, while ensuring resume runs cleanly
      resumePromise.then(() => {
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
      });
    }

    state.running = true;
    state.lastFrameMs = performance.now();
    if (!state.sessionStartMs) {
      state.sessionStartMs = state.lastFrameMs;
      state.stepStartMs = state.sessionStartMs;
    }
    updateAudioUI();
    updateAudioTelemetry();
    acquireWakeLock();
    startAnalysisLoop();
  }

  async function restartMicStreamInPlace() {
    if (!state.running || state.mode !== 'mic') return;
    const ctx = ensureAudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const seqId = ++state.startSeqId;
    try {
      const stream = await requestMicStream();
      if (seqId !== state.startSeqId || !state.running || state.mode !== 'mic') {
        stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        return;
      }
      if (ctx.state !== 'running') {
        try { await ctx.resume(); } catch {}
      }
      attachMicStream(ctx, stream);
      hideMicError();
      updateAudioTelemetry();
      refreshAudioDevices();
    } catch (err) {
      if (seqId !== state.startSeqId) return;
      const proto = window.location.protocol;
      const isLocalFileUri = proto === 'content:' || proto === 'file:';
      const info = classifyMicError(err, proto, isLocalFileUri, window.isSecureContext !== false);
      stopListening();
      showMicError(info.title, info.body);
    }
  }

  function stopListening() {
    state.startSeqId++;
    state.running = false;
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    disconnectMicNodes();
    fadeOutPadVoices();
    releaseWakeLock();

    state.holdAccumMs = 0;
    state.prevCompletedKey = null;
    state.wrongCandidateKey = null;
    state.wrongCandidateMs = 0;
    state.rms = 0;
    state.activeMidis.clear();
    state.smoothChroma.fill(0);
    el.levelMeterFill.style.width = '0%';
    el.rmsReadout.textContent = '0.0%';

    updateAudioUI();
    updateAudioTelemetry();
    renderLiveState();
    drawChromagram();
    updatePianoHighlights();
  }

  function showMicError(title, body) {
    el.micAlertTitle.textContent = title;
    el.micAlertBody.textContent = body;
    el.micAlertBanner.classList.remove('hidden');
    setStatusBadge('Mic Blocked', 'var(--warning)');
  }

  function hideMicError() {
    el.micAlertBanner.classList.add('hidden');
  }

  function setStatusBadge(label, colorVar) {
    el.statusBadgeText.textContent = label;
    el.statusDot.style.backgroundColor = colorVar;
  }

  function updateAudioUI() {
    if (state.mode === 'mic') {
      el.modeMicBtn.classList.add('is-active');
      el.modeMicBtn.setAttribute('aria-pressed', 'true');
      el.modeSynthBtn.classList.remove('is-active');
      el.modeSynthBtn.setAttribute('aria-pressed', 'false');
      el.synthControlsBar.classList.add('hidden');
      el.pianoHintText.textContent = 'Any octave or inversion on your piano works';
    } else {
      el.modeSynthBtn.classList.add('is-active');
      el.modeSynthBtn.setAttribute('aria-pressed', 'true');
      el.modeMicBtn.classList.remove('is-active');
      el.modeMicBtn.setAttribute('aria-pressed', 'false');
      el.synthControlsBar.classList.remove('hidden');
      el.pianoHintText.textContent = 'Tap piano keys (multi-touch supported) or chord pads below';
    }

    if (state.running) {
      el.toggleAudioText.textContent = state.mode === 'mic' ? 'Stop Mic' : 'Stop Detector';
      el.toggleAudioBtn.classList.remove('btn-primary');
      el.toggleAudioBtn.classList.add('btn-listening');
      setStatusBadge(state.mode === 'mic' ? 'Listening (Mic)' : 'Listening (Synth)', 'var(--success)');
    } else {
      el.toggleAudioText.textContent = state.mode === 'mic' ? 'Start Listening' : 'Start Test Mode';
      el.toggleAudioBtn.classList.add('btn-primary');
      el.toggleAudioBtn.classList.remove('btn-listening');
      if (el.micAlertBanner.classList.contains('hidden')) {
        setStatusBadge('Ready', 'var(--muted-foreground)');
      }
    }
  }

  // ===========================================================================
  // 6. REAL-TIME ANALYSIS LOOP
  // ===========================================================================
  function startAnalysisLoop() {
    if (state.rafId) cancelAnimationFrame(state.rafId);

    const tick = (now) => {
      if (!state.running) return;
      const dt = Math.min(80, Math.max(0, now - state.lastFrameMs));
      state.lastFrameMs = now;

      if (state.sessionStartMs && !state.completed) {
        el.timerReadout.textContent = ((now - state.sessionStartMs) / 1000).toFixed(1) + 's';
      }

      state.analyser.getFloatTimeDomainData(state.timeBuf);
      state.analyser.getFloatFrequencyData(state.freqBuf);

      const sampleRate = state.audioCtx.sampleRate;
      const rms = computeWindowRms(state.timeBuf, sampleRate);
      state.rms = rms;

      const activeGate = state.mode === 'synth' ? 0.004 : state.gateRms;
      const micPreviewMuted = state.mode === 'mic' && now < state.micMuteUntilMs;

      const meterPct = Math.min(100, (rms / 0.12) * 100);
      el.levelMeterFill.style.width = meterPct.toFixed(1) + '%';
      el.rmsReadout.textContent = (rms * 100).toFixed(1) + '%';
      el.levelGateMarker.style.left = Math.min(98, (activeGate / 0.12) * 100).toFixed(1) + '%';

      if (!micPreviewMuted && rms >= activeGate) {
        if (state.needReattack) {
          if (rms > state.peakRmsSinceAdvance) state.peakRmsSinceAdvance = rms;
          if (rms < state.peakRmsSinceAdvance * 0.55) {
            state.reattackReady = true;
          } else if (state.reattackReady && rms > state.peakRmsSinceAdvance * 0.72) {
            state.needReattack = false;
            state.reattackReady = false;
          }
        }

        const chromaRes = extractChroma(
          state.freqBuf,
          sampleRate,
          state.analyser.fftSize,
          state.a4Hz
        );

        for (let pc = 0; pc < 12; pc++) {
          state.smoothChroma[pc] = state.smoothChroma[pc] * 0.45 + chromaRes.chroma[pc] * 0.55;
        }
        state.activeMidis = chromaRes.activeMidis;
        state.lastLowestBassPc = chromaRes.lowestBassPc;
        state.lastLowestBassMidi = chromaRes.lowestBassMidi;

        const detection = detectChordFromChroma(chromaRes);
        state.lastDetection = detection;

        if (!state.completed && state.sequence.length > 0) {
          const target = state.sequence[state.stepIndex];
          const res = chordMatchesTarget(
            detection,
            target,
            chromaRes.lowestBassPc,
            state.strictness,
            state.enforceSlash
          );

          if (res.match && !state.needReattack) {
            state.prevCompletedKey = null;
            state.wrongCandidateKey = null;
            state.wrongCandidateMs = 0;
            state.holdAccumMs += dt;
            state.lastWrongKey = null;
            if (state.holdAccumMs >= state.holdTimeMs) {
              advanceStep(now, false);
            }
          } else {
            state.holdAccumMs = Math.max(0, state.holdAccumMs - dt * 1.8);
            const detKey = detection.best ? detection.best.chord.key : null;
            if (detKey && state.prevCompletedKey && detKey === state.prevCompletedKey) {
              // Ignore trailing release of the chord that just completed the previous step
              state.wrongCandidateKey = null;
              state.wrongCandidateMs = 0;
            } else if (res.reason === 'wrong_chord' && detKey && detection.confidence >= 0.58) {
              state.prevCompletedKey = null;
              const wrongKey = `${state.stepIndex}:${detKey}`;
              if (state.wrongCandidateKey === wrongKey) {
                state.wrongCandidateMs += dt;
              } else {
                state.wrongCandidateKey = wrongKey;
                state.wrongCandidateMs = dt;
              }
              if (state.wrongCandidateMs >= 180 && state.lastWrongKey !== wrongKey) {
                state.lastWrongKey = wrongKey;
                state.wrongChordEvents++;
              }
            } else {
              state.wrongCandidateKey = null;
              state.wrongCandidateMs = 0;
            }
          }
        }
      } else {
        for (let pc = 0; pc < 12; pc++) state.smoothChroma[pc] *= 0.80;
        state.activeMidis.clear();
        state.lastDetection = null;
        state.lastLowestBassPc = -1;
        state.lastLowestBassMidi = -1;
        state.holdAccumMs = Math.max(0, state.holdAccumMs - dt * 2.2);
        state.prevCompletedKey = null;
        state.wrongCandidateKey = null;
        state.wrongCandidateMs = 0;
        if (state.needReattack && !micPreviewMuted) {
          state.needReattack = false;
          state.reattackReady = false;
        }
      }

      renderLiveState(micPreviewMuted);
      drawChromagram();
      updatePianoHighlights();

      state.rafId = requestAnimationFrame(tick);
    };

    state.rafId = requestAnimationFrame(tick);
  }

  function advanceStep(now, fromManualSkip = false) {
    const elapsed = state.stepStartMs ? (now - state.stepStartMs) / 1000 : 0;
    state.stepTimes[state.stepIndex] = elapsed;
    const prevChord = state.sequence[state.stepIndex];
    const completedKey = !fromManualSkip
      ? ((state.lastDetection && state.lastDetection.best && state.lastDetection.best.chord.key) ||
          `${prevChord.root}:${prevChord.typeId}`)
      : null;

    state.holdAccumMs = 0;
    state.lastWrongKey = null;
    state.wrongCandidateKey = null;
    state.wrongCandidateMs = 0;

    if (state.stepIndex + 1 < state.sequence.length) {
      state.stepIndex++;
      state.stepStartMs = now;
      const nextChord = state.sequence[state.stepIndex];
      if (nextChord.root === prevChord.root && nextChord.typeId === prevChord.typeId && nextChord.slashBassPc === prevChord.slashBassPc) {
        state.needReattack = true;
        state.reattackReady = false;
        state.peakRmsSinceAdvance = state.rms;
        state.prevCompletedKey = null;
      } else {
        state.needReattack = false;
        state.prevCompletedKey = completedKey;
      }
      renderSequenceRail();
      renderTargetChord(true);
    } else if (state.loop) {
      state.lapCount++;
      state.stepIndex = 0;
      state.stepStartMs = now;
      const nextChord = state.sequence[0];
      if (nextChord.root === prevChord.root && nextChord.typeId === prevChord.typeId && nextChord.slashBassPc === prevChord.slashBassPc) {
        state.needReattack = true;
        state.reattackReady = false;
        state.peakRmsSinceAdvance = state.rms;
        state.prevCompletedKey = null;
      } else {
        state.needReattack = false;
        state.prevCompletedKey = completedKey;
      }
      el.lapBadge.classList.remove('hidden');
      el.lapBadge.textContent = `Lap ${state.lapCount}`;
      renderSequenceRail();
      renderTargetChord(true);
    } else {
      state.completed = true;
      state.prevCompletedKey = null;
      renderSequenceRail();
      showCompletionSummary(now);
    }
  }

  function showCompletionSummary(now) {
    const totalSec = state.sessionStartMs ? (now - state.sessionStartMs) / 1000 : 0;
    const validTimes = state.stepTimes.filter(t => typeof t === 'number' && t >= 0);
    const avgSec = validTimes.length ? validTimes.reduce((a, b) => a + b, 0) / validTimes.length : 0;
    let slowestIdx = -1;
    let slowestVal = -1;
    state.stepTimes.forEach((t, i) => {
      if (typeof t === 'number' && t > slowestVal) { slowestVal = t; slowestIdx = i; }
    });
    const slowestText = slowestIdx >= 0
      ? ` · Slowest: ${state.sequence[slowestIdx].displayName} (${slowestVal.toFixed(1)}s)`
      : '';
    el.completionStats.textContent =
      `${state.sequence.length} chords in ${totalSec.toFixed(1)}s (avg ${avgSec.toFixed(1)}s/chord)${slowestText} · Misplays: ${state.wrongChordEvents}`;
    el.completionBanner.classList.remove('hidden');
    el.matchStatusPill.textContent = 'Finished!';
    el.matchStatusPill.style.backgroundColor = 'var(--success)';
    el.matchStatusPill.style.color = 'var(--success-foreground)';
  }

  // ===========================================================================
  // 7. UI RENDERING (SEQUENCE RAIL, TARGET PANEL, LIVE STATE)
  // ===========================================================================
  function renderSequenceRail() {
    el.sequenceRail.innerHTML = '';
    const total = state.sequence.length;
    el.progressSummary.textContent = state.completed
      ? `Completed ${total} of ${total} chords`
      : `Step ${state.stepIndex + 1} of ${total}`;

    state.sequence.forEach((ch, idx) => {
      const isDone = state.completed || idx < state.stepIndex;
      const isCurrent = !state.completed && idx === state.stepIndex;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.step = String(idx);
      btn.className = 'step-card ' + (isCurrent ? 'is-current' : isDone ? 'is-done' : 'is-upcoming');

      const topRow = document.createElement('div');
      topRow.className = 'step-top';
      topRow.innerHTML = `<span class="mono">${idx + 1}</span>` +
        (isDone
          ? `<span class="step-check">✓</span>`
          : isCurrent
            ? `<span class="step-dot"></span>`
            : '');

      const chordEl = document.createElement('div');
      chordEl.className = 'step-chord';
      chordEl.textContent = ch.displayName;

      const subEl = document.createElement('div');
      subEl.className = 'step-sub mono tabular';
      subEl.textContent = isDone && typeof state.stepTimes[idx] === 'number'
        ? state.stepTimes[idx].toFixed(1) + 's'
        : isCurrent ? 'Now' : 'Next';

      btn.appendChild(topRow);
      btn.appendChild(chordEl);
      btn.appendChild(subEl);

      if (isCurrent) {
        const progTrack = document.createElement('div');
        progTrack.className = 'step-mini-track';
        const progFill = document.createElement('div');
        progFill.id = 'activeStepMiniBar';
        progFill.className = 'step-mini-fill';
        progFill.style.width = '0%';
        progTrack.appendChild(progFill);
        btn.appendChild(progTrack);
      }

      btn.addEventListener('click', () => {
        state.stepIndex = idx;
        state.completed = false;
        state.holdAccumMs = 0;
        state.needReattack = false;
        state.prevCompletedKey = null;
        state.wrongCandidateKey = null;
        state.wrongCandidateMs = 0;
        state.stepStartMs = performance.now();
        el.completionBanner.classList.add('hidden');
        renderSequenceRail();
        renderTargetChord(false);
        updatePianoHighlights();
        drawChromagram();
      });

      el.sequenceRail.appendChild(btn);

      if (isCurrent) {
        requestAnimationFrame(() => {
          try {
            btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
          } catch {}
        });
      }
    });
  }

  function renderTargetChord(animatePop = false) {
    const target = state.sequence[state.stepIndex];
    if (!target) return;

    el.targetChordName.textContent = target.displayName;
    el.targetChordDesc.textContent = target.desc;

    if (animatePop) {
      el.targetChordName.classList.remove('pop-match');
      void el.targetChordName.offsetWidth;
      el.targetChordName.classList.add('pop-match');
    }

    const invNames = ['Root pos', '1st inv', '2nd inv', '3rd inv'];
    el.inversionLabel.textContent = invNames[state.inversion % target.intervals.length];

    el.targetNotesRow.innerHTML = '';
    let pcs = [...target.pitchClasses];
    if (target.slashBassPc !== null) {
      pcs = [target.slashBassPc, ...pcs.filter(pc => pc !== target.slashBassPc)];
    }

    pcs.forEach((pc, idx) => {
      const badge = document.createElement('span');
      badge.dataset.pc = String(pc);
      badge.className = 'target-note-pill mono';
      const name = formatPc(pc, target.preferFlats || state.preferFlats);
      const role = target.slashBassPc === pc && idx === 0
        ? 'Bass'
        : pc === target.root ? 'Root' : '';
      badge.innerHTML = `<span>${name}</span>${role ? `<span class="target-note-role">${role}</span>` : ''}`;
      el.targetNotesRow.appendChild(badge);
    });

    ensurePianoForCurrentRange();
    renderSynthPads();
    updatePianoHighlights();
  }

  function renderLiveState(micPreviewMuted = false) {
    const target = state.sequence[state.stepIndex];
    const holdPct = Math.min(100, (state.holdAccumMs / state.holdTimeMs) * 100);
    el.holdProgressBar.style.width = holdPct.toFixed(0) + '%';
    const miniBar = document.getElementById('activeStepMiniBar');
    if (miniBar) miniBar.style.width = holdPct.toFixed(0) + '%';

    const pills = el.targetNotesRow.querySelectorAll('.target-note-pill');
    pills.forEach(pill => {
      const pc = Number(pill.dataset.pc);
      const heard = state.running && state.smoothChroma[pc] >= 0.30;
      if (heard) {
        pill.style.borderColor = 'var(--success)';
        pill.style.backgroundColor = 'var(--success)';
        pill.style.color = 'var(--success-foreground)';
      } else {
        pill.style.borderColor = 'var(--border)';
        pill.style.backgroundColor = 'var(--card)';
        pill.style.color = 'var(--foreground)';
      }
    });

    if (!state.running) {
      el.detectedChordName.textContent = '—';
      el.detectedChordName.style.color = 'var(--muted-foreground)';
      el.detectedBassReadout.textContent = '';
      el.confidenceReadout.textContent = '0%';
      el.matchStatusPill.textContent = state.mode === 'mic' ? 'Tap Start Listening' : 'Tap Start Test Mode';
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--muted-foreground)';
      el.feedbackHint.textContent = state.mode === 'mic'
        ? 'Tap Start Listening, then play the chord on your piano.'
        : 'Tap Start Test Mode, then play piano keys or chord pads below.';
      return;
    }

    if (state.completed) return;

    if (micPreviewMuted) {
      el.detectedChordName.textContent = '…';
      el.detectedChordName.style.color = 'var(--muted-foreground)';
      el.matchStatusPill.textContent = 'Playing reference';
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--muted-foreground)';
      el.feedbackHint.textContent = 'Mic paused briefly during chord preview';
      return;
    }

    const det = state.lastDetection;
    const useFlats = (target && target.preferFlats) || state.preferFlats;

    if (state.lastLowestBassPc !== -1) {
      const oct = Math.floor(state.lastLowestBassMidi / 12) - 1;
      el.detectedBassReadout.textContent = `Bass: ${formatPc(state.lastLowestBassPc, useFlats)}${oct}`;
    } else {
      el.detectedBassReadout.textContent = '';
    }

    if (!det) {
      el.detectedChordName.textContent = '—';
      el.detectedChordName.style.color = 'var(--muted-foreground)';
      el.confidenceReadout.textContent = '0%';
      el.matchStatusPill.textContent = state.needReattack ? `Re-strike ${target.displayName}` : 'Listening…';
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--muted-foreground)';
      el.feedbackHint.textContent = state.needReattack
        ? `Lift and play ${target.displayName} again for the next step.`
        : `Play ${target.displayName} clearly on your piano.`;
      return;
    }

    if (det.isSingleNote || !det.best) {
      el.detectedChordName.textContent = '…';
      el.detectedChordName.style.color = 'var(--muted-foreground)';
      el.confidenceReadout.textContent = '0%';
      el.matchStatusPill.textContent = 'Play full chord';
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--muted-foreground)';
      el.feedbackHint.textContent = 'Hearing a single note — press all notes of the chord together.';
      return;
    }

    const detChord = det.best.chord;
    const detName = formatPc(detChord.root, useFlats) + detChord.label;
    el.detectedChordName.textContent = detName;
    el.confidenceReadout.textContent = `${Math.round(det.confidence * 100)}%`;

    const matchRes = chordMatchesTarget(det, target, state.lastLowestBassPc, state.strictness, state.enforceSlash);

    if (matchRes.match && state.needReattack) {
      el.detectedChordName.style.color = 'var(--primary)';
      el.matchStatusPill.textContent = `Re-strike ${target.displayName}`;
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--foreground)';
      el.feedbackHint.textContent = 'Same chord twice in a row — release briefly and strike again.';
    } else if (matchRes.match) {
      el.detectedChordName.style.color = 'var(--success)';
      el.matchStatusPill.textContent = `Holding ${Math.round(holdPct)}%`;
      el.matchStatusPill.style.backgroundColor = 'var(--success)';
      el.matchStatusPill.style.color = 'var(--success-foreground)';
      el.feedbackHint.textContent = `Great ${target.displayName}! Hold steady to lock in…`;
    } else if (state.prevCompletedKey && detChord.key === state.prevCompletedKey) {
      el.detectedChordName.style.color = 'var(--primary)';
      el.matchStatusPill.textContent = `Next: ${target.displayName}`;
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--foreground)';
      el.feedbackHint.textContent = `Great! Release ${detName} and play ${target.displayName}.`;
    } else if (matchRes.reason === 'wrong_bass') {
      el.detectedChordName.style.color = 'var(--warning)';
      el.matchStatusPill.textContent = 'Check bass note';
      el.matchStatusPill.style.backgroundColor = 'var(--warning)';
      el.matchStatusPill.style.color = 'var(--warning-foreground)';
      const wantBass = formatPc(target.slashBassPc, useFlats);
      el.feedbackHint.textContent = `Chord matches, but lowest note should be ${wantBass}.`;
    } else if (det.confidence < 0.44) {
      el.detectedChordName.style.color = 'var(--muted-foreground)';
      el.matchStatusPill.textContent = 'Unclear chord';
      el.matchStatusPill.style.backgroundColor = 'var(--secondary)';
      el.matchStatusPill.style.color = 'var(--muted-foreground)';
      el.feedbackHint.textContent = 'Press all chord keys evenly and lift the sustain pedal.';
    } else {
      el.detectedChordName.style.color = 'var(--warning)';
      el.matchStatusPill.textContent = 'Wrong chord';
      el.matchStatusPill.style.backgroundColor = 'var(--warning)';
      el.matchStatusPill.style.color = 'var(--warning-foreground)';
      const missing = target.pitchClasses
        .filter(pc => state.smoothChroma[pc] < 0.28)
        .map(pc => formatPc(pc, useFlats));
      el.feedbackHint.textContent = missing.length
        ? `Heard ${detName} instead of ${target.displayName} — missing ${missing.join(', ')}.`
        : `Heard ${detName} — target is ${target.displayName}.`;
    }
  }

  // ===========================================================================
  // 8. INTERACTIVE MULTI-TOUCH PIANO KEYBOARD SVG (SMART RANGE + FULL C3..E5)
  // ===========================================================================
  const PIANO_MIN_MIDI = 48; // C3
  const PIANO_MAX_MIDI = 76; // E5
  const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
  const ALL_WHITE_MIDIS = [];
  for (let m = PIANO_MIN_MIDI; m <= PIANO_MAX_MIDI; m++) {
    if (!IS_BLACK[m % 12]) ALL_WHITE_MIDIS.push(m);
  }

  const pianoKeyElements = new Map();
  const activePointerKeys = new Map(); // pointerId -> { midi, voice, g, startMs }

  function midiToLabel(midi) {
    return `${SHARP_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
  }

  function computePianoBounds() {
    const isNarrow = window.innerWidth < 640;
    const mode = state.pianoRange;

    if (mode === 'full' || (mode === 'auto' && !isNarrow)) {
      return {
        startMidi: PIANO_MIN_MIDI,
        endMidi: PIANO_MAX_MIDI,
        wideScroll: mode === 'full' && isNarrow,
      };
    }
    if (mode === 'low') return { startMidi: 48, endMidi: 65, wideScroll: false };  // C3..F4 (11 white keys)
    if (mode === 'mid') return { startMidi: 53, endMidi: 71, wideScroll: false };  // F3..B4 (11 white keys)
    if (mode === 'high') return { startMidi: 59, endMidi: 76, wideScroll: false }; // B3..E5 (11 white keys)

    // Auto fit on narrow mobile viewport: pick 11 white keys covering all target chord notes
    const target = state.sequence[state.stepIndex];
    const suggested = target ? getSuggestedPianoMidis(target, state.inversion) : { midis: [60, 64, 67] };
    const midis = suggested.midis.length ? suggested.midis : [60, 64, 67];
    const minM = Math.min(...midis);
    const maxM = Math.max(...midis);

    let loIdx = 0;
    for (let i = 0; i < ALL_WHITE_MIDIS.length; i++) {
      if (ALL_WHITE_MIDIS[i] <= minM) loIdx = i;
    }
    let hiIdx = ALL_WHITE_MIDIS.length - 1;
    for (let i = ALL_WHITE_MIDIS.length - 1; i >= 0; i--) {
      if (ALL_WHITE_MIDIS[i] >= maxM) hiIdx = i;
    }

    const span = hiIdx - loIdx + 1;
    const win = Math.min(ALL_WHITE_MIDIS.length, Math.max(11, span + 1));
    const center = Math.floor((loIdx + hiIdx) / 2);
    let startIdx = Math.max(0, Math.min(ALL_WHITE_MIDIS.length - win, center - Math.floor(win / 2)));
    if (startIdx > loIdx) startIdx = loIdx;
    if (startIdx + win - 1 < hiIdx) startIdx = Math.max(0, hiIdx - win + 1);

    return {
      startMidi: ALL_WHITE_MIDIS[startIdx],
      endMidi: ALL_WHITE_MIDIS[startIdx + win - 1],
      wideScroll: false,
    };
  }

  function releasePointerKey(pointerId) {
    const entry = activePointerKeys.get(pointerId);
    if (!entry) return;
    activePointerKeys.delete(pointerId);
    entry.g.classList.remove('is-pressed');

    const elapsedMs = performance.now() - entry.startMs;
    const minTailMs = state.mode === 'synth' ? 680 : 420;
    if (elapsedMs >= minTailMs) {
      releaseVoiceSmoothly(entry.voice, 0.11);
    } else {
      const waitMs = minTailMs - elapsedMs;
      setTimeout(() => releaseVoiceSmoothly(entry.voice, 0.14), waitMs);
    }
  }

  function handlePianoKeyPress(midi, sustainSec = 1.25) {
    if (state.mode === 'synth') {
      if (!state.running) startListening();
      return triggerPianoNote(midi, sustainSec, true, 0.25);
    }
    if (state.running) state.micMuteUntilMs = performance.now() + 900;
    return triggerPianoNote(midi, Math.min(1.0, sustainSec), false, 0.22);
  }

  function ensurePianoForCurrentRange() {
    const bounds = computePianoBounds();
    const key = `${bounds.startMidi}:${bounds.endMidi}:${bounds.wideScroll ? 1 : 0}`;
    if (state.pianoBoundsKey === key) return;
    state.pianoBoundsKey = key;

    el.pianoFrame.classList.toggle('is-wide-scroll', bounds.wideScroll);
    el.pianoRangeTitle.textContent = `Piano (${midiToLabel(bounds.startMidi)}–${midiToLabel(bounds.endMidi)})`;
    buildPianoSvg(bounds.startMidi, bounds.endMidi);
  }

  function buildPianoSvg(startMidi, endMidi) {
    // Release any active pointer notes before rebuilding keys
    for (const pid of [...activePointerKeys.keys()]) releasePointerKey(pid);

    const svg = el.pianoSvg;
    svg.innerHTML = '';
    pianoKeyElements.clear();

    const whiteMidis = [];
    for (let m = startMidi; m <= endMidi; m++) {
      if (!IS_BLACK[m % 12]) whiteMidis.push(m);
    }

    const whiteW = 46;
    const totalW = whiteMidis.length * whiteW;
    const whiteH = 152;
    const blackW = whiteW * 0.62;
    const blackH = 92;
    const labelFontSize = whiteMidis.length <= 12 ? 15 : 13;

    svg.setAttribute('viewBox', `0 0 ${totalW} 156`);

    const ns = 'http://www.w3.org/2000/svg';
    const whiteGroup = document.createElementNS(ns, 'g');
    const blackGroup = document.createElementNS(ns, 'g');

    const whiteXByMidi = new Map();

    const wireKeyPointers = (g, midi) => {
      g.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { g.setPointerCapture(e.pointerId); } catch {}
        const voice = handlePianoKeyPress(midi, 2.4);
        g.classList.add('is-pressed');
        activePointerKeys.set(e.pointerId, { midi, voice, g, startMs: performance.now() });
      });
      g.addEventListener('pointerup', (e) => releasePointerKey(e.pointerId));
      g.addEventListener('pointercancel', (e) => releasePointerKey(e.pointerId));
      g.addEventListener('lostpointercapture', (e) => releasePointerKey(e.pointerId));
    };

    whiteMidis.forEach((midi, idx) => {
      const x = idx * whiteW;
      whiteXByMidi.set(midi, x);

      const g = document.createElementNS(ns, 'g');
      g.classList.add('piano-key');
      g.dataset.midi = String(midi);

      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', (x + 1).toFixed(2));
      rect.setAttribute('y', '2');
      rect.setAttribute('width', (whiteW - 2).toFixed(2));
      rect.setAttribute('height', String(whiteH));
      rect.setAttribute('rx', '5');
      rect.setAttribute('stroke', 'var(--piano-white-stroke)');
      rect.setAttribute('stroke-width', '1.2');
      rect.setAttribute('fill', 'var(--piano-white)');

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', (x + whiteW / 2).toFixed(2));
      dot.setAttribute('cy', String(whiteH - 36));
      dot.setAttribute('r', '5.5');
      dot.setAttribute('fill', 'transparent');

      const label = document.createElementNS(ns, 'text');
      label.setAttribute('x', (x + whiteW / 2).toFixed(2));
      label.setAttribute('y', String(whiteH - 12));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-size', String(labelFontSize));
      label.setAttribute('font-weight', '700');
      label.setAttribute('fill', 'var(--piano-white-label)');
      const noteName = SHARP_NAMES[midi % 12];
      label.textContent = midi % 12 === 0 ? `C${Math.floor(midi / 12) - 1}` : noteName;

      g.appendChild(rect);
      g.appendChild(dot);
      g.appendChild(label);
      whiteGroup.appendChild(g);
      pianoKeyElements.set(midi, { rect, dot, label, isBlack: false });

      wireKeyPointers(g, midi);
    });

    for (let m = startMidi; m <= endMidi; m++) {
      if (!IS_BLACK[m % 12]) continue;
      const prevWhiteX = whiteXByMidi.get(m - 1);
      if (prevWhiteX === undefined) continue;
      const x = prevWhiteX + whiteW - blackW / 2;

      const g = document.createElementNS(ns, 'g');
      g.classList.add('piano-key');
      g.dataset.midi = String(m);

      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', x.toFixed(2));
      rect.setAttribute('y', '2');
      rect.setAttribute('width', blackW.toFixed(2));
      rect.setAttribute('height', String(blackH));
      rect.setAttribute('rx', '4');
      rect.setAttribute('stroke', 'var(--piano-black-stroke)');
      rect.setAttribute('stroke-width', '1');
      rect.setAttribute('fill', 'var(--piano-black)');

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', (x + blackW / 2).toFixed(2));
      dot.setAttribute('cy', String(blackH - 28));
      dot.setAttribute('r', '4.5');
      dot.setAttribute('fill', 'transparent');

      const label = document.createElementNS(ns, 'text');
      label.setAttribute('x', (x + blackW / 2).toFixed(2));
      label.setAttribute('y', String(blackH - 9));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('font-size', String(Math.max(12, labelFontSize - 2)));
      label.setAttribute('font-weight', '700');
      label.setAttribute('fill', 'var(--piano-black-label)');
      label.textContent = '';

      g.appendChild(rect);
      g.appendChild(dot);
      g.appendChild(label);
      blackGroup.appendChild(g);
      pianoKeyElements.set(m, { rect, dot, label, isBlack: true });

      wireKeyPointers(g, m);
    }

    svg.appendChild(whiteGroup);
    svg.appendChild(blackGroup);
  }

  function updatePianoHighlights() {
    const target = state.sequence[state.stepIndex];
    const useFlats = (target && target.preferFlats) || state.preferFlats;
    const suggested = target ? getSuggestedPianoMidis(target, state.inversion) : { midis: [] };
    const targetMidiSet = new Set(suggested.midis);
    const targetPcSet = target ? target.pcSet : new Set();

    pianoKeyElements.forEach((parts, midi) => {
      const pc = midi % 12;
      const isTargetKey = targetMidiSet.has(midi);
      const isHeardExact = state.running && state.activeMidis.has(midi);
      const isHeardPc = state.running && state.smoothChroma[pc] >= 0.34;
      const isCorrectNote = targetPcSet.has(pc);

      if (isTargetKey && (isHeardExact || isHeardPc)) {
        parts.rect.setAttribute('fill', 'var(--success)');
        parts.dot.setAttribute('fill', 'var(--success-foreground)');
        parts.label.setAttribute('fill', 'var(--success-foreground)');
        parts.label.textContent = formatPc(pc, useFlats);
      } else if (isHeardExact && isCorrectNote) {
        parts.rect.setAttribute('fill', 'var(--success)');
        parts.dot.setAttribute('fill', 'transparent');
        parts.label.setAttribute('fill', 'var(--success-foreground)');
        parts.label.textContent = formatPc(pc, useFlats);
      } else if (isHeardExact && !isCorrectNote) {
        parts.rect.setAttribute('fill', 'var(--warning)');
        parts.dot.setAttribute('fill', 'transparent');
        parts.label.setAttribute('fill', 'var(--warning-foreground)');
        parts.label.textContent = formatPc(pc, useFlats);
      } else if (isTargetKey) {
        parts.rect.setAttribute('fill', 'var(--primary)');
        parts.dot.setAttribute('fill', 'var(--primary-foreground)');
        parts.label.setAttribute('fill', 'var(--primary-foreground)');
        parts.label.textContent = formatPc(pc, useFlats);
      } else {
        parts.rect.setAttribute('fill', parts.isBlack ? 'var(--piano-black)' : 'var(--piano-white)');
        parts.dot.setAttribute('fill', 'transparent');
        parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-black-label)' : 'var(--piano-white-label)');
        parts.label.textContent = parts.isBlack
          ? ''
          : (pc === 0 ? `C${Math.floor(midi / 12) - 1}` : SHARP_NAMES[pc]);
      }
    });
  }

  function renderSynthPads() {
    el.synthChordPads.innerHTML = '';
    const seen = new Set();
    const padChords = [];
    for (const ch of state.sequence) {
      if (!seen.has(ch.displayName)) {
        seen.add(ch.displayName);
        padChords.push(ch);
      }
    }
    ['Am', 'Dm', 'E7', 'F#m'].forEach(tok => {
      if (!seen.has(tok) && padChords.length < 10) {
        const parsed = parseChordToken(tok);
        if (parsed) { seen.add(tok); padChords.push(parsed); }
      }
    });

    const currentTarget = state.sequence[state.stepIndex];
    padChords.forEach(ch => {
      const isCurrent = currentTarget && ch.displayName === currentTarget.displayName;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'synth-pad-btn' + (isCurrent ? ' is-target' : '');
      btn.textContent = ch.displayName;
      btn.addEventListener('click', () => {
        // Synchronously unlock & start Synth mode on first tap
        if (!state.running) startListening();
        playPreviewChord(ch, true, 1.35);
      });
      el.synthChordPads.appendChild(btn);
    });
  }

  // ===========================================================================
  // 9. CHROMAGRAM CANVAS (CACHED THEME COLORS + RESIZE-AWARE)
  // ===========================================================================
  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawChromagram() {
    const canvas = el.chromaCanvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    const cw = rect.width;
    const ch = rect.height;
    ctx.clearRect(0, 0, cw, ch);

    const padTop = 8;
    const padBottom = 26;
    const padX = 6;
    const plotH = Math.max(20, ch - padTop - padBottom);
    const plotW = cw - padX * 2;
    const slotW = plotW / 12;
    const barW = Math.max(12, Math.min(40, slotW * 0.62));

    const threshY = padTop + plotH * (1 - 0.30);
    ctx.strokeStyle = themeColors.border;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padX, threshY);
    ctx.lineTo(cw - padX, threshY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.moveTo(padX, padTop + plotH);
    ctx.lineTo(cw - padX, padTop + plotH);
    ctx.stroke();

    const target = state.sequence[state.stepIndex];
    const targetPcSet = target ? target.pcSet : new Set();
    const useFlats = (target && target.preferFlats) || state.preferFlats;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let pc = 0; pc < 12; pc++) {
      const cx = padX + slotW * (pc + 0.5);
      const bx = cx - barW / 2;
      const val = Math.max(0, Math.min(1, state.smoothChroma[pc]));
      const isTarget = targetPcSet.has(pc);

      ctx.fillStyle = themeColors.secondary;
      ctx.globalAlpha = isTarget ? 0.55 : 0.25;
      roundRect(ctx, bx, padTop, barW, plotH, 5);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (val > 0.01) {
        const bh = Math.max(3, val * plotH);
        const by = padTop + plotH - bh;
        ctx.fillStyle = isTarget
          ? (val >= 0.30 ? themeColors.success : themeColors.primary)
          : (val >= 0.32 ? themeColors.warning : themeColors.muted);
        roundRect(ctx, bx, by, barW, bh, 5);
        ctx.fill();
      }

      if (isTarget) {
        ctx.fillStyle = val >= 0.30 ? themeColors.success : themeColors.primary;
        ctx.beginPath();
        ctx.arc(cx, padTop + plotH + 6, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = isTarget ? '600 12px system-ui, sans-serif' : '500 12px system-ui, sans-serif';
      ctx.fillStyle = isTarget ? themeColors.fg : themeColors.muted;
      ctx.fillText(formatPc(pc, useFlats), cx, padTop + plotH + 18);
    }

    ctx.restore();
  }

  // ===========================================================================
  // 10. METRONOME
  // ===========================================================================
  function playMetroClick(accent) {
    const ctx = ensureAudioContext();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    g.gain.setValueAtTime(accent ? 0.10 : 0.06, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    osc.connect(g);
    g.connect(ctx.destination); // Never connected to AnalyserNode
    osc.start(now);
    osc.stop(now + 0.05);
  }

  function toggleMetronome() {
    state.metroOn = !state.metroOn;
    if (state.metroTimer) { clearInterval(state.metroTimer); state.metroTimer = null; }
    if (state.metroOn) {
      state.metroBeat = 0;
      const beatFn = () => {
        const isDownbeat = state.metroBeat % 4 === 0;
        playMetroClick(isDownbeat);
        el.metroBeatDot.style.backgroundColor = isDownbeat ? 'var(--primary)' : 'var(--success)';
        setTimeout(() => {
          if (state.metroOn) el.metroBeatDot.style.backgroundColor = 'var(--muted-foreground)';
        }, 110);
        state.metroBeat++;
      };
      beatFn();
      state.metroTimer = setInterval(beatFn, Math.round(60000 / state.bpm));
      el.metroToggleBtn.style.borderColor = 'var(--primary)';
    } else {
      el.metroBeatDot.style.backgroundColor = 'var(--muted-foreground)';
      el.metroToggleBtn.style.borderColor = 'var(--border)';
    }
  }

  // ===========================================================================
  // 11. PROGRESSION LOADING & RESET
  // ===========================================================================
  function loadSequence(seqStr, fromPresetId = null) {
    const { chords, invalid } = parseSequenceString(seqStr);
    if (invalid.length > 0 || chords.length === 0) {
      el.parseErrorMsg.textContent = chords.length === 0
        ? invalid[0]
        : `Could not recognize chord(s): ${invalid.join(', ')}. Supported: C, Cm, C7, Cmaj7, Cm7, Cdim, Caug, Csus2, Csus4, Cadd9, C6, C/E.`;
      el.parseErrorMsg.classList.remove('hidden');
      return false;
    }
    el.parseErrorMsg.classList.add('hidden');
    state.sequence = chords;
    state.preferFlats = chords.some(c => c.preferFlats);
    el.customSeqInput.value = chords.map(c => c.displayName).join(' ');
    if (fromPresetId) el.presetSelect.value = fromPresetId;
    resetProgress();
    return true;
  }

  function resetProgress() {
    state.stepIndex = 0;
    state.completed = false;
    state.lapCount = 1;
    state.stepTimes = [];
    state.wrongChordEvents = 0;
    state.lastWrongKey = null;
    state.prevCompletedKey = null;
    state.wrongCandidateKey = null;
    state.wrongCandidateMs = 0;
    state.holdAccumMs = 0;
    state.needReattack = false;
    state.sessionStartMs = state.running ? performance.now() : null;
    state.stepStartMs = state.sessionStartMs;
    el.timerReadout.textContent = '0.0s';
    el.lapBadge.classList.add('hidden');
    el.completionBanner.classList.add('hidden');
    renderSequenceRail();
    renderTargetChord(false);
    renderLiveState();
    drawChromagram();
  }

  // ===========================================================================
  // 12. LIFECYCLE RECOVERY (CHROME MOBILE TAB SWITCH / FOCUS / DEVICECHANGE)
  // ===========================================================================
  function handleVisibilityOrFocus() {
    if (document.hidden || !state.running) return;
    state.lastFrameMs = performance.now();

    if (state.audioCtx && state.audioCtx.state !== 'running') {
      state.audioCtx.resume().catch(() => {});
    }

    if (state.mode === 'mic' && state.micStream) {
      const tracks = state.micStream.getAudioTracks();
      const anyLive = tracks.some(t => t.readyState === 'live');
      if (!anyLive) {
        stopListening();
        showMicError(
          'Microphone paused while in background',
          'Android paused the microphone while the browser was backgrounded. Tap Start Listening to resume.'
        );
        return;
      }
    }

    acquireWakeLock();
  }

  document.addEventListener('visibilitychange', handleVisibilityOrFocus);
  window.addEventListener('focus', handleVisibilityOrFocus);

  if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
    navigator.mediaDevices.addEventListener('devicechange', refreshAudioDevices);
  }

  // ===========================================================================
  // 13. EVENT WIRING & KEYBOARD SUPPORT
  // ===========================================================================
  const KEY_TO_MIDI = {
    'a': 60, 'w': 61, 's': 62, 'e': 63, 'd': 64,
    'f': 65, 't': 66, 'g': 67, 'y': 68, 'h': 69,
    'u': 70, 'j': 71, 'k': 72, 'o': 73, 'l': 74
  };
  const pressedKeys = new Set();

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (KEY_TO_MIDI[k] !== undefined && !pressedKeys.has(k)) {
      pressedKeys.add(k);
      handlePianoKeyPress(KEY_TO_MIDI[k], 1.25);
    }
  });
  window.addEventListener('keyup', (e) => {
    pressedKeys.delete(e.key.toLowerCase());
  });

  el.modeMicBtn.addEventListener('click', () => {
    if (state.mode === 'mic') return;
    const wasRunning = state.running;
    if (wasRunning) stopListening();
    state.mode = 'mic';
    updateAudioUI();
    renderLiveState();
  });

  el.modeSynthBtn.addEventListener('click', () => {
    if (state.mode === 'synth') return;
    const wasRunning = state.running;
    if (wasRunning) stopListening();
    state.mode = 'synth';
    hideMicError();
    updateAudioUI();
    if (wasRunning) startListening();
    else renderLiveState();
  });

  el.toggleAudioBtn.addEventListener('click', () => {
    if (state.running) stopListening();
    else startListening();
  });

  el.settingsToggleBtn.addEventListener('click', () => {
    const hidden = el.settingsPanel.classList.toggle('hidden');
    el.settingsToggleBtn.setAttribute('aria-expanded', String(!hidden));
    if (!hidden) refreshAudioDevices();
  });

  el.dismissMicAlert.addEventListener('click', hideMicError);
  el.switchSynthFromAlert.addEventListener('click', () => {
    if (state.running) stopListening();
    state.mode = 'synth';
    hideMicError();
    updateAudioUI();
    startListening();
  });

  el.holdTimeRange.addEventListener('input', () => {
    state.holdTimeMs = Number(el.holdTimeRange.value);
    el.holdTimeReadout.textContent = `${state.holdTimeMs} ms`;
    savePreferences();
  });

  el.micGainRange.addEventListener('input', () => {
    const val = Number(el.micGainRange.value);
    applyMicGain(val);
    el.micGainReadout.textContent = formatMicGain(val);
    savePreferences();
  });

  el.gateRange.addEventListener('input', () => {
    const pct = Number(el.gateRange.value);
    state.gateRms = pct / 100;
    el.gateReadout.textContent = `${pct.toFixed(1)}%`;
    el.levelGateMarker.style.left = Math.min(98, (state.gateRms / 0.12) * 100).toFixed(1) + '%';
    savePreferences();
  });

  el.a4Range.addEventListener('input', () => {
    state.a4Hz = Number(el.a4Range.value);
    el.a4Readout.textContent = `${state.a4Hz} Hz`;
    savePreferences();
  });

  el.rawAudioChk.addEventListener('change', () => {
    state.rawAudio = el.rawAudioChk.checked;
    savePreferences();
    if (state.running && state.mode === 'mic') {
      restartMicStreamInPlace();
    } else {
      updateAudioTelemetry();
    }
  });

  el.micDeviceSelect.addEventListener('change', () => {
    state.selectedDeviceId = el.micDeviceSelect.value;
    if (state.running && state.mode === 'mic') {
      restartMicStreamInPlace();
    }
  });

  el.strictnessSelect.addEventListener('change', () => {
    state.strictness = el.strictnessSelect.value;
    savePreferences();
  });

  el.enforceSlashChk.addEventListener('change', () => {
    state.enforceSlash = el.enforceSlashChk.checked;
    savePreferences();
  });

  el.themeSelect.addEventListener('change', () => {
    applyTheme(el.themeSelect.value);
    savePreferences();
  });

  el.pianoRangeSelect.addEventListener('change', () => {
    state.pianoRange = el.pianoRangeSelect.value;
    savePreferences();
    ensurePianoForCurrentRange();
    updatePianoHighlights();
  });

  el.presetSelect.addEventListener('change', () => {
    const p = PRESETS.find(x => x.id === el.presetSelect.value);
    if (p) loadSequence(p.seq, p.id);
  });

  el.customSeqForm.addEventListener('submit', (e) => {
    e.preventDefault();
    loadSequence(el.customSeqInput.value);
  });

  el.loopToggle.addEventListener('change', () => {
    state.loop = el.loopToggle.checked;
    if (state.loop && state.completed) resetProgress();
  });

  el.metroToggleBtn.addEventListener('click', toggleMetronome);
  el.bpmSelect.addEventListener('change', () => {
    state.bpm = Number(el.bpmSelect.value);
    if (state.metroOn) { toggleMetronome(); toggleMetronome(); }
  });

  el.resetSeqBtn.addEventListener('click', resetProgress);
  el.playAgainBtn.addEventListener('click', resetProgress);
  el.nextPresetBtn.addEventListener('click', () => {
    const curIdx = PRESETS.findIndex(p => p.id === el.presetSelect.value);
    const next = PRESETS[(curIdx + 1) % PRESETS.length];
    loadSequence(next.seq, next.id);
  });

  el.skipChordBtn.addEventListener('click', () => {
    if (state.completed || state.sequence.length === 0) return;
    advanceStep(performance.now(), true);
  });

  el.hearTargetBtn.addEventListener('click', () => {
    const target = state.sequence[state.stepIndex];
    if (target) playPreviewChord(target, false, 1.3);
  });

  el.cycleInversionBtn.addEventListener('click', () => {
    const target = state.sequence[state.stepIndex];
    if (!target) return;
    state.inversion = (state.inversion + 1) % target.intervals.length;
    renderTargetChord(false);
  });

  // Theme & Resize sync
  const colorSchemeMql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  if (colorSchemeMql && typeof colorSchemeMql.addEventListener === 'function') {
    colorSchemeMql.addEventListener('change', () => {
      refreshThemeColors();
      drawChromagram();
    });
  }
  window.addEventListener('themechange', () => {
    refreshThemeColors();
    drawChromagram();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      ensurePianoForCurrentRange();
      updatePianoHighlights();
      drawChromagram();
    }, 80);
  });

  if (typeof ResizeObserver === 'function') {
    const resizeObs = new ResizeObserver(drawChromagram);
    resizeObs.observe(el.chromaCanvas);
  }

  // Register network-first Service Worker for GitHub Pages subpath offline PWA support
  if (
    'serviceWorker' in navigator &&
    (window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1')
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    });
  }

  // ===========================================================================
  // 14. INITIALIZE
  // ===========================================================================
  loadPreferences();
  syncSettingsInputs();
  applyTheme(state.theme);

  el.presetSelect.innerHTML = '';
  hideMicError();
  PRESETS.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    el.presetSelect.appendChild(opt);
  });

  loadSequence(PRESETS[0].seq, PRESETS[0].id);
  updateAudioUI();
  updateAudioTelemetry();
  drawChromagram();
})();
