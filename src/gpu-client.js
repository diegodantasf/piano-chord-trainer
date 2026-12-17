(function (rootScope) {
  'use strict';

  const DEFAULT_GPU_WS_URL = 'wss://192.168.18.5:8765/ws/stream';
  const CENTER_MIDI_MIN = 48; // C3
  const CENTER_MIDI_MAX = 76; // E5

  const EXTENDED_QUALITY_MAP = {
    maj9: 'maj7',
    '9': '7',
    m9: 'm7',
  };

  function isPrivateLanHost(hostname) {
    if (!hostname) return false;
    if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    const m172 = hostname.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (m172) {
      const second = Number(m172[1]);
      return second >= 16 && second <= 31;
    }
    return false;
  }

  function getDefaultGpuServerUrl(loc) {
    if (
      loc &&
      isPrivateLanHost(loc.hostname) &&
      String(loc.port) === '8765'
    ) {
      const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${loc.host}/ws/stream`;
    }
    return DEFAULT_GPU_WS_URL;
  }

  function deriveHttpUrls(wsUrl) {
    const fallback = {
      healthUrl: 'https://192.168.18.5:8765/health',
      uiUrl: 'https://192.168.18.5:8765/',
      hooksBaseUrl: 'https://192.168.18.5:8765/hooks',
    };
    if (!wsUrl || typeof wsUrl !== 'string') return fallback;
    try {
      const parsed = new URL(wsUrl.trim());
      const httpProto = parsed.protocol === 'ws:' ? 'http:' : 'https:';
      const origin = `${httpProto}//${parsed.host}`;
      return {
        healthUrl: `${origin}/health`,
        uiUrl: `${origin}/`,
        hooksBaseUrl: `${origin}/hooks`,
      };
    } catch {
      return fallback;
    }
  }

  function _buildHannLowPassTaps(inSr, outSr) {
    const radius = 3; // 7-tap FIR (-3 .. +3)
    const cutoffHz = Math.min(0.45 * outSr, 7200);
    const fc = cutoffHz / inSr;
    const taps = new Float64Array(radius * 2 + 1);
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const ideal = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
      const hann = 0.5 * (1 + Math.cos((Math.PI * k) / (radius + 1)));
      const w = ideal * hann;
      taps[k + radius] = w;
      sum += w;
    }
    if (sum !== 0) {
      for (let i = 0; i < taps.length; i++) taps[i] /= sum;
    }
    return taps;
  }

  function downsampleFloatToInt16(floatArr, inSr, outSr = 16000) {
    if (!floatArr || floatArr.length === 0) return new Int16Array(0);
    const n = floatArr.length;
    if (!inSr || inSr === outSr) {
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) {
        const s = Math.max(-1, Math.min(1, floatArr[i]));
        out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      }
      return out;
    }

    const ratio = inSr / outSr;
    const outLen = Math.floor(n / ratio);
    if (outLen <= 0) return new Int16Array(0);
    const out = new Int16Array(outLen);

    let src = floatArr;
    if (inSr > outSr) {
      const taps = _buildHannLowPassTaps(inSr, outSr);
      const radius = 3;
      const filtered = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          const idx = Math.max(0, Math.min(n - 1, i + k));
          acc += floatArr[idx] * taps[k + radius];
        }
        filtered[i] = acc;
      }
      src = filtered;
    }

    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(n - 1, idx0 + 1);
      const frac = pos - idx0;
      const sample = src[idx0] * (1 - frac) + src[idx1] * frac;
      const s = Math.max(-1, Math.min(1, sample));
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }

  function _firAt(arr, centerIdx, taps, radius) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      acc += arr[centerIdx + k] * taps[k + radius];
    }
    return acc;
  }

  class StreamingDownsampler {
    constructor(inSr, outSr = 16000) {
      this.inSr = Number(inSr) || outSr;
      this.outSr = Number(outSr) || 16000;
      this.passthrough = !this.inSr || this.inSr === this.outSr;
      this.ratio = this.passthrough ? 1 : this.inSr / this.outSr;
      this.radius = 3;
      this.taps = !this.passthrough && this.inSr > this.outSr
        ? _buildHannLowPassTaps(this.inSr, this.outSr)
        : null;
      this.pad = this.taps ? this.radius : 0;
      this._buf = new Float32Array(this.pad);
      this._pos = this.pad;
    }

    reset() {
      this._buf = new Float32Array(this.pad);
      this._pos = this.pad;
    }

    process(floatBlock) {
      if (!floatBlock || floatBlock.length === 0) return new Int16Array(0);
      if (this.passthrough) {
        const out = new Int16Array(floatBlock.length);
        for (let i = 0; i < floatBlock.length; i++) {
          const s = Math.max(-1, Math.min(1, floatBlock[i]));
          out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
        }
        return out;
      }

      const combined = new Float32Array(this._buf.length + floatBlock.length);
      combined.set(this._buf, 0);
      combined.set(floatBlock, this._buf.length);

      const pad = this.pad;
      const limit = combined.length - 1 - pad;
      let pos = this._pos;
      if (pos >= limit) {
        this._buf = combined;
        return new Int16Array(0);
      }

      const maxOut = Math.floor((limit - pos) / this.ratio) + 2;
      const out = new Int16Array(maxOut);
      let count = 0;
      const taps = this.taps;
      const radius = this.radius;
      const ratio = this.ratio;

      while (true) {
        const idx0 = Math.floor(pos);
        if (idx0 + 1 + pad >= combined.length) break;
        const frac = pos - idx0;
        let sample;
        if (taps) {
          const y0 = _firAt(combined, idx0, taps, radius);
          if (frac > 1e-9) {
            const y1 = _firAt(combined, idx0 + 1, taps, radius);
            sample = y0 * (1 - frac) + y1 * frac;
          } else {
            sample = y0;
          }
        } else {
          sample = combined[idx0] * (1 - frac) + combined[idx0 + 1] * frac;
        }
        const s = Math.max(-1, Math.min(1, sample));
        out[count++] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
        pos += ratio;
      }

      const keepFrom = Math.max(0, Math.floor(pos) - pad);
      this._buf = combined.slice(keepFrom);
      this._pos = pos - keepFrom;
      return count === out.length ? out : out.subarray(0, count);
    }
  }

  function adaptGpuMessageToSessionFrame(msg, rms, catalog) {
    const safeRms = typeof rms === 'number' && Number.isFinite(rms) ? rms : 0;
    const chroma = new Float32Array(12);
    const chromaL2 = new Float32Array(12);
    const rawPcEnergy = new Float32Array(12);
    const activeMidis = new Set(Array.isArray(msg && msg.active_midis) ? msg.active_midis : []);

    if (msg && Array.isArray(msg.active_notes) && msg.active_notes.length > 0) {
      for (const note of msg.active_notes) {
        const pc = typeof note.pitch_class === 'number'
          ? ((note.pitch_class % 12) + 12) % 12
          : (typeof note.midi === 'number' ? ((note.midi % 12) + 12) % 12 : -1);
        if (pc < 0) continue;
        const prob = typeof note.frame_prob === 'number'
          ? note.frame_prob
          : (typeof note.peak_prob === 'number' ? note.peak_prob : 0.8);
        const val = Math.max(0.25, Math.min(1.0, prob / 0.75));
        if (val > chroma[pc]) chroma[pc] = val;
        if (typeof note.midi === 'number') activeMidis.add(note.midi);
      }
    } else {
      for (const midi of activeMidis) {
        const pc = ((midi % 12) + 12) % 12;
        chroma[pc] = 1.0;
      }
    }

    let l2Sq = 0;
    let activePcCount = 0;
    for (let pc = 0; pc < 12; pc++) {
      if (chroma[pc] > 0) {
        activePcCount++;
        l2Sq += chroma[pc] * chroma[pc];
        rawPcEnergy[pc] = chroma[pc] * Math.max(0.01, safeRms);
      }
    }
    if (l2Sq > 0) {
      const inv = 1 / Math.sqrt(l2Sq);
      for (let pc = 0; pc < 12; pc++) chromaL2[pc] = chroma[pc] * inv;
    }

    const lowestBassPc = msg && typeof msg.bass_pc === 'number' ? msg.bass_pc : -1;
    const lowestBassMidi = msg && typeof msg.bass_midi === 'number' ? msg.bass_midi : -1;
    const chromaRes = {
      chroma,
      chromaL2,
      rawPcEnergy,
      lowestBassPc,
      lowestBassMidi,
      activeMidis,
      maxDb: msg && typeof msg.rms_db === 'number' ? msg.rms_db : -90,
      isNoise: false,
    };

    const rawLabel = msg && (msg.raw_chord !== undefined ? msg.raw_chord : msg.chord);
    const hasChord = Boolean(
      msg &&
      rawLabel &&
      rawLabel !== 'N' &&
      msg.chord !== 'N' &&
      typeof msg.root_pc === 'number'
    );

    let entry = null;
    if (hasChord && Array.isArray(catalog)) {
      const rawQual = typeof msg.quality === 'string' ? msg.quality : '';
      const mappedQual = EXTENDED_QUALITY_MAP[rawQual] !== undefined
        ? EXTENDED_QUALITY_MAP[rawQual]
        : rawQual;
      entry = catalog.find(c => c.root === msg.root_pc && c.typeId === mappedQual) || null;
    }

    const conf = msg && typeof msg.confidence === 'number' ? msg.confidence : 0;
    const detection = entry
      ? {
          best: { chord: entry, score: 0.35 + conf / 1.45 },
          second: null,
          confidence: conf,
          isSingleNote: false,
          isNoise: false,
        }
      : {
          best: null,
          second: null,
          confidence: 0,
          isSingleNote: activePcCount === 1,
          isNoise: false,
        };

    const gpuOnsetSpreadMs = msg && typeof msg.onset_spread_ms === 'number'
      ? msg.onset_spread_ms
      : null;

    return { chromaRes, detection, gpuOnsetSpreadMs };
  }

  function fuseGpuAndLocalFrame(gpuAdapted, localChroma, localDetection, opts = {}) {
    const gpuDet = gpuAdapted && gpuAdapted.detection;
    const gpuBest = gpuDet && gpuDet.best;
    const gpuConf = gpuDet && typeof gpuDet.confidence === 'number' ? gpuDet.confidence : 0;
    const gpuSpread = gpuAdapted ? gpuAdapted.gpuOnsetSpreadMs : null;
    const gpuChroma = gpuAdapted ? gpuAdapted.chromaRes : null;
    const maxMidi = typeof opts.maxMidi === 'number' ? opts.maxMidi : CENTER_MIDI_MAX;

    if (gpuBest && gpuConf >= 0.50) {
      return {
        chromaRes: gpuChroma,
        detection: gpuDet,
        gpuOnsetSpreadMs: gpuSpread,
        source: 'gpu',
        confirmMsOverride: 100,
        isGpuConfident: true,
      };
    }

    const localValid = Boolean(
      localDetection &&
      !localDetection.isNoise &&
      !localDetection.isSingleNote &&
      localDetection.best
    );
    const localConf = localValid && typeof localDetection.confidence === 'number'
      ? localDetection.confidence
      : 0;
    const localBassMidi = localChroma && typeof localChroma.lowestBassMidi === 'number'
      ? localChroma.lowestBassMidi
      : -1;

    if (maxMidi > CENTER_MIDI_MAX && localValid && localConf >= 0.52 && localBassMidi >= 72) {
      return {
        chromaRes: localChroma,
        detection: localDetection,
        gpuOnsetSpreadMs: null,
        source: 'fft_high_rescue',
        confirmMsOverride: null,
        isGpuConfident: false,
      };
    }

    if (
      gpuBest &&
      gpuConf >= 0.20 &&
      localValid &&
      localConf >= 0.50 &&
      localDetection.best.chord.key === gpuBest.chord.key
    ) {
      return {
        chromaRes: localChroma,
        detection: localDetection,
        gpuOnsetSpreadMs: gpuSpread,
        source: 'gpu_fft_corroborated',
        confirmMsOverride: 120,
        isGpuConfident: true,
      };
    }

    return {
      chromaRes: gpuChroma,
      detection: gpuDet,
      gpuOnsetSpreadMs: gpuSpread,
      source: 'gpu',
      confirmMsOverride: 100,
      isGpuConfident: false,
    };
  }

  class GpuChordClient {
    constructor({ onStateChange, onMessage } = {}) {
      this.onStateChange = onStateChange || null;
      this.onMessage = onMessage || null;

      this.url = DEFAULT_GPU_WS_URL;
      this.token = '';
      this.minMidi = CENTER_MIDI_MIN;
      this.maxMidi = CENTER_MIDI_MAX;
      this.active = false;
      this.state = 'disconnected';
      this.ws = null;
      this.reconnectTimer = null;
      this.backoffMs = 2000;

      this.lastMessage = null;
      this.lastMessageMs = 0;
      this.lastInferMs = 0;
      this.lastError = '';
    }

    _setState(state, info = {}) {
      this.state = state;
      if (info.error !== undefined) this.lastError = info.error;
      if (this.onStateChange) {
        this.onStateChange(state, { ...info, inferMs: this.lastInferMs });
      }
    }

    _buildWsUrl(baseUrl, token, minMidi = this.minMidi, maxMidi = this.maxMidi) {
      const parsed = new URL((baseUrl || DEFAULT_GPU_WS_URL).trim());
      parsed.searchParams.set('sr', '16000');
      parsed.searchParams.set('format', 'int16');
      parsed.searchParams.set('window_s', '1.2');
      parsed.searchParams.set('hop_ms', '80');
      parsed.searchParams.set('tail_ms', '100');
      parsed.searchParams.set('edge_skip_ms', '20');
      parsed.searchParams.set('min_midi', String(typeof minMidi === 'number' ? minMidi : CENTER_MIDI_MIN));
      parsed.searchParams.set('max_midi', String(typeof maxMidi === 'number' ? maxMidi : CENTER_MIDI_MAX));
      parsed.searchParams.set('smooth', 'false');
      if (token) parsed.searchParams.set('token', token);
      else parsed.searchParams.delete('token');
      return parsed.toString();
    }

    connect(url = this.url, token = this.token, rangeOpts = null) {
      this.url = url || DEFAULT_GPU_WS_URL;
      this.token = token || '';
      if (rangeOpts && typeof rangeOpts.minMidi === 'number') this.minMidi = rangeOpts.minMidi;
      if (rangeOpts && typeof rangeOpts.maxMidi === 'number') this.maxMidi = rangeOpts.maxMidi;
      this.active = true;
      this.backoffMs = 2000;
      this._clearReconnect();
      this._openSocket();
    }

    _clearReconnect() {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    }

    _scheduleReconnect() {
      this._clearReconnect();
      if (!this.active) return;
      const delay = this.backoffMs;
      this.backoffMs = Math.min(15000, this.backoffMs * 2);
      this.reconnectTimer = setTimeout(() => {
        if (this.active) this._openSocket();
      }, delay);
    }

    _openSocket() {
      this._closeSocketOnly();
      if (typeof WebSocket !== 'function') {
        this._setState('error', { error: 'WebSocket unavailable' });
        return;
      }

      let fullUrl;
      try {
        fullUrl = this._buildWsUrl(this.url, this.token);
      } catch {
        this._setState('error', { error: 'Invalid WebSocket URL' });
        return;
      }

      this._setState('connecting', { url: fullUrl });
      let socket;
      try {
        socket = new WebSocket(fullUrl);
        socket.binaryType = 'arraybuffer';
      } catch (err) {
        this._setState('error', { error: (err && err.message) || 'Failed to open WebSocket' });
        this._scheduleReconnect();
        return;
      }

      this.ws = socket;

      socket.onopen = () => {
        if (this.ws !== socket) return;
        this.backoffMs = 2000;
        this._setState('connected', { url: fullUrl });
      };

      socket.onmessage = (ev) => {
        if (this.ws !== socket) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg && msg.type === 'chord') {
            this.lastMessage = msg;
            this.lastMessageMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (typeof msg.infer_ms === 'number') this.lastInferMs = msg.infer_ms;
            if (this.onMessage) this.onMessage(msg);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        this._setState('error', { error: 'GPU server unreachable (local fallback active)' });
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        this.ws = null;
        if (!this.active) {
          this._setState('disconnected');
        } else {
          this._setState('error', { error: 'GPU server disconnected (retrying)' });
          this._scheduleReconnect();
        }
      };
    }

    _closeSocketOnly() {
      if (this.ws) {
        const s = this.ws;
        this.ws = null;
        try { s.onopen = s.onmessage = s.onerror = s.onclose = null; } catch {}
        try { s.close(); } catch {}
      }
    }

    disconnect() {
      this.active = false;
      this._clearReconnect();
      this._closeSocketOnly();
      this.lastMessage = null;
      this.lastMessageMs = 0;
      this.lastInferMs = 0;
      this._setState('disconnected');
    }

    hasFreshFrame(nowMs, maxAgeMs = 1500) {
      if (this.state !== 'connected' || !this.lastMessage || !this.lastMessageMs) return false;
      return (nowMs - this.lastMessageMs) <= maxAgeMs;
    }

    sendPcmInt16(int16Array) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      if (!int16Array || int16Array.length === 0) return false;
      try {
        this.ws.send(int16Array.buffer);
        return true;
      } catch {
        return false;
      }
    }

    sendReset() {
      this.lastMessage = null;
      this.lastMessageMs = 0;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify({ type: 'reset' }));
        return true;
      } catch {
        return false;
      }
    }

    sendConfig(cfgObj = {}) {
      if (typeof cfgObj.min_midi === 'number') this.minMidi = cfgObj.min_midi;
      if (typeof cfgObj.max_midi === 'number') this.maxMidi = cfgObj.max_midi;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify({ ...(cfgObj || {}), type: 'config' }));
        return true;
      } catch {
        return false;
      }
    }

    sendEvent(eventName, detail = {}) {
      if (!eventName || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify({ ...(detail || {}), type: String(eventName) }));
        return true;
      } catch {
        return false;
      }
    }

    async postHookEvent(eventName, detail = {}, pcm16 = null, wsUrl = this.url, token = this.token) {
      if (!eventName || typeof fetch !== 'function') return false;
      const { hooksBaseUrl } = deriveHttpUrls(wsUrl);
      const hasPcm = Boolean(pcm16 && pcm16.length > 0 && pcm16.buffer);
      const url = hasPcm
        ? `${hooksBaseUrl}/${encodeURIComponent(eventName)}?format=int16&sr=16000`
        : `${hooksBaseUrl}/${encodeURIComponent(eventName)}`;
      const headers = {
        'X-Hook-Metadata': JSON.stringify(detail || {}),
      };
      if (token) headers.Authorization = `Bearer ${token}`;

      let body;
      if (hasPcm) {
        headers['Content-Type'] = 'application/octet-stream';
        body = pcm16.byteOffset === 0 && pcm16.byteLength === pcm16.buffer.byteLength
          ? pcm16.buffer
          : pcm16.slice().buffer;
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(detail || {});
      }

      try {
        const resp = await fetch(url, { method: 'POST', headers, body });
        return Boolean(resp && resp.ok);
      } catch {
        return false;
      }
    }

    async testConnection(wsUrl = this.url, token = this.token) {
      const { healthUrl } = deriveHttpUrls(wsUrl);
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
      try {
        const headers = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        const resp = await fetch(healthUrl, {
          method: 'GET',
          headers,
          signal: controller ? controller.signal : undefined,
        });
        if (!resp.ok) {
          return { ok: false, error: `HTTP ${resp.status}`, healthUrl };
        }
        const data = await resp.json();
        return {
          ok: data && data.status === 'ok',
          gpuName: data && data.gpu_name ? data.gpu_name : 'GPU',
          modelMode: data && data.model_mode ? data.model_mode : 'note_only',
          healthUrl,
        };
      } catch (err) {
        return {
          ok: false,
          error: (err && err.name === 'AbortError') ? 'Timeout (3s)' : ((err && err.message) || 'Network / TLS error'),
          healthUrl,
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  }

  GpuChordClient.DEFAULT_GPU_WS_URL = DEFAULT_GPU_WS_URL;
  GpuChordClient.CENTER_MIDI_MIN = CENTER_MIDI_MIN;
  GpuChordClient.CENTER_MIDI_MAX = CENTER_MIDI_MAX;
  GpuChordClient.getDefaultGpuServerUrl = getDefaultGpuServerUrl;
  GpuChordClient.deriveHttpUrls = deriveHttpUrls;
  GpuChordClient.downsampleFloatToInt16 = downsampleFloatToInt16;
  GpuChordClient.StreamingDownsampler = StreamingDownsampler;
  GpuChordClient.adaptGpuMessageToSessionFrame = adaptGpuMessageToSessionFrame;
  GpuChordClient.fuseGpuAndLocalFrame = fuseGpuAndLocalFrame;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = GpuChordClient;
  }
  if (rootScope) {
    rootScope.GpuChordClient = GpuChordClient;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
