(function (rootScope) {
  'use strict';

  const Theory = rootScope && rootScope.ChordTheory;
  if (!Theory) {
    throw new Error('ChordTheory module must be loaded before views.js.');
  }

  const { SHARP_NAMES, formatPc, midiOctave, getSuggestedPianoMidis } = Theory;

  const PIANO_MIN_MIDI = 48; // C3
  const PIANO_MAX_MIDI = 76; // E5
  const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
  const ALL_WHITE_MIDIS = [];
  for (let m = PIANO_MIN_MIDI; m <= PIANO_MAX_MIDI; m++) {
    if (!IS_BLACK[m % 12]) ALL_WHITE_MIDIS.push(m);
  }

  // ===========================================================================
  // 1. INTERACTIVE MULTI-TOUCH SVG PIANO KEYBOARD VIEW
  //    Highlights ONLY confirmed chords (zero flicker on transients/noise).
  // ===========================================================================
  class PianoKeyboardView {
    constructor({ frameEl, svgEl, onKeyDown, onKeyRelease }) {
      this.frameEl = frameEl;
      this.svgEl = svgEl;
      this.onKeyDown = onKeyDown;
      this.onKeyRelease = onKeyRelease;

      this.boundsKey = '';
      this.keyElements = new Map();
      this.activePointerKeys = new Map(); // pointerId -> { midi, voice, minTailMs, g, startMs }
    }

    computeBounds(pianoRange, target, inversion) {
      const isNarrow = window.innerWidth < 640;

      if (pianoRange === 'full' || (pianoRange === 'auto' && !isNarrow)) {
        return {
          startMidi: PIANO_MIN_MIDI,
          endMidi: PIANO_MAX_MIDI,
          wideScroll: pianoRange === 'full' && isNarrow,
        };
      }
      if (pianoRange === 'low') return { startMidi: 48, endMidi: 65, wideScroll: false };
      if (pianoRange === 'mid') return { startMidi: 53, endMidi: 71, wideScroll: false };
      if (pianoRange === 'high') return { startMidi: 59, endMidi: 76, wideScroll: false };

      const suggested = target ? getSuggestedPianoMidis(target, inversion) : { midis: [60, 64, 67] };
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

    ensureRange(pianoRange, target, inversion) {
      const bounds = this.computeBounds(pianoRange, target, inversion);
      const key = `${bounds.startMidi}:${bounds.endMidi}:${bounds.wideScroll ? 1 : 0}`;
      if (this.boundsKey === key) return;
      this.boundsKey = key;

      this.frameEl.classList.toggle('is-wide-scroll', bounds.wideScroll);
      this.buildSvg(bounds.startMidi, bounds.endMidi);
    }

    releasePointerKey(pointerId) {
      const entry = this.activePointerKeys.get(pointerId);
      if (!entry) return;
      this.activePointerKeys.delete(pointerId);
      entry.g.classList.remove('is-pressed');

      const elapsedMs = performance.now() - entry.startMs;
      if (elapsedMs >= entry.minTailMs) {
        this.onKeyRelease(entry.voice, 0.11);
      } else {
        setTimeout(() => this.onKeyRelease(entry.voice, 0.14), entry.minTailMs - elapsedMs);
      }
    }

    buildSvg(startMidi, endMidi) {
      for (const pid of [...this.activePointerKeys.keys()]) this.releasePointerKey(pid);

      const svg = this.svgEl;
      svg.innerHTML = '';
      this.keyElements.clear();

      const whiteMidis = [];
      for (let m = startMidi; m <= endMidi; m++) {
        if (!IS_BLACK[m % 12]) whiteMidis.push(m);
      }

      const whiteW = 46;
      const totalW = whiteMidis.length * whiteW;
      const whiteH = 190;
      const blackW = whiteW * 0.62;
      const blackH = 114;
      const labelFontSize = whiteMidis.length <= 12 ? 15 : 13;

      svg.setAttribute('viewBox', `0 0 ${totalW} 195`);

      const ns = 'http://www.w3.org/2000/svg';

      // Tactile SVG vertical gradients driven by CSS variables (auto-adapts to dark/light themes)
      const defs = document.createElementNS(ns, 'defs');
      const makeGrad = (id, topVar, botVar) => {
        const grad = document.createElementNS(ns, 'linearGradient');
        grad.setAttribute('id', id);
        grad.setAttribute('x1', '0');
        grad.setAttribute('y1', '0');
        grad.setAttribute('x2', '0');
        grad.setAttribute('y2', '1');
        const s1 = document.createElementNS(ns, 'stop');
        s1.setAttribute('offset', '0%');
        s1.setAttribute('stop-color', `var(${topVar})`);
        const s2 = document.createElementNS(ns, 'stop');
        s2.setAttribute('offset', '100%');
        s2.setAttribute('stop-color', `var(${botVar})`);
        grad.appendChild(s1);
        grad.appendChild(s2);
        return grad;
      };
      defs.appendChild(makeGrad('keyGradWhite', '--piano-white-top', '--piano-white-bot'));
      defs.appendChild(makeGrad('keyGradBlack', '--piano-black-top', '--piano-black-bot'));
      defs.appendChild(makeGrad('keyGradTargetW', '--piano-target-w-top', '--piano-target-w-bot'));
      defs.appendChild(makeGrad('keyGradMatchedW', '--piano-matched-w-top', '--piano-matched-w-bot'));
      defs.appendChild(makeGrad('keyGradExtraW', '--piano-extra-w-top', '--piano-extra-w-bot'));
      defs.appendChild(makeGrad('keyGradTargetB', '--piano-target-b-top', '--piano-target-b-bot'));
      defs.appendChild(makeGrad('keyGradMatchedB', '--piano-matched-b-top', '--piano-matched-b-bot'));
      defs.appendChild(makeGrad('keyGradExtraB', '--piano-extra-b-top', '--piano-extra-b-bot'));
      svg.appendChild(defs);

      // Straight acoustic red-felt strip spanning the top key lip
      const felt = document.createElementNS(ns, 'rect');
      felt.setAttribute('x', '1');
      felt.setAttribute('y', '0');
      felt.setAttribute('width', String(totalW - 2));
      felt.setAttribute('height', '3');
      felt.setAttribute('rx', '1.5');
      felt.setAttribute('fill', 'var(--piano-felt)');
      svg.appendChild(felt);

      const whiteGroup = document.createElementNS(ns, 'g');
      const blackGroup = document.createElementNS(ns, 'g');
      const whiteXByMidi = new Map();

      const addKey = (parent, midi, x, w, h, isBlack) => {
        const g = document.createElementNS(ns, 'g');
        g.classList.add('piano-key');
        g.dataset.midi = String(midi);

        const rect = document.createElementNS(ns, 'rect');
        rect.setAttribute('x', x.toFixed(2));
        rect.setAttribute('y', '3');
        rect.setAttribute('width', w.toFixed(2));
        rect.setAttribute('height', String(h));
        rect.setAttribute('rx', isBlack ? '4' : '5');
        rect.setAttribute('stroke', isBlack ? 'var(--piano-black-stroke)' : 'var(--piano-white-stroke)');
        rect.setAttribute('stroke-width', isBlack ? '1' : '1.1');
        rect.setAttribute('fill', isBlack ? 'url(#keyGradBlack)' : 'url(#keyGradWhite)');

        const dot = document.createElementNS(ns, 'circle');
        dot.setAttribute('cx', (x + w / 2).toFixed(2));
        dot.setAttribute('cy', String(isBlack ? h - 29 : h - 43));
        dot.setAttribute('r', isBlack ? '3.8' : '4.6');
        dot.setAttribute('fill', 'none');
        dot.setAttribute('stroke', 'none');
        dot.setAttribute('stroke-width', isBlack ? '1.7' : '1.9');

        const diamondSize = isBlack ? 5.4 : 6.6;
        const dcx = x + w / 2;
        const dcy = isBlack ? h - 29 : h - 43;
        const diamond = document.createElementNS(ns, 'rect');
        diamond.setAttribute('x', (dcx - diamondSize / 2).toFixed(2));
        diamond.setAttribute('y', (dcy - diamondSize / 2).toFixed(2));
        diamond.setAttribute('width', String(diamondSize));
        diamond.setAttribute('height', String(diamondSize));
        diamond.setAttribute('rx', '0.8');
        diamond.setAttribute('transform', `rotate(45 ${dcx.toFixed(2)} ${dcy})`);
        diamond.setAttribute('fill', 'none');

        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', (x + w / 2).toFixed(2));
        label.setAttribute('y', String(isBlack ? h - 9 : h - 13));
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('font-size', String(isBlack ? Math.max(12, labelFontSize - 2) : labelFontSize));
        label.setAttribute('font-weight', '600');
        label.setAttribute('fill', isBlack ? 'var(--piano-black-label)' : 'var(--piano-white-label)');
        const noteName = SHARP_NAMES[midi % 12];
        label.textContent = isBlack ? '' : (midi % 12 === 0 ? `C${midiOctave(midi)}` : noteName);

        g.appendChild(rect);
        if (isBlack) {
          const rim = document.createElementNS(ns, 'line');
          rim.setAttribute('x1', (x + 3).toFixed(2));
          rim.setAttribute('x2', (x + w - 3).toFixed(2));
          rim.setAttribute('y1', '4.5');
          rim.setAttribute('y2', '4.5');
          rim.setAttribute('stroke', 'var(--piano-black-rim)');
          rim.setAttribute('stroke-width', '1');
          rim.setAttribute('stroke-linecap', 'round');
          g.appendChild(rim);
        }
        g.appendChild(dot);
        g.appendChild(diamond);
        g.appendChild(label);
        parent.appendChild(g);
        this.keyElements.set(midi, { g, rect, dot, diamond, label, isBlack });

        g.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          try { g.setPointerCapture(e.pointerId); } catch {}
          const press = this.onKeyDown(midi, 2.4);
          g.classList.add('is-pressed');
          this.activePointerKeys.set(e.pointerId, {
            midi,
            voice: press.voice,
            minTailMs: press.minTailMs,
            g,
            startMs: performance.now(),
          });
        });
        g.addEventListener('pointerup', (e) => this.releasePointerKey(e.pointerId));
        g.addEventListener('pointercancel', (e) => this.releasePointerKey(e.pointerId));
        g.addEventListener('lostpointercapture', (e) => this.releasePointerKey(e.pointerId));
      };

      whiteMidis.forEach((midi, idx) => {
        const x = idx * whiteW;
        whiteXByMidi.set(midi, x);
        addKey(whiteGroup, midi, x + 1, whiteW - 2, whiteH, false);
      });

      for (let m = startMidi; m <= endMidi; m++) {
        if (!IS_BLACK[m % 12]) continue;
        const prevWhiteX = whiteXByMidi.get(m - 1);
        if (prevWhiteX === undefined) continue;
        addKey(blackGroup, m, prevWhiteX + whiteW - blackW / 2, blackW, blackH, true);
      }

      svg.appendChild(whiteGroup);
      svg.appendChild(blackGroup);
    }

    updateHighlights({ target, inversion, preferFlats, isConfirmedLive, confirmed }) {
      const useFlats = (target && target.preferFlats) || preferFlats;
      const suggested = target ? getSuggestedPianoMidis(target, inversion) : { midis: [] };
      const targetMidiSet = new Set(suggested.midis);
      const targetPcSet = target ? target.pcSet : new Set();

      // Strictly gate Matched/Extra highlights on confirmed live chord (zero transient flicker)
      const confirmedPcSet = isConfirmedLive && confirmed ? confirmed.chord.pcSet : null;
      const confirmedMidis = isConfirmedLive && confirmed ? confirmed.activeMidis : null;

      this.keyElements.forEach((parts, midi) => {
        const pc = midi % 12;
        const isTargetKey = targetMidiSet.has(midi);
        const isHeardPc = Boolean(confirmedPcSet && confirmedPcSet.has(pc));
        const isHeardExact = Boolean(isHeardPc && confirmedMidis && confirmedMidis.has(midi));
        const isCorrectNote = targetPcSet.has(pc);

        if (isTargetKey && (isHeardExact || isHeardPc)) {
          parts.g.dataset.keyState = 'matched';
          parts.rect.setAttribute('fill', parts.isBlack ? 'url(#keyGradMatchedB)' : 'url(#keyGradMatchedW)');
          parts.rect.setAttribute('stroke', parts.isBlack ? 'var(--piano-black-stroke)' : 'var(--success-7)');
          parts.dot.setAttribute('fill', parts.isBlack ? 'var(--piano-matched-b-ink)' : 'var(--piano-matched-w-dot)');
          parts.dot.setAttribute('stroke', 'none');
          parts.diamond.setAttribute('fill', 'none');
          parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-matched-b-ink)' : 'var(--piano-matched-w-ink)');
          parts.label.textContent = formatPc(pc, useFlats);
        } else if (isHeardExact && isCorrectNote) {
          parts.g.dataset.keyState = 'matched';
          parts.rect.setAttribute('fill', parts.isBlack ? 'url(#keyGradMatchedB)' : 'url(#keyGradMatchedW)');
          parts.rect.setAttribute('stroke', parts.isBlack ? 'var(--piano-black-stroke)' : 'var(--success-7)');
          parts.dot.setAttribute('fill', parts.isBlack ? 'var(--piano-matched-b-ink)' : 'var(--piano-matched-w-dot)');
          parts.dot.setAttribute('stroke', 'none');
          parts.diamond.setAttribute('fill', 'none');
          parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-matched-b-ink)' : 'var(--piano-matched-w-ink)');
          parts.label.textContent = formatPc(pc, useFlats);
        } else if (isHeardExact && !isCorrectNote) {
          parts.g.dataset.keyState = 'extra';
          parts.rect.setAttribute('fill', parts.isBlack ? 'url(#keyGradExtraB)' : 'url(#keyGradExtraW)');
          parts.rect.setAttribute('stroke', parts.isBlack ? 'var(--piano-black-stroke)' : 'var(--warning-7)');
          parts.dot.setAttribute('fill', 'none');
          parts.dot.setAttribute('stroke', 'none');
          parts.diamond.setAttribute('fill', parts.isBlack ? 'var(--piano-extra-b-ink)' : 'var(--piano-extra-w-ink)');
          parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-extra-b-ink)' : 'var(--piano-extra-w-ink)');
          parts.label.textContent = formatPc(pc, useFlats);
        } else if (isTargetKey) {
          parts.g.dataset.keyState = 'target';
          parts.rect.setAttribute('fill', parts.isBlack ? 'url(#keyGradTargetB)' : 'url(#keyGradTargetW)');
          parts.rect.setAttribute('stroke', parts.isBlack ? 'var(--piano-black-stroke)' : 'var(--accent-7)');
          parts.dot.setAttribute('fill', 'none');
          parts.dot.setAttribute('stroke', parts.isBlack ? 'var(--piano-target-b-ink)' : 'var(--piano-target-w-dot)');
          parts.diamond.setAttribute('fill', 'none');
          parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-target-b-ink)' : 'var(--piano-target-w-ink)');
          parts.label.textContent = formatPc(pc, useFlats);
        } else {
          parts.g.dataset.keyState = '';
          parts.rect.setAttribute('fill', parts.isBlack ? 'url(#keyGradBlack)' : 'url(#keyGradWhite)');
          parts.rect.setAttribute('stroke', parts.isBlack ? 'var(--piano-black-stroke)' : 'var(--piano-white-stroke)');
          parts.dot.setAttribute('fill', 'none');
          parts.dot.setAttribute('stroke', 'none');
          parts.diamond.setAttribute('fill', 'none');
          parts.label.setAttribute('fill', parts.isBlack ? 'var(--piano-black-label)' : 'var(--piano-white-label)');
          parts.label.textContent = parts.isBlack
            ? ''
            : (pc === 0 ? `C${midiOctave(midi)}` : SHARP_NAMES[pc]);
        }
      });
    }
  }

  // ===========================================================================
  // 2. COLLAPSIBLE LIVE CHROMAGRAM SPECTRUM VIEW
  // ===========================================================================
  class ChromagramView {
    constructor({ bodyEl, canvasEl }) {
      this.bodyEl = bodyEl;
      this.canvasEl = canvasEl;
      this.colors = {
        border: '#3b3b36',
        muted: '#b2b1a8',
        fg: '#eeeeea',
        primary: '#3b72ad',
        success: '#228364',
        warning: '#d48a29',
        secondary: '#2a2a27',
      };
    }

    refreshThemeColors() {
      const style = getComputedStyle(document.documentElement);
      const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
      this.colors.border = read('--border-subtle', '#3b3b36');
      this.colors.muted = read('--text-secondary', '#b2b1a8');
      this.colors.fg = read('--text-primary', '#eeeeea');
      this.colors.primary = read('--accent-9', '#3b72ad');
      this.colors.success = read('--success-9', '#228364');
      this.colors.warning = read('--warning-9', '#d48a29');
      this.colors.secondary = read('--neutral-4', '#2a2a27');
    }

    observeResize(callback) {
      if (typeof ResizeObserver === 'function') {
        const obs = new ResizeObserver(callback);
        obs.observe(this.canvasEl);
      }
    }

    static roundRect(ctx, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + w, y, x + w, y + h, rr);
      ctx.arcTo(x + w, y + h, x, y + h, rr);
      ctx.arcTo(x, y + h, x, y, rr);
      ctx.arcTo(x, y, x + w, y, rr);
      ctx.closePath();
    }

    draw(smoothChroma, target, preferFlats) {
      if (this.bodyEl.classList.contains('hidden')) return;
      const canvas = this.canvasEl;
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
      const padBottom = 24;
      const padX = 6;
      const plotH = Math.max(20, ch - padTop - padBottom);
      const plotW = cw - padX * 2;
      const slotW = plotW / 12;
      const barW = Math.max(12, Math.min(38, slotW * 0.62));

      const threshY = padTop + plotH * (1 - 0.30);
      ctx.strokeStyle = this.colors.border;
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

      const targetPcSet = target ? target.pcSet : new Set();
      const useFlats = (target && target.preferFlats) || preferFlats;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let pc = 0; pc < 12; pc++) {
        const cx = padX + slotW * (pc + 0.5);
        const bx = cx - barW / 2;
        const val = Math.max(0, Math.min(1, smoothChroma[pc]));
        const isTarget = targetPcSet.has(pc);

        ctx.fillStyle = this.colors.secondary;
        ctx.globalAlpha = isTarget ? 0.55 : 0.25;
        ChromagramView.roundRect(ctx, bx, padTop, barW, plotH, 5);
        ctx.fill();
        ctx.globalAlpha = 1;

        if (val > 0.01) {
          const bh = Math.max(3, val * plotH);
          const by = padTop + plotH - bh;
          ctx.fillStyle = isTarget
            ? (val >= 0.30 ? this.colors.success : this.colors.primary)
            : (val >= 0.32 ? this.colors.warning : this.colors.muted);
          ChromagramView.roundRect(ctx, bx, by, barW, bh, 5);
          ctx.fill();
        }

        if (isTarget) {
          ctx.fillStyle = val >= 0.30 ? this.colors.success : this.colors.primary;
          ctx.beginPath();
          ctx.arc(cx, padTop + plotH + 6, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.font = isTarget ? '600 12px system-ui, sans-serif' : '500 12px system-ui, sans-serif';
        ctx.fillStyle = isTarget ? this.colors.fg : this.colors.muted;
        ctx.fillText(formatPc(pc, useFlats), cx, padTop + plotH + 17);
      }

      ctx.restore();
    }
  }

  if (rootScope) {
    rootScope.PianoKeyboardView = PianoKeyboardView;
    rootScope.ChromagramView = ChromagramView;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
