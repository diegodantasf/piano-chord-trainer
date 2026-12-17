(function (rootScope) {
  'use strict';

  const DSP = rootScope && rootScope.ChordDSP;
  const GpuChordClient = rootScope && rootScope.GpuChordClient;
  if (!DSP) {
    throw new Error('ChordDSP module must be loaded before audio-engine.js.');
  }

  // ===========================================================================
  // WEB AUDIO ENGINE
  // Mic 6th/8th-order Butterworth bandpass (48–4500 Hz) + Gain + Analyser + Synth
  // ===========================================================================
  class AudioEngine {
    constructor({ onMicEnded, onWakeLockChange } = {}) {
      this.onMicEnded = onMicEnded || null;
      this.onWakeLockChange = onWakeLockChange || null;

      this.ctx = null;
      this.analyser = null;
      this.silentSink = null;
      this.micFilters = [];
      this.micGainNode = null;
      this.pcmTapGain = null;
      this.micStream = null;
      this.micSource = null;
      this.synthBus = null;

      this.freqBuf = null;
      this.timeBuf = null;
      this.micGain = 1.0;
      this.wakeLock = null;

      this._pcmTapCb = null;
      this._pcmTapNode = null;
      this._pcmTapIsWorklet = false;
      this._pcmPending = [];
      this._pcmTapGen = 0;
      this._pcmRingBuffer = new Int16Array(24000);
      this._pcmRingWriteIdx = 0;
      this._pcmRingFilled = 0;

      this.activePadVoices = [];
      this.pendingPadTimers = [];
    }

    get isContextReady() {
      return Boolean(this.ctx && this.analyser);
    }

    get sampleRate() {
      return this.ctx ? this.ctx.sampleRate : 0;
    }

    get fftSize() {
      return this.analyser ? this.analyser.fftSize : 0;
    }

    get hasWakeLock() {
      return Boolean(this.wakeLock);
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AudioCtx();
      }

      if (!this.analyser) {
        this.analyser = this.ctx.createAnalyser();
        const targetFft = DSP.chooseFftSize(this.ctx.sampleRate);
        try {
          this.analyser.fftSize = targetFft;
        } catch {
          this.analyser.fftSize = 8192;
        }
        this.analyser.smoothingTimeConstant = 0.25;
        this.freqBuf = new Float32Array(this.analyser.frequencyBinCount);
        this.timeBuf = new Float32Array(this.analyser.fftSize);

        // Muted GainNode(0) sink keeps Chrome Mobile's MediaStream pull graph active
        // without outputting anything to speakers (zero acoustic feedback).
        this.silentSink = this.ctx.createGain();
        this.silentSink.gain.value = 0;
        this.analyser.connect(this.silentSink);
        this.silentSink.connect(this.ctx.destination);
      }

      if (!this.micGainNode) {
        this.micGainNode = this.ctx.createGain();
        this.micGainNode.gain.value = this.micGain;
        this.micGainNode.connect(this.analyser);
      }

      if (!this.pcmTapGain) {
        this.pcmTapGain = this.ctx.createGain();
        this.pcmTapGain.gain.value = this.micGain;
      }

      // 6th/8th-order Butterworth bandpass filter chain on mic path ONLY (48–4500 Hz)
      if (this.micFilters.length === 0) {
        const stages = DSP.getMicFilterStages(this.ctx.sampleRate);
        this.micFilters = stages.map((spec) => {
          const bq = this.ctx.createBiquadFilter();
          bq.type = spec.type;
          bq.frequency.value = spec.frequencyHz;
          bq.Q.value = spec.qDb;
          return bq;
        });
        for (let i = 0; i < this.micFilters.length - 1; i++) {
          this.micFilters[i].connect(this.micFilters[i + 1]);
        }
        this.micFilters[this.micFilters.length - 1].connect(this.micGainNode);
      }

      if (!this.synthBus) {
        this.synthBus = this.ctx.createGain();
        this.synthBus.gain.value = 0.55;
        this.synthBus.connect(this.ctx.destination);
      }

      return this.ctx;
    }

    resumeIfSuspended() {
      if (this.ctx && this.ctx.state !== 'running') {
        return this.ctx.resume().catch(() => {});
      }
      return Promise.resolve();
    }

    setMicGain(value) {
      this.micGain = value;
      if (this.micGainNode && this.ctx) {
        try {
          this.micGainNode.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
        } catch {
          this.micGainNode.gain.value = value;
        }
      }
      if (this.pcmTapGain && this.ctx) {
        try {
          this.pcmTapGain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015);
        } catch {
          this.pcmTapGain.gain.value = value;
        }
      }
    }

    readFrame() {
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      this.analyser.getFloatFrequencyData(this.freqBuf);
      const sampleRate = this.ctx.sampleRate;
      const rms = DSP.computeWindowRms(this.timeBuf, sampleRate);
      return {
        timeBuf: this.timeBuf,
        freqBuf: this.freqBuf,
        rms,
        sampleRate,
        fftSize: this.analyser.fftSize,
      };
    }

    static buildMicConstraints(rawAudio, deviceId) {
      const audio = rawAudio
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : {};
      if (deviceId) audio.deviceId = { exact: deviceId };
      return Object.keys(audio).length > 0 ? { audio } : { audio: true };
    }

    async requestMicStream({ rawAudio, deviceId }) {
      const candidates = [{ constraints: AudioEngine.buildMicConstraints(rawAudio, deviceId), clearDev: false }];
      if (deviceId) {
        candidates.push({ constraints: AudioEngine.buildMicConstraints(rawAudio, ''), clearDev: true });
      }
      if (rawAudio || deviceId) {
        candidates.push({ constraints: { audio: true }, clearDev: Boolean(deviceId) });
      }

      let lastErr = null;
      for (let i = 0; i < candidates.length; i++) {
        const { constraints, clearDev } = candidates[i];
        try {
          const stream = await navigator.mediaDevices.getUserMedia(constraints);
          return { stream, clearedDevice: clearDev };
        } catch (err) {
          lastErr = err;
          const name = err && err.name ? err.name : '';
          const retryable = name === 'OverconstrainedError' || name === 'TypeError' ||
            (i === 0 && Boolean(deviceId) && name === 'NotFoundError');
          if (!retryable) throw err;
        }
      }
      throw lastErr;
    }

    attachMicStream(stream) {
      this.disconnectMic();
      const ctx = this.ensureContext();
      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);
      this.micSource.connect(this.micFilters[0]);
      if (this.pcmTapGain) {
        this.micSource.connect(this.pcmTapGain);
      }
      if (this._pcmTapCb) {
        this._attachPcmTapNode();
      }

      stream.getAudioTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          if (this.micStream === stream && this.onMicEnded) {
            this.onMicEnded(stream);
          }
        });
      });
    }

    disconnectMic() {
      this._detachPcmTapNode();
      this._resetPcmRingBuffer();
      if (this.micSource) {
        try { this.micSource.disconnect(); } catch {}
        this.micSource = null;
      }
      if (this.micStream) {
        this.micStream.getTracks().forEach((t) => {
          try { t.stop(); } catch {}
        });
        this.micStream = null;
      }
    }

    enablePcmTap(onChunk16k) {
      this._pcmTapCb = typeof onChunk16k === 'function' ? onChunk16k : null;
      this._pcmPending = [];
      if (this._pcmTapCb && this.micSource && this.ctx) {
        return this._attachPcmTapNode();
      }
      return Promise.resolve();
    }

    disablePcmTap() {
      this._pcmTapCb = null;
      this._pcmPending = [];
      this._detachPcmTapNode();
    }

    _resetPcmRingBuffer() {
      this._pcmRingBuffer.fill(0);
      this._pcmRingWriteIdx = 0;
      this._pcmRingFilled = 0;
    }

    _pushPcmRing(pcm16) {
      const cap = this._pcmRingBuffer.length;
      for (let i = 0; i < pcm16.length; i++) {
        this._pcmRingBuffer[this._pcmRingWriteIdx] = pcm16[i];
        this._pcmRingWriteIdx = (this._pcmRingWriteIdx + 1) % cap;
        if (this._pcmRingFilled < cap) this._pcmRingFilled++;
      }
    }

    getRecentPcm16(durationSec = 1.5) {
      const cap = this._pcmRingBuffer.length;
      const wanted = Math.max(0, Math.min(this._pcmRingFilled, Math.round(durationSec * 16000)));
      if (wanted === 0) return new Int16Array(0);
      const out = new Int16Array(wanted);
      const start = (this._pcmRingWriteIdx - wanted + cap) % cap;
      if (start + wanted <= cap) {
        out.set(this._pcmRingBuffer.subarray(start, start + wanted), 0);
      } else {
        const firstLen = cap - start;
        out.set(this._pcmRingBuffer.subarray(start, cap), 0);
        out.set(this._pcmRingBuffer.subarray(0, wanted - firstLen), firstLen);
      }
      return out;
    }

    _detachPcmTapNode() {
      this._pcmTapGen++;
      if (this.pcmTapGain) {
        try {
          this.pcmTapGain.disconnect();
        } catch {}
      }
      if (this._pcmTapNode) {
        try {
          if (this._pcmTapIsWorklet && this._pcmTapNode.port) {
            this._pcmTapNode.port.onmessage = null;
          } else {
            this._pcmTapNode.onaudioprocess = null;
          }
          this._pcmTapNode.disconnect();
        } catch {}
        this._pcmTapNode = null;
        this._pcmTapIsWorklet = false;
      }
    }

    async _attachPcmTapNode() {
      this._detachPcmTapNode();
      if (!this._pcmTapCb || !this.micSource || !this.ctx || !this.silentSink) return;
      const gen = this._pcmTapGen;
      const ctx = this.ctx;
      const chunkSamples = 800; // 50 ms @ 16 kHz
      const tapSource = this.pcmTapGain || this.micSource;
      const resampler = GpuChordClient && GpuChordClient.StreamingDownsampler
        ? new GpuChordClient.StreamingDownsampler(ctx.sampleRate, 16000)
        : null;

      const handleBlock = (floatBlock) => {
        if (gen !== this._pcmTapGen || !this._pcmTapCb) return;
        const pcm16 = resampler
          ? resampler.process(floatBlock)
          : (GpuChordClient
            ? GpuChordClient.downsampleFloatToInt16(floatBlock, ctx.sampleRate, 16000)
            : new Int16Array(0));
        this._pushPcmRing(pcm16);
        for (let i = 0; i < pcm16.length; i++) this._pcmPending.push(pcm16[i]);
        while (this._pcmPending.length >= chunkSamples) {
          const out = new Int16Array(this._pcmPending.splice(0, chunkSamples));
          this._pcmTapCb(out);
        }
      };

      if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
        try {
          if (!ctx.__pianoPcmTapLoaded) {
            const code = `
              class PianoPcmTapProcessor extends AudioWorkletProcessor {
                process(inputs) {
                  const ch = inputs[0] && inputs[0][0];
                  if (ch && ch.length) this.port.postMessage(new Float32Array(ch));
                  return true;
                }
              }
              registerProcessor('piano-pcm-tap', PianoPcmTapProcessor);
            `;
            const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
            try {
              await ctx.audioWorklet.addModule(blobUrl);
              ctx.__pianoPcmTapLoaded = true;
            } finally {
              URL.revokeObjectURL(blobUrl);
            }
          }
          if (gen !== this._pcmTapGen || !this.micSource || this.ctx !== ctx) return;
          const node = new AudioWorkletNode(ctx, 'piano-pcm-tap');
          node.port.onmessage = (e) => handleBlock(e.data);
          tapSource.connect(node);
          node.connect(this.silentSink);
          this._pcmTapNode = node;
          this._pcmTapIsWorklet = true;
          return;
        } catch {
          // Fall back to ScriptProcessorNode below
        }
      }

      if (gen !== this._pcmTapGen || !this.micSource || this.ctx !== ctx) return;
      if (typeof ctx.createScriptProcessor === 'function') {
        const sp = ctx.createScriptProcessor(2048, 1, 1);
        sp.onaudioprocess = (e) => handleBlock(e.inputBuffer.getChannelData(0));
        tapSource.connect(sp);
        sp.connect(this.silentSink);
        this._pcmTapNode = sp;
        this._pcmTapIsWorklet = false;
      }
    }

    hasLiveMicTrack() {
      return Boolean(this.micStream && this.micStream.getAudioTracks().some(t => t.readyState === 'live'));
    }

    async enumerateInputs() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return null;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter(d => d.kind === 'audioinput' && d.deviceId);
      } catch {
        return null;
      }
    }

    static classifyMicError(err = null) {
      const proto = window.location.protocol;
      const isLocalFileUri = proto === 'content:' || proto === 'file:';
      const isSecure = window.isSecureContext !== false;
      const errName = err && err.name ? err.name : '';
      const errMsg = err && err.message ? err.message : '';

      if (isLocalFileUri) {
        return {
          title: `Microphone blocked on ${proto}// local file URL`,
          body: `Chrome Mobile blocks live microphone access when opening HTML files directly via ${proto}//${errName ? ` (${errName})` : ''}. Open this app from your GitHub Pages HTTPS URL (or http://localhost) for live microphone access, or use Test Piano mode below.`,
        };
      }
      if (!isSecure) {
        return {
          title: 'HTTPS required for live microphone access',
          body: `Browsers only allow microphone capture on HTTPS pages (such as GitHub Pages) or http://localhost — plain HTTP (${window.location.origin}) is blocked. Open over HTTPS or use Test Piano mode below.`,
        };
      }
      if (!err) {
        return {
          title: 'Microphone API unavailable in this browser',
          body: 'This browser context does not expose navigator.mediaDevices.getUserMedia. Switch to Test Piano mode below to test live FFT chord detection.',
        };
      }
      if (errName === 'NotAllowedError' || errName === 'SecurityError') {
        return {
          title: 'Microphone permission denied',
          body: `Browser returned ${errName}. Tap the site settings / lock icon in Chrome's address bar to allow Microphone for this page (and check Chrome's Android Microphone permission), then tap Listen again.`,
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
          body: `Another app or phone call may be using the microphone (${errName}). Close other audio apps and tap Listen again.`,
        };
      }
      return {
        title: 'Microphone access failed',
        body: `Browser returned ${errName || 'Error'}: ${errMsg || String(err)}. Try again or switch to Test Piano mode below.`,
      };
    }

    // Play multi-harmonic acoustic piano note via Web Audio.
    // When routeToAnalyser is true (Test Piano mode), taps directly into analyser
    // (bypassing mic bandpass filter and micGainNode).
    triggerPianoNote(midi, { durationSec = 1.25, routeToAnalyser = false, velocity = 0.22, a4Hz = 440 } = {}) {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      const now = ctx.currentTime;
      const freq = a4Hz * Math.pow(2, (midi - 69) / 12);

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
      noteGain.connect(this.synthBus);
      if (routeToAnalyser && this.analyser) {
        const tapGain = ctx.createGain();
        tapGain.gain.value = 1.25;
        noteGain.connect(tapGain);
        tapGain.connect(this.analyser);
      }
      return { oscs, noteGain };
    }

    releaseVoiceSmoothly(voice, fadeSec = 0.10) {
      if (!voice || !this.ctx) return;
      const now = this.ctx.currentTime;
      try {
        voice.noteGain.gain.cancelScheduledValues(now);
        voice.noteGain.gain.setValueAtTime(Math.max(0.0001, voice.noteGain.gain.value), now);
        voice.noteGain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
        voice.oscs.forEach((o) => { try { o.stop(now + fadeSec + 0.03); } catch {} });
      } catch {}
    }

    fadeOutPadVoices() {
      for (const id of this.pendingPadTimers) clearTimeout(id);
      this.pendingPadTimers = [];
      if (!this.ctx || this.activePadVoices.length === 0) {
        this.activePadVoices = [];
        return;
      }
      for (const v of this.activePadVoices) this.releaseVoiceSmoothly(v, 0.045);
      this.activePadVoices = [];
    }

    playPreviewChord(midis, { routeToAnalyser = false, durationSec = 1.35, a4Hz = 440 } = {}) {
      if (routeToAnalyser) this.fadeOutPadVoices();
      const staggerMs = routeToAnalyser ? 4 : 18;
      const velocity = 0.26 / Math.sqrt(Math.max(1, midis.length));
      const created = [];
      midis.forEach((m, i) => {
        const timerId = setTimeout(() => {
          const voice = this.triggerPianoNote(m, { durationSec, routeToAnalyser, velocity, a4Hz });
          if (routeToAnalyser) created.push(voice);
        }, i * staggerMs);
        if (routeToAnalyser) this.pendingPadTimers.push(timerId);
      });
      if (routeToAnalyser) this.activePadVoices = created;
    }

    playMetroClick(accent) {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
      g.gain.setValueAtTime(accent ? 0.10 : 0.06, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    }

    async acquireWakeLock(isStillRunning) {
      if (!('wakeLock' in navigator) || !isStillRunning() || document.hidden || this.wakeLock) return;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!isStillRunning()) {
          try { await sentinel.release(); } catch {}
          return;
        }
        this.wakeLock = sentinel;
        sentinel.addEventListener('release', () => {
          if (this.wakeLock === sentinel) {
            this.wakeLock = null;
            if (this.onWakeLockChange) this.onWakeLockChange();
          }
        });
        if (this.onWakeLockChange) this.onWakeLockChange();
      } catch {
        // Wake Lock may be unavailable or denied in battery saver mode.
      }
    }

    async releaseWakeLock() {
      if (!this.wakeLock) return;
      const sentinel = this.wakeLock;
      this.wakeLock = null;
      try { await sentinel.release(); } catch {}
      if (this.onWakeLockChange) this.onWakeLockChange();
    }
  }

  if (rootScope) {
    rootScope.AudioEngine = AudioEngine;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
