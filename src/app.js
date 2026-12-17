(() => {
  'use strict';

  const Theory = window.ChordTheory;
  const DSP = window.ChordDSP;
  const GpuChordClient = window.GpuChordClient;
  const AudioEngine = window.AudioEngine;
  const PracticeSession = window.PracticeSession;
  const PianoKeyboardView = window.PianoKeyboardView;
  const StageView = window.StageView;

  if (!Theory || !DSP || !GpuChordClient || !AudioEngine || !PracticeSession || !PianoKeyboardView || !StageView) {
    throw new Error('Required Piano Chord Trainer modules failed to load.');
  }

  const { PRESETS, CATALOG, parseSequenceString, getSuggestedPianoMidis } = Theory;
  const { PIANO_PROFILES, extractChroma, detectChordFromChroma } = DSP;

  const STORAGE_KEY = 'piano_chord_trainer_prefs_v1';
  const KEY_TO_MIDI = {
    'a': 60, 'w': 61, 's': 62, 'e': 63, 'd': 64,
    'f': 65, 't': 66, 'g': 67, 'y': 68, 'h': 69,
    'u': 70, 'j': 71, 'k': 72, 'o': 73, 'l': 74,
  };

  function clampPref(val, min, max, fallback) {
    return typeof val === 'number' && val >= min && val <= max ? val : fallback;
  }

  function formatMicGain(val) {
    return `${val.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1')}×`;
  }

  function updateSliderFill(input) {
    const min = Number(input.min);
    const max = Number(input.max);
    const val = Number(input.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--range-pct', `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
  }

  function queryElements() {
    const ids = [
      'appShell', 'statusDot', 'statusBadgeText', 'presetSelect', 'quickSetupBtn', 'quickSetupText',
      'toggleAudioBtn', 'toggleAudioText', 'settingsToggleBtn', 'settingsPanel',
      'closeSettingsBtn', 'prefsBody',
      'micAlertBanner', 'micAlertTitle', 'micAlertBody', 'dismissMicAlert', 'switchSynthFromAlert',
      'modeMicBtn', 'modeSynthBtn', 'pianoProfileSelect', 'playStyleSelect', 'detectionRangeSelect',
      'customSeqForm', 'customSeqInput', 'parseErrorMsg', 'loopToggle',
      'metroToggleBtn', 'metroBeatDot', 'bpmSelect',
      'holdTimeRange', 'holdTimeReadout', 'micGainRange', 'micGainReadout',
      'gateRange', 'gateReadout', 'a4Range', 'a4Readout',
      'micDeviceSelect', 'rawAudioChk', 'strictnessSelect', 'enforceSlashChk',
      'detectionEngineSelect', 'gpuServerUrlInput', 'gpuTokenInput', 'gpuTestBtn', 'gpuOpenCertLink', 'gpuStatusBadge',
      'themeSelect', 'lowSampleRateWarn', 'audioTelemetryReadout',
      'progressSummary', 'lapBadge', 'timerReadout', 'resetSeqBtn', 'skipChordBtn',
      'sequenceRail', 'completionBanner', 'completionStats', 'playAgainBtn', 'nextPresetBtn',
      'targetChordName', 'targetChordDesc', 'targetNotesRow', 'hearTargetBtn',
      'voicingSegmented', 'voicingNotesHint',
      'detectorPanel', 'detectedChordName', 'detectedBassReadout', 'matchStatusPill',
      'coachingBanner', 'feedbackHint', 'confidenceReadout', 'holdProgressBar',
      'pianoRangeSelect', 'pianoFrame', 'pianoSvg', 'synthControlsBar', 'synthChordPads',
      'levelMeterFill', 'levelGateMarker', 'rmsReadout',
    ];
    const map = {};
    for (const id of ids) map[id] = document.getElementById(id);
    return map;
  }

  // ===========================================================================
  // THIN APPLICATION COORDINATOR (ChordTrainerApp)
  // Wires preferences, theme, audio lifecycle, rAF loop, views & DOM events.
  // ===========================================================================
  class ChordTrainerApp {
    constructor() {
      this.el = queryElements();

      this.mode = 'mic'; // 'mic' | 'synth'
      this.running = false;
      this.inversion = 0;
      this.settingsOpen = false;
      this.lastSettingsTrigger = null;
      this.selectedDeviceId = '';
      this.micMuteUntilMs = 0;
      this._wasMicPreviewMuted = false;
      this.lastFrameMs = 0;
      this.rafId = null;
      this.startSeqId = 0;

      this.metroOn = false;
      this.bpm = 90;
      this.metroTimer = null;
      this.metroBeat = 0;
      this.pressedKeys = new Set();

      this.prefs = {
        pianoProfile: 'default',
        playStyle: 'block',
        detectionRange: 'center',
        holdTimeMs: 300,
        micGain: 1.0,
        gateRms: 0.014,
        a4Hz: 440,
        rawAudio: true,
        strictness: 'exact',
        enforceSlash: true,
        detectionEngine: 'gpu',
        gpuServerUrl: GpuChordClient.getDefaultGpuServerUrl(window.location),
        gpuToken: '',
        theme: 'auto',
        pianoRange: 'auto',
      };

      this.gpuClient = new GpuChordClient({
        onStateChange: (state, info) => this.handleGpuStateChange(state, info),
      });

      this.session = new PracticeSession();
      this.audio = new AudioEngine({
        onMicEnded: () => {
          if (this.running && this.mode === 'mic') {
            this.stopListening();
            this.showMicError(
              'Microphone stream interrupted',
              'Your device paused or disconnected the microphone (e.g., incoming call, another app, or headset switch). Tap Listen to resume.'
            );
          }
        },
        onWakeLockChange: () => this.updateAudioTelemetry(),
      });

      this.stageView = new StageView(this.el, {
        onSelectStep: (idx) => {
          this.session.jumpToStep(idx, performance.now());
          this.stageView.hideCompletion();
          this.renderStage(false);
        },
        onPadClick: (chord) => {
          if (!this.running) this.startListening();
          this.playChordPreview(chord, true, 1.35);
        },
      });

      this.pianoView = new PianoKeyboardView({
        frameEl: this.el.pianoFrame,
        svgEl: this.el.pianoSvg,
        onKeyDown: (midi, sustainSec) => ({
          voice: this.handlePianoKeyPress(midi, sustainSec),
          minTailMs: this.mode === 'synth' ? 680 : 420,
        }),
        onKeyRelease: (voice, fadeSec) => this.audio.releaseVoiceSmoothly(voice, fadeSec),
      });
    }

    init() {
      this.loadPreferences();
      this.audio.setMicGain(this.prefs.micGain);
      this.syncSettingsInputs();
      this.applyTheme(this.prefs.theme);
      this.populatePresets();
      this.hideMicError();
      this.bindEvents();
      this.loadSequence(PRESETS[0].seq, PRESETS[0].id);
      this.updateAudioUI();
      this.updateAudioTelemetry();
      this.registerServiceWorker();
    }

    // -------------------------------------------------------------------------
    // Preferences & Theme
    // -------------------------------------------------------------------------
    loadPreferences() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (saved.pianoProfile && PIANO_PROFILES[saved.pianoProfile]) this.prefs.pianoProfile = saved.pianoProfile;
        if (saved.playStyle === 'block' || saved.playStyle === 'free') this.prefs.playStyle = saved.playStyle;
        if (saved.detectionRange === 'center' || saved.detectionRange === 'full') this.prefs.detectionRange = saved.detectionRange;
        this.prefs.holdTimeMs = clampPref(saved.holdTimeMs, 150, 750, this.prefs.holdTimeMs);
        this.prefs.micGain = clampPref(saved.micGain, 0.5, 6.0, this.prefs.micGain);
        this.prefs.gateRms = clampPref(saved.gateRms, 0.004, 0.06, this.prefs.gateRms);
        this.prefs.a4Hz = clampPref(saved.a4Hz, 432, 446, this.prefs.a4Hz);
        if (typeof saved.rawAudio === 'boolean') this.prefs.rawAudio = saved.rawAudio;
        if (saved.strictness === 'exact' || saved.strictness === 'relaxed') this.prefs.strictness = saved.strictness;
        if (typeof saved.enforceSlash === 'boolean') this.prefs.enforceSlash = saved.enforceSlash;
        if (saved.detectionEngine === 'gpu' || saved.detectionEngine === 'local') this.prefs.detectionEngine = saved.detectionEngine;
        if (typeof saved.gpuServerUrl === 'string' && saved.gpuServerUrl.trim()) this.prefs.gpuServerUrl = saved.gpuServerUrl.trim();
        if (typeof saved.gpuToken === 'string') this.prefs.gpuToken = saved.gpuToken;
        if (saved.theme === 'auto' || saved.theme === 'dark' || saved.theme === 'light') this.prefs.theme = saved.theme;
        if (['auto', 'low', 'mid', 'high', 'full'].includes(saved.pianoRange)) this.prefs.pianoRange = saved.pianoRange;
      } catch {
        // Storage may be disabled in private browsing; ignore gracefully.
      }
    }

    savePreferences() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.prefs));
      } catch {
        // Ignore quota or storage restriction errors.
      }
    }

    resolveTheme(theme) {
      if (theme === 'dark' || theme === 'light') return theme;
      return (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    }

    applyTheme(theme) {
      this.prefs.theme = theme === 'dark' || theme === 'light' ? theme : 'auto';
      document.documentElement.setAttribute('data-theme', this.resolveTheme(this.prefs.theme));
      this.el.themeSelect.value = this.prefs.theme;
    }

    getActiveGate() {
      return this.mode === 'synth' ? 0.004 : this.prefs.gateRms;
    }

    getDetectionMidiRange() {
      return this.prefs.detectionRange === 'full'
        ? { minMidi: 21, maxMidi: 108 }
        : { minMidi: GpuChordClient.CENTER_MIDI_MIN, maxMidi: GpuChordClient.CENTER_MIDI_MAX };
    }

    updateGateMarker() {
      this.el.levelGateMarker.style.left = Math.min(98, (this.getActiveGate() / 0.12) * 100).toFixed(1) + '%';
    }

    updateQuickSetupSummary() {
      const profile = PIANO_PROFILES[this.prefs.pianoProfile] || PIANO_PROFILES.default;
      const parts = [profile.shortLabel, this.prefs.playStyle === 'block' ? 'Block' : 'Broken'];
      if (this.mode === 'synth') parts.push('Synth');
      this.el.quickSetupText.textContent = parts.join(' · ');
    }

    syncSettingsInputs() {
      const p = this.prefs;
      this.el.pianoProfileSelect.value = p.pianoProfile;
      this.el.playStyleSelect.value = p.playStyle;
      if (this.el.detectionRangeSelect) this.el.detectionRangeSelect.value = p.detectionRange;
      this.el.holdTimeRange.value = String(p.holdTimeMs);
      this.el.holdTimeReadout.textContent = `${p.holdTimeMs} ms`;
      updateSliderFill(this.el.holdTimeRange);
      this.el.micGainRange.value = String(p.micGain);
      this.el.micGainReadout.textContent = formatMicGain(p.micGain);
      updateSliderFill(this.el.micGainRange);
      const gatePct = p.gateRms * 100;
      this.el.gateRange.value = gatePct.toFixed(1);
      this.el.gateReadout.textContent = `${gatePct.toFixed(1)}%`;
      updateSliderFill(this.el.gateRange);
      this.el.a4Range.value = String(p.a4Hz);
      this.el.a4Readout.textContent = `${p.a4Hz} Hz`;
      updateSliderFill(this.el.a4Range);
      this.el.rawAudioChk.checked = p.rawAudio;
      this.el.strictnessSelect.value = p.strictness;
      this.el.enforceSlashChk.checked = p.enforceSlash;
      if (this.el.detectionEngineSelect) this.el.detectionEngineSelect.value = p.detectionEngine;
      if (this.el.gpuServerUrlInput) this.el.gpuServerUrlInput.value = p.gpuServerUrl;
      if (this.el.gpuTokenInput) this.el.gpuTokenInput.value = p.gpuToken;
      this.updateGpuCertLink();
      this.updateGpuBadge();
      this.el.themeSelect.value = p.theme;
      this.el.pianoRangeSelect.value = p.pianoRange;
      this.updateGateMarker();
      this.updateQuickSetupSummary();
    }

    setSettingsOpen(open, triggerEl = null) {
      const isOpen = Boolean(open);
      if (this.settingsOpen === isOpen) return;
      this.settingsOpen = isOpen;

      this.el.settingsPanel.classList.toggle('hidden', !isOpen);
      document.body.classList.toggle('modal-open', isOpen);
      if (isOpen) this.el.appShell.setAttribute('aria-hidden', 'true');
      else this.el.appShell.removeAttribute('aria-hidden');
      if ('inert' in this.el.appShell) this.el.appShell.inert = isOpen;

      this.el.settingsToggleBtn.setAttribute('aria-expanded', String(isOpen));
      this.el.quickSetupBtn.setAttribute('aria-expanded', String(isOpen));
      this.el.settingsToggleBtn.classList.toggle('is-active', isOpen);
      this.el.quickSetupBtn.classList.toggle('is-active', isOpen);

      if (isOpen) {
        this.lastSettingsTrigger = triggerEl || document.activeElement;
        if (this.el.prefsBody) this.el.prefsBody.scrollTop = 0;
        this.refreshAudioDevices();
        if (this.el.closeSettingsBtn) {
          try { this.el.closeSettingsBtn.focus({ preventScroll: true }); } catch {}
        }
      } else if (
        this.lastSettingsTrigger &&
        this.lastSettingsTrigger.isConnected &&
        typeof this.lastSettingsTrigger.focus === 'function'
      ) {
        try { this.lastSettingsTrigger.focus({ preventScroll: true }); } catch {}
        this.lastSettingsTrigger = null;
      }
    }

    // -------------------------------------------------------------------------
    // Audio Lifecycle, Mic Diagnostics & Telemetry
    // -------------------------------------------------------------------------
    updateAudioTelemetry() {
      if (!this.audio.isContextReady) {
        this.el.audioTelemetryReadout.textContent = 'Audio idle';
        this.el.lowSampleRateWarn.classList.add('hidden');
        return;
      }
      const sr = this.audio.sampleRate;
      const profile = PIANO_PROFILES[this.prefs.pianoProfile] || PIANO_PROFILES.default;
      const parts = [`${(sr / 1000).toFixed(1)} kHz`, `${this.audio.fftSize}-pt FFT`, profile.shortLabel];
      if (this.mode === 'mic' && this.running) {
        const bpLabel = typeof DSP.formatMicFilterLabel === 'function'
          ? DSP.formatMicFilterLabel(sr)
          : `${DSP.MIC_FILTER_SPEC.highpassHz}–${(Math.min(DSP.MIC_FILTER_SPEC.lowpassHz, Math.floor(sr * DSP.MIC_FILTER_SPEC.lowpassNyquistRatio)) / 1000).toFixed(1)}kHz BP`;
        parts.push(bpLabel, this.prefs.rawAudio ? 'Raw mic' : 'Browser DSP');
        if (this.prefs.detectionEngine === 'gpu') {
          if (this.gpuClient.state === 'connected') {
            const ms = this.gpuClient.lastInferMs ? ` · ${Math.round(this.gpuClient.lastInferMs)}ms` : '';
            parts.push(`GPU WS${ms}`);
          } else {
            parts.push('Local fallback');
          }
        }
      }
      if (this.audio.hasWakeLock) parts.push('Awake');
      this.el.audioTelemetryReadout.textContent = parts.join(' · ');
      this.el.lowSampleRateWarn.classList.toggle('hidden', !(this.running && this.mode === 'mic' && sr <= 16000));
    }

    async refreshAudioDevices() {
      const inputs = await this.audio.enumerateInputs();
      if (!inputs) return;
      const prev = this.selectedDeviceId;

      this.el.micDeviceSelect.innerHTML = '';
      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = 'Default Microphone';
      this.el.micDeviceSelect.appendChild(defOpt);

      let foundPrev = false;
      inputs.forEach((dev, idx) => {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `Microphone ${idx + 1}`;
        if (dev.deviceId === prev) foundPrev = true;
        this.el.micDeviceSelect.appendChild(opt);
      });

      this.el.micDeviceSelect.value = foundPrev ? prev : '';
      if (!foundPrev) this.selectedDeviceId = '';
    }

    showMicError(title, body) {
      this.el.micAlertTitle.textContent = title;
      this.el.micAlertBody.textContent = body;
      this.el.micAlertBanner.classList.remove('hidden');
      this.setStatus('Mic Blocked', 'warn');
    }

    hideMicError() {
      this.el.micAlertBanner.classList.add('hidden');
    }

    handleMicFailure(err = null) {
      const { title, body } = AudioEngine.classifyMicError(err);
      this.showMicError(title, body);
    }

    setStatus(label, statusKind) {
      this.el.statusBadgeText.textContent = label;
      if (statusKind) this.el.statusDot.dataset.status = statusKind;
      else delete this.el.statusDot.dataset.status;
    }

    updateGpuCertLink() {
      if (!this.el.gpuOpenCertLink) return;
      const { healthUrl } = GpuChordClient.deriveHttpUrls(this.prefs.gpuServerUrl);
      this.el.gpuOpenCertLink.href = healthUrl;
    }

    updateGpuBadge(overrideText = null) {
      if (!this.el.gpuStatusBadge) return;
      if (overrideText) {
        this.el.gpuStatusBadge.textContent = overrideText;
        return;
      }
      if (this.prefs.detectionEngine !== 'gpu') {
        this.el.gpuStatusBadge.textContent = 'Browser FFT (Local)';
        return;
      }
      const st = this.gpuClient.state;
      if (st === 'connected') {
        const ms = this.gpuClient.lastInferMs ? ` · ${Math.round(this.gpuClient.lastInferMs)}ms` : '';
        this.el.gpuStatusBadge.textContent = `GPU Connected${ms}`;
      } else if (st === 'connecting') {
        this.el.gpuStatusBadge.textContent = 'Connecting (Local fallback)';
      } else if (st === 'error') {
        this.el.gpuStatusBadge.textContent = 'Local fallback (Server offline)';
      } else {
        this.el.gpuStatusBadge.textContent = 'GPU Server · Standby';
      }
    }

    handleGpuStateChange(state) {
      this.updateGpuBadge();
      if (this.running && this.mode === 'mic') {
        if (state === 'connected') {
          this.setStatus('Listening (GPU)', 'listening');
        } else {
          this.setStatus('Listening (Mic)', 'listening');
        }
        this.updateAudioTelemetry();
      }
    }

    shouldCaptureMicPcm() {
      if (this.mode !== 'mic') return false;
      if (window.location.protocol === 'file:') return false;
      if (navigator.webdriver) {
        const { uiUrl } = GpuChordClient.deriveHttpUrls(this.prefs.gpuServerUrl);
        if (uiUrl !== `${window.location.origin}/`) return false;
      }
      return true;
    }

    shouldConnectGpuServer() {
      if (this.prefs.detectionEngine !== 'gpu') return false;
      return this.shouldCaptureMicPcm();
    }

    startGpuStreamIfEnabled() {
      if (this.shouldCaptureMicPcm()) {
        this.audio.enablePcmTap((chunk16k) => {
          if (!this.running || this.mode !== 'mic') return;
          if (this.prefs.detectionEngine !== 'gpu') return;
          if (performance.now() < this.micMuteUntilMs) return;
          this.gpuClient.sendPcmInt16(chunk16k);
        });
      } else {
        this.audio.disablePcmTap();
      }

      if (!this.shouldConnectGpuServer()) {
        this.gpuClient.disconnect();
        return;
      }
      this.gpuClient.connect(this.prefs.gpuServerUrl, this.prefs.gpuToken, this.getDetectionMidiRange());
    }

    updateAudioUI() {
      const isMic = this.mode === 'mic';
      this.el.modeMicBtn.classList.toggle('is-active', isMic);
      this.el.modeMicBtn.setAttribute('aria-pressed', String(isMic));
      this.el.modeSynthBtn.classList.toggle('is-active', !isMic);
      this.el.modeSynthBtn.setAttribute('aria-pressed', String(!isMic));
      this.el.synthControlsBar.classList.toggle('hidden', isMic);

      if (this.running) {
        this.el.toggleAudioText.textContent = 'Stop';
        this.el.toggleAudioBtn.classList.remove('ds-btn--primary');
        this.el.toggleAudioBtn.classList.add('ds-btn--active');
        const micLabel = (isMic && this.prefs.detectionEngine === 'gpu' && this.gpuClient.state === 'connected')
          ? 'Listening (GPU)'
          : 'Listening (Mic)';
        this.setStatus(isMic ? micLabel : 'Listening (Synth)', 'listening');
      } else {
        this.el.toggleAudioText.textContent = isMic ? 'Listen' : 'Start';
        this.el.toggleAudioBtn.classList.add('ds-btn--primary');
        this.el.toggleAudioBtn.classList.remove('ds-btn--active');
        if (this.el.micAlertBanner.classList.contains('hidden')) this.setStatus('Ready', '');
      }
    }

    async _acquireAndAttachMic(ctx, seqId, resumePromise, requireRunning = false) {
      const { stream, clearedDevice } = await this.audio.requestMicStream({
        rawAudio: this.prefs.rawAudio,
        deviceId: this.selectedDeviceId,
      });
      if (seqId !== this.startSeqId || (requireRunning && (!this.running || this.mode !== 'mic'))) {
        stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        return false;
      }
      if (clearedDevice) {
        this.selectedDeviceId = '';
        this.el.micDeviceSelect.value = '';
      }
      if (resumePromise) await resumePromise;
      // Android Chrome permission modal can suspend AudioContext — resume post-prompt
      if (ctx.state !== 'running') {
        try { await ctx.resume(); } catch {}
      }
      this.audio.attachMicStream(stream);
      this.hideMicError();
      this.refreshAudioDevices();
      return true;
    }

    async startListening() {
      const seqId = ++this.startSeqId;
      // Synchronously create & unlock AudioContext inside user gesture BEFORE any await
      const ctx = this.audio.ensureContext();
      this.updateAudioTelemetry();
      const resumePromise = this.audio.resumeIfSuspended();

      if (this.mode === 'mic') {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          this.handleMicFailure(null);
          return;
        }
        try {
          const ok = await this._acquireAndAttachMic(ctx, seqId, resumePromise, false);
          if (!ok) return;
        } catch (err) {
          if (seqId !== this.startSeqId) return;
          this.handleMicFailure(err);
          return;
        }
      } else {
        this.hideMicError();
        resumePromise.then(() => { if (ctx.state !== 'running') ctx.resume().catch(() => {}); });
      }

      this.running = true;
      this.lastFrameMs = performance.now();
      this.session.markSessionStarted(this.lastFrameMs);
      this.startGpuStreamIfEnabled();
      this.updateAudioUI();
      this.updateAudioTelemetry();
      this.audio.acquireWakeLock(() => this.running);
      this.startAnalysisLoop();
    }

    async restartMicStreamInPlace() {
      if (!this.running || this.mode !== 'mic') return;
      const ctx = this.audio.ensureContext();
      this.audio.resumeIfSuspended();
      const seqId = ++this.startSeqId;
      try {
        const ok = await this._acquireAndAttachMic(ctx, seqId, null, true);
        if (ok) this.updateAudioTelemetry();
      } catch (err) {
        if (seqId !== this.startSeqId) return;
        this.stopListening();
        this.handleMicFailure(err);
      }
    }

    stopListening() {
      this.startSeqId++;
      this.running = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.audio.disablePcmTap();
      this.gpuClient.disconnect();
      this.audio.disconnectMic();
      this.audio.fadeOutPadVoices();
      this.audio.releaseWakeLock();

      this.session.clearLiveSignals();
      this.stageView.resetLevelMeter();
      this.updateAudioUI();
      this.updateAudioTelemetry();
      this.renderLiveViews();
    }

    setInputMode(mode, { autoStart = false } = {}) {
      const prevRunning = this.running;
      if (this.mode === mode && !(autoStart && !this.running)) return;
      if (prevRunning) this.stopListening();
      this.mode = mode;
      this.session.resetStepTracking({ clearSticky: true, resetOnsets: true });
      if (mode === 'synth') this.hideMicError();
      this.updateAudioUI();
      this.updateQuickSetupSummary();
      this.updateGateMarker();
      if (autoStart || (prevRunning && mode === 'synth')) this.startListening();
      else this.renderLiveViews();
    }

    handlePianoKeyPress(midi, sustainSec = 1.25) {
      if (this.mode === 'synth') {
        if (!this.running) this.startListening();
        return this.audio.triggerPianoNote(midi, {
          durationSec: sustainSec,
          routeToAnalyser: true,
          velocity: 0.25,
          a4Hz: this.prefs.a4Hz,
        });
      }
      if (this.running) this.micMuteUntilMs = performance.now() + 900;
      return this.audio.triggerPianoNote(midi, {
        durationSec: Math.min(1.0, sustainSec),
        routeToAnalyser: false,
        velocity: 0.22,
        a4Hz: this.prefs.a4Hz,
      });
    }

    playChordPreview(chord, routeToAnalyser = false, durationSec = 1.35) {
      const { midis } = getSuggestedPianoMidis(chord, this.inversion);
      if (!routeToAnalyser && this.running && this.mode === 'mic') {
        this.micMuteUntilMs = performance.now() + durationSec * 1000 + 250;
      }
      this.audio.playPreviewChord(midis, { routeToAnalyser, durationSec, a4Hz: this.prefs.a4Hz });
    }

    // -------------------------------------------------------------------------
    // Real-Time Loop & View Coordination
    // -------------------------------------------------------------------------
    startAnalysisLoop() {
      if (this.rafId) cancelAnimationFrame(this.rafId);

      const tick = (now) => {
        if (!this.running) return;
        const dt = Math.min(80, Math.max(0, now - this.lastFrameMs));
        this.lastFrameMs = now;

        if (this.session.sessionStartMs && !this.session.completed) {
          this.stageView.updateTimer((now - this.session.sessionStartMs) / 1000);
        }

        const audioFrame = this.audio.readFrame();
        this.stageView.updateLevelMeter(audioFrame.rms);

        const micPreviewMuted = this.mode === 'mic' && now < this.micMuteUntilMs;
        if (this._wasMicPreviewMuted && !micPreviewMuted && this.gpuClient.state === 'connected') {
          this.gpuClient.sendReset();
        }
        this._wasMicPreviewMuted = micPreviewMuted;

        let frameInput = {
          freqBuf: audioFrame.freqBuf,
          timeBuf: audioFrame.timeBuf,
          rms: audioFrame.rms,
          sampleRate: audioFrame.sampleRate,
          fftSize: audioFrame.fftSize,
          nowMs: now,
          dtMs: dt,
          activeGate: this.getActiveGate(),
          micPreviewMuted,
        };

        const { minMidi, maxMidi } = this.getDetectionMidiRange();
        this._lastDetectionSource = 'local';
        if (
          this.mode === 'mic' &&
          this.prefs.detectionEngine === 'gpu' &&
          !micPreviewMuted &&
          this.gpuClient.hasFreshFrame(now)
        ) {
          const adapted = GpuChordClient.adaptGpuMessageToSessionFrame(
            this.gpuClient.lastMessage,
            audioFrame.rms,
            CATALOG
          );
          let localChroma = null;
          let localDetection = null;
          if (
            (!adapted.detection.best || adapted.detection.confidence < 0.50) &&
            audioFrame.rms >= this.getActiveGate() * 0.55
          ) {
            localChroma = extractChroma(
              audioFrame.freqBuf,
              audioFrame.sampleRate,
              audioFrame.fftSize,
              this.prefs.a4Hz,
              this.prefs.pianoProfile,
              { ...(audioFrame.timeBuf ? { timeBuf: audioFrame.timeBuf } : {}), minMidi, maxMidi }
            );
            localDetection = detectChordFromChroma(localChroma, this.prefs.pianoProfile);
          }
          const fused = GpuChordClient.fuseGpuAndLocalFrame(
            adapted,
            localChroma,
            localDetection,
            { minMidi, maxMidi }
          );
          this._lastDetectionSource = fused.source;
          frameInput = {
            ...frameInput,
            chromaRes: fused.chromaRes,
            detection: fused.detection,
            gpuOnsetSpreadMs: fused.gpuOnsetSpreadMs,
            confirmMsOverride: fused.confirmMsOverride,
            isGpuConfident: fused.isGpuConfident,
          };
        }

        const completedTarget = this.session.currentTarget;
        const snap = this.session.processFrame(frameInput, { ...this.prefs, minMidi, maxMidi });

        if (snap.advanceEvent) {
          this.handleAdvanceEvent(snap.advanceEvent);
          if (completedTarget && this.mode === 'mic') {
            this.emitChordConfirmedHook(completedTarget, snap);
          }
        }
        this.renderLiveViews(snap);
        this.rafId = requestAnimationFrame(tick);
      };

      this.rafId = requestAnimationFrame(tick);
    }

    emitChordConfirmedHook(completedTarget, snap) {
      const detail = {
        target_chord: completedTarget.displayName,
        detected_chord: snap.confirmed ? snap.confirmed.displayName : completedTarget.displayName,
        confidence: snap.detection && typeof snap.detection.confidence === 'number'
          ? snap.detection.confidence
          : 0,
        detection_engine: this.prefs.detectionEngine,
        detection_source: this._lastDetectionSource || (this.prefs.detectionEngine === 'gpu' ? 'gpu' : 'local'),
        detection_range: this.prefs.detectionRange,
        play_style: this.prefs.playStyle,
        piano_profile: this.prefs.pianoProfile,
      };
      try {
        window.dispatchEvent(new CustomEvent('chord-trainer:chord-confirmed', { detail }));
      } catch {}
      try {
        if (window.ChordTrainerHooks && typeof window.ChordTrainerHooks.onChordConfirmed === 'function') {
          window.ChordTrainerHooks.onChordConfirmed(detail);
        }
      } catch {}

      if (this.gpuClient.state === 'connected') {
        this.gpuClient.sendEvent('chord_confirmed', detail);
      } else if (this.shouldCaptureMicPcm()) {
        const pcm16 = this.audio.getRecentPcm16(1.5);
        if (pcm16 && pcm16.length > 0) {
          this.gpuClient.postHookEvent(
            'chord_confirmed',
            detail,
            pcm16,
            this.prefs.gpuServerUrl,
            this.prefs.gpuToken
          );
        }
      }
    }

    handleAdvanceEvent(event) {
      if (event.type === 'next') {
        if (event.lapChanged) this.stageView.showLap(event.lapCount);
        this.renderStage(true);
      } else if (event.type === 'complete') {
        this.stageView.renderSequenceRail(this.session);
        this.stageView.showCompletion(event.stats);
      }
    }

    populatePresets() {
      this.el.presetSelect.innerHTML = '';
      PRESETS.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        this.el.presetSelect.appendChild(opt);
      });
    }

    loadSequence(seqStr, fromPresetId = null) {
      const { chords, invalid } = parseSequenceString(seqStr);
      if (invalid.length > 0 || chords.length === 0) {
        this.el.parseErrorMsg.textContent = chords.length === 0
          ? invalid[0]
          : `Could not recognize chord(s): ${invalid.join(', ')}. Supported: C, Cm, C7, Cmaj7, Cm7, Cdim, Caug, Csus2, Csus4, Cadd9, C6, C/E.`;
        this.el.parseErrorMsg.classList.remove('hidden');
        return false;
      }
      this.el.parseErrorMsg.classList.add('hidden');
      this.el.customSeqInput.value = chords.map(c => c.displayName).join(' ');
      if (fromPresetId) this.el.presetSelect.value = fromPresetId;
      this.session.loadSequence(chords, this.running, performance.now());
      this.stageView.resetProgressChrome();
      this.renderStage(false);
      return true;
    }

    resetProgress() {
      this.session.resetProgress(this.running, performance.now());
      if (this.gpuClient.state === 'connected') this.gpuClient.sendReset();
      this.stageView.resetProgressChrome();
      this.renderStage(false);
    }

    renderStage(animatePop = false) {
      const target = this.session.currentTarget;
      if (target) {
        this.inversion = this.inversion % target.intervals.length;
      }
      this.stageView.renderSequenceRail(this.session);
      this.stageView.renderTargetChord(this.session, this.inversion, animatePop);
      this.pianoView.ensureRange(this.prefs.pianoRange, target, this.inversion);
      this.renderLiveViews();
    }

    renderLiveViews(snap = this.session.lastSnapshot) {
      this.stageView.renderLiveState({
        running: this.running,
        mode: this.mode,
        playStyle: this.prefs.playStyle,
        session: this.session,
        snap,
      });
      this.pianoView.updateHighlights({
        target: this.session.currentTarget,
        inversion: this.inversion,
        preferFlats: this.session.preferFlats,
        isConfirmedLive: Boolean(this.running && snap && snap.isConfirmedLive),
        confirmed: snap ? snap.confirmed : null,
      });
    }

    // -------------------------------------------------------------------------
    // Metronome & Lifecycle Recovery
    // -------------------------------------------------------------------------
    fireMetronomeBeat() {
      const isDownbeat = this.metroBeat % 4 === 0;
      this.audio.playMetroClick(isDownbeat);
      this.el.metroBeatDot.classList.remove('is-downbeat', 'is-beat');
      this.el.metroBeatDot.classList.add(isDownbeat ? 'is-downbeat' : 'is-beat');
      setTimeout(() => this.el.metroBeatDot.classList.remove('is-downbeat', 'is-beat'), 110);
      this.metroBeat++;
    }

    toggleMetronome() {
      this.metroOn = !this.metroOn;
      if (this.metroTimer) { clearInterval(this.metroTimer); this.metroTimer = null; }
      this.el.metroToggleBtn.classList.toggle('is-active', this.metroOn);
      this.el.metroToggleBtn.setAttribute('aria-pressed', String(this.metroOn));
      if (this.metroOn) {
        this.metroBeat = 0;
        this.fireMetronomeBeat();
        this.metroTimer = setInterval(() => this.fireMetronomeBeat(), Math.round(60000 / this.bpm));
      } else {
        this.el.metroBeatDot.classList.remove('is-downbeat', 'is-beat');
      }
    }

    handleVisibilityOrFocus() {
      if (document.hidden || !this.running) return;
      this.lastFrameMs = performance.now();
      this.audio.resumeIfSuspended();
      if (this.mode === 'mic' && !this.audio.hasLiveMicTrack()) {
        this.stopListening();
        this.showMicError(
          'Microphone paused while in background',
          'Android paused the microphone while the browser was backgrounded. Tap Listen to resume.'
        );
        return;
      }
      this.audio.acquireWakeLock(() => this.running);
    }

    // -------------------------------------------------------------------------
    // Event Wiring & Service Worker
    // -------------------------------------------------------------------------
    bindEvents() {
      const el = this.el;
      document.addEventListener('visibilitychange', () => this.handleVisibilityOrFocus());
      window.addEventListener('focus', () => this.handleVisibilityOrFocus());
      if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
        navigator.mediaDevices.addEventListener('devicechange', () => this.refreshAudioDevices());
      }

      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.settingsOpen) {
          e.preventDefault();
          this.setSettingsOpen(false);
          return;
        }
        if (this.settingsOpen) return;
        if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
        const k = e.key.toLowerCase();
        if (KEY_TO_MIDI[k] !== undefined && !this.pressedKeys.has(k)) {
          this.pressedKeys.add(k);
          this.handlePianoKeyPress(KEY_TO_MIDI[k], 1.25);
        }
      });
      window.addEventListener('keyup', (e) => this.pressedKeys.delete(e.key.toLowerCase()));

      el.modeMicBtn.addEventListener('click', () => this.setInputMode('mic'));
      el.modeSynthBtn.addEventListener('click', () => this.setInputMode('synth'));
      el.switchSynthFromAlert.addEventListener('click', () => this.setInputMode('synth', { autoStart: true }));
      el.dismissMicAlert.addEventListener('click', () => this.hideMicError());
      el.toggleAudioBtn.addEventListener('click', () => (this.running ? this.stopListening() : this.startListening()));

      el.settingsToggleBtn.addEventListener('click', () => this.setSettingsOpen(!this.settingsOpen, el.settingsToggleBtn));
      el.quickSetupBtn.addEventListener('click', () => this.setSettingsOpen(!this.settingsOpen, el.quickSetupBtn));
      el.closeSettingsBtn.addEventListener('click', () => this.setSettingsOpen(false));

      el.pianoProfileSelect.addEventListener('change', () => {
        const val = el.pianoProfileSelect.value;
        this.prefs.pianoProfile = PIANO_PROFILES[val] ? val : 'default';
        this.updateQuickSetupSummary();
        this.updateAudioTelemetry();
        this.savePreferences();
      });

      el.playStyleSelect.addEventListener('change', () => {
        this.prefs.playStyle = el.playStyleSelect.value === 'free' ? 'free' : 'block';
        this.session.blockSyncState = 'ok';
        this.updateQuickSetupSummary();
        this.savePreferences();
        this.renderLiveViews();
      });

      if (el.detectionRangeSelect) {
        el.detectionRangeSelect.addEventListener('change', () => {
          this.prefs.detectionRange = el.detectionRangeSelect.value === 'full' ? 'full' : 'center';
          this.savePreferences();
          const { minMidi, maxMidi } = this.getDetectionMidiRange();
          this.gpuClient.sendConfig({ min_midi: minMidi, max_midi: maxMidi });
        });
      }

      el.holdTimeRange.addEventListener('input', () => {
        this.prefs.holdTimeMs = Number(el.holdTimeRange.value);
        el.holdTimeReadout.textContent = `${this.prefs.holdTimeMs} ms`;
        updateSliderFill(el.holdTimeRange);
        this.savePreferences();
      });

      el.micGainRange.addEventListener('input', () => {
        const val = Number(el.micGainRange.value);
        this.prefs.micGain = val;
        this.audio.setMicGain(val);
        el.micGainReadout.textContent = formatMicGain(val);
        updateSliderFill(el.micGainRange);
        this.savePreferences();
      });

      el.gateRange.addEventListener('input', () => {
        const pct = Number(el.gateRange.value);
        this.prefs.gateRms = pct / 100;
        el.gateReadout.textContent = `${pct.toFixed(1)}%`;
        updateSliderFill(el.gateRange);
        this.updateGateMarker();
        this.savePreferences();
      });

      el.a4Range.addEventListener('input', () => {
        this.prefs.a4Hz = Number(el.a4Range.value);
        el.a4Readout.textContent = `${this.prefs.a4Hz} Hz`;
        updateSliderFill(el.a4Range);
        this.savePreferences();
      });

      el.rawAudioChk.addEventListener('change', () => {
        this.prefs.rawAudio = el.rawAudioChk.checked;
        this.savePreferences();
        if (this.running && this.mode === 'mic') this.restartMicStreamInPlace();
        else this.updateAudioTelemetry();
      });

      el.micDeviceSelect.addEventListener('change', () => {
        this.selectedDeviceId = el.micDeviceSelect.value;
        if (this.running && this.mode === 'mic') this.restartMicStreamInPlace();
      });

      el.strictnessSelect.addEventListener('change', () => {
        this.prefs.strictness = el.strictnessSelect.value;
        this.savePreferences();
      });

      el.enforceSlashChk.addEventListener('change', () => {
        this.prefs.enforceSlash = el.enforceSlashChk.checked;
        this.savePreferences();
      });

      if (el.detectionEngineSelect) {
        el.detectionEngineSelect.addEventListener('change', () => {
          this.prefs.detectionEngine = el.detectionEngineSelect.value === 'local' ? 'local' : 'gpu';
          this.savePreferences();
          if (this.running && this.mode === 'mic') {
            this.startGpuStreamIfEnabled();
          }
          this.updateGpuBadge();
          this.updateAudioUI();
          this.updateAudioTelemetry();
        });
      }

      if (el.gpuServerUrlInput) {
        el.gpuServerUrlInput.addEventListener('change', () => {
          const val = el.gpuServerUrlInput.value.trim();
          this.prefs.gpuServerUrl = val || GpuChordClient.getDefaultGpuServerUrl(window.location);
          el.gpuServerUrlInput.value = this.prefs.gpuServerUrl;
          this.updateGpuCertLink();
          this.savePreferences();
          if (this.running && this.mode === 'mic' && this.prefs.detectionEngine === 'gpu') {
            this.startGpuStreamIfEnabled();
          }
        });
      }

      if (el.gpuTokenInput) {
        el.gpuTokenInput.addEventListener('change', () => {
          this.prefs.gpuToken = el.gpuTokenInput.value;
          this.savePreferences();
          if (this.running && this.mode === 'mic' && this.prefs.detectionEngine === 'gpu') {
            this.startGpuStreamIfEnabled();
          }
        });
      }

      if (el.gpuTestBtn) {
        el.gpuTestBtn.addEventListener('click', async () => {
          this.updateGpuBadge('Testing...');
          const res = await this.gpuClient.testConnection(
            this.prefs.gpuServerUrl,
            this.prefs.gpuToken
          );
          if (res.ok) {
            this.updateGpuBadge(`OK · ${res.gpuName} (${res.modelMode})`);
          } else {
            this.updateGpuBadge(`Failed: ${res.error}`);
          }
        });
      }

      el.themeSelect.addEventListener('change', () => {
        this.applyTheme(el.themeSelect.value);
        this.savePreferences();
      });

      el.pianoRangeSelect.addEventListener('change', () => {
        this.prefs.pianoRange = el.pianoRangeSelect.value;
        this.savePreferences();
        this.pianoView.ensureRange(this.prefs.pianoRange, this.session.currentTarget, this.inversion);
        this.renderLiveViews();
      });

      el.presetSelect.addEventListener('change', () => {
        const p = PRESETS.find(x => x.id === el.presetSelect.value);
        if (p) this.loadSequence(p.seq, p.id);
      });

      el.customSeqForm.addEventListener('submit', (e) => {
        e.preventDefault();
        this.loadSequence(el.customSeqInput.value);
      });

      el.loopToggle.addEventListener('change', () => {
        this.session.loop = el.loopToggle.checked;
        if (this.session.loop && this.session.completed) this.resetProgress();
      });

      el.metroToggleBtn.addEventListener('click', () => this.toggleMetronome());
      el.bpmSelect.addEventListener('change', () => {
        this.bpm = Number(el.bpmSelect.value);
        if (this.metroOn) {
          clearInterval(this.metroTimer);
          this.metroTimer = setInterval(() => this.fireMetronomeBeat(), Math.round(60000 / this.bpm));
        }
      });

      el.resetSeqBtn.addEventListener('click', () => this.resetProgress());
      el.playAgainBtn.addEventListener('click', () => this.resetProgress());
      el.nextPresetBtn.addEventListener('click', () => {
        const curIdx = PRESETS.findIndex(p => p.id === el.presetSelect.value);
        const next = PRESETS[(curIdx + 1) % PRESETS.length];
        this.loadSequence(next.seq, next.id);
      });

      el.skipChordBtn.addEventListener('click', () => {
        if (this.session.completed || this.session.sequence.length === 0) return;
        this.handleAdvanceEvent(this.session.advanceStep(performance.now(), true));
      });

      el.hearTargetBtn.addEventListener('click', () => {
        const target = this.session.currentTarget;
        if (target) this.playChordPreview(target, false, 1.3);
      });

      el.voicingSegmented.addEventListener('click', (e) => {
        const btn = e.target.closest('.voicing-btn');
        if (!btn || btn.classList.contains('hidden')) return;
        const target = this.session.currentTarget;
        if (!target) return;
        const inv = Number(btn.dataset.inversion);
        if (!Number.isInteger(inv) || inv < 0 || inv >= target.intervals.length) return;
        this.inversion = inv;
        this.stageView.updateVoicingUI(this.session, this.inversion);
        this.pianoView.ensureRange(this.prefs.pianoRange, target, this.inversion);
        this.renderLiveViews();
      });

      const colorSchemeMql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
      if (colorSchemeMql && typeof colorSchemeMql.addEventListener === 'function') {
        colorSchemeMql.addEventListener('change', () => {
          if (this.prefs.theme === 'auto') this.applyTheme('auto');
        });
      }

      let resizeTimer = null;
      window.addEventListener('resize', () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          this.pianoView.ensureRange(this.prefs.pianoRange, this.session.currentTarget, this.inversion);
          this.renderLiveViews();
        }, 80);
      });
    }

    registerServiceWorker() {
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
    }
  }

  new ChordTrainerApp().init();
})();
