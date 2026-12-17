(function (rootScope) {
  'use strict';

  const DSP = (rootScope && rootScope.ChordDSP)
    || (typeof require === 'function' ? require('./dsp.js') : null);
  if (!DSP) {
    throw new Error('ChordDSP module must be loaded before session.js.');
  }

  const {
    TIMING_DEFAULTS,
    extractChroma,
    detectChordFromChroma,
    chordMatchesTarget,
    createOnsetTracker,
    resetOnsetTracker,
    updateOnsetTracker,
    checkBlockSynchrony,
    ChordStabilityGate,
  } = DSP;

  // ===========================================================================
  // PURE ZERO-DOM PRACTICE SESSION STATE MACHINE
  // Owns sequence progression, onset synchrony, T=220ms stability gating,
  // hold-time lock-in, reattack detection, misplay count, and completion stats.
  // ===========================================================================
  class PracticeSession {
    constructor() {
      this.sequence = [];
      this.preferFlats = false;
      this.stepIndex = 0;
      this.completed = false;
      this.loop = false;
      this.lapCount = 1;

      this.sessionStartMs = null;
      this.stepStartMs = null;
      this.stepTimes = [];
      this.wrongChordEvents = 0;

      this.holdAccumMs = 0;
      this.lastWrongKey = null;
      this.prevCompletedKey = null;
      this.wrongCandidateKey = null;
      this.wrongCandidateMs = 0;
      this.needReattack = false;
      this.reattackReady = false;
      this.peakRmsSinceAdvance = 0;

      this.onsetTracker = createOnsetTracker();
      this.activeBlockChord = null;
      this.verifiedBlockKey = null;
      this.blockSyncState = 'ok'; // 'ok' | 'rejected' | 'waiting'
      this.gate = new ChordStabilityGate();

      this.smoothChroma = new Float32Array(12);
      this.rms = 0;
      this.lastSnapshot = this._idleSnapshot();
    }

    get currentTarget() {
      return this.sequence[this.stepIndex] || null;
    }

    _idleSnapshot() {
      return {
        hasLiveAudio: false,
        micPreviewMuted: false,
        isConfirmedLive: false,
        inGlitchGrace: false,
        confirmed: null,
        lastRecognized: this.gate ? this.gate.lastRecognized : null,
        isConfirmedSingleNote: false,
        matchRes: null,
        blockSyncState: 'ok',
        holdPct: 0,
        needReattack: this.needReattack,
        prevCompletedKey: this.prevCompletedKey,
        advanceEvent: null,
      };
    }

    loadSequence(chords, running = false, nowMs = null) {
      this.sequence = chords;
      this.preferFlats = chords.some(c => c.preferFlats);
      this.resetProgress(running, nowMs);
    }

    markSessionStarted(nowMs) {
      if (!this.sessionStartMs) {
        this.sessionStartMs = nowMs;
        this.stepStartMs = nowMs;
      }
    }

    resetStepTracking({ clearSticky = false, resetOnsets = false } = {}) {
      this.holdAccumMs = 0;
      this.lastWrongKey = null;
      this.prevCompletedKey = null;
      this.wrongCandidateKey = null;
      this.wrongCandidateMs = 0;
      this.needReattack = false;
      this.reattackReady = false;
      this.verifiedBlockKey = null;
      this.blockSyncState = 'ok';

      if (clearSticky || resetOnsets) {
        this.activeBlockChord = null;
      }
      this.gate.reset({ clearSticky });
      if (resetOnsets) {
        resetOnsetTracker(this.onsetTracker);
      }
      this.lastSnapshot = this._idleSnapshot();
    }

    clearLiveSignals() {
      this.rms = 0;
      this.smoothChroma.fill(0);
      this.resetStepTracking({ clearSticky: true, resetOnsets: true });
    }

    resetProgress(running = false, nowMs = null) {
      this.stepIndex = 0;
      this.completed = false;
      this.lapCount = 1;
      this.stepTimes = [];
      this.wrongChordEvents = 0;
      this.resetStepTracking({ clearSticky: true, resetOnsets: true });
      this.sessionStartMs = running && nowMs !== null ? nowMs : null;
      this.stepStartMs = this.sessionStartMs;
    }

    jumpToStep(index, nowMs) {
      this.stepIndex = index;
      this.completed = false;
      this.resetStepTracking({ clearSticky: false, resetOnsets: false });
      this.stepStartMs = nowMs;
    }

    processFrame(frame, settings) {
      const {
        freqBuf,
        timeBuf,
        rms,
        sampleRate,
        fftSize,
        nowMs,
        dtMs,
        activeGate,
        micPreviewMuted = false,
        confirmMsOverride = null,
        isGpuConfident = false,
      } = frame;
      const {
        pianoProfile = 'default',
        playStyle = 'block',
        holdTimeMs = 300,
        a4Hz = 440,
        strictness = 'exact',
        enforceSlash = true,
        minMidi = null,
        maxMidi = null,
      } = settings;

      this.rms = rms;
      // Schmitt-trigger RMS hysteresis: require full activeGate to enter or confirm a chord,
      // and allow a gentle -5 dB sustain floor (0.55x) only while a chord is already confirmed
      // live so fast-decaying octave 7-8 piano tails smoothly complete holdTimeMs.
      // When neural GPU model is confident, allow a softer 0.30x floor so quiet sustains complete.
      let effectiveGate = this.gate.confirmed ? activeGate * 0.55 : activeGate;
      if (isGpuConfident) effectiveGate = Math.min(effectiveGate, activeGate * 0.30);
      const hasLiveAudio = !micPreviewMuted && rms >= effectiveGate;

      let chromaRes = null;
      let detection = null;

      if (hasLiveAudio) {
        if (this.needReattack) {
          if (rms > this.peakRmsSinceAdvance) this.peakRmsSinceAdvance = rms;
          if (rms < this.peakRmsSinceAdvance * 0.55) {
            this.reattackReady = true;
          } else if (this.reattackReady && rms > this.peakRmsSinceAdvance * 0.72) {
            this.needReattack = false;
            this.reattackReady = false;
          }
        }

        const extractOpts = {};
        if (timeBuf) extractOpts.timeBuf = timeBuf;
        if (typeof minMidi === 'number') extractOpts.minMidi = minMidi;
        if (typeof maxMidi === 'number') extractOpts.maxMidi = maxMidi;
        chromaRes = frame.chromaRes || extractChroma(
          freqBuf,
          sampleRate,
          fftSize,
          a4Hz,
          pianoProfile,
          Object.keys(extractOpts).length > 0 ? extractOpts : null
        );
        updateOnsetTracker(
          this.onsetTracker,
          chromaRes.rawPcEnergy,
          chromaRes.chroma,
          rms,
          effectiveGate,
          nowMs,
          dtMs
        );

        for (let pc = 0; pc < 12; pc++) {
          this.smoothChroma[pc] = this.smoothChroma[pc] * 0.45 + chromaRes.chroma[pc] * 0.55;
        }
        detection = frame.detection || detectChordFromChroma(chromaRes, pianoProfile);
      } else {
        updateOnsetTracker(this.onsetTracker, null, null, 0, activeGate, nowMs, dtMs);
        if (this.onsetTracker.silentMs >= 65) {
          this.activeBlockChord = null;
        }
        for (let pc = 0; pc < 12; pc++) this.smoothChroma[pc] *= 0.80;
        this.prevCompletedKey = null;
        if (this.needReattack && !micPreviewMuted) {
          this.needReattack = false;
          this.reattackReady = false;
        }
      }

      const gateRes = this.gate.update(detection, chromaRes, {
        hasLiveAudio,
        dtMs,
        holdTimeMs,
        confirmMsOverride,
      });

      this.blockSyncState = 'ok';
      let matchRes = null;
      let blockOk = false;
      let advanceEvent = null;

      const target = this.currentTarget;
      if (!this.completed && target) {
        if (gateRes.isConfirmedLive) {
          const confirmed = gateRes.confirmed;
          if (this.verifiedBlockKey && confirmed.key !== this.verifiedBlockKey) {
            this.verifiedBlockKey = null;
          }
          matchRes = chordMatchesTarget(
            confirmed.detection,
            target,
            confirmed.bassPc,
            strictness,
            enforceSlash
          );

          if (matchRes.match && !this.needReattack) {
            blockOk = true;
            if (playStyle === 'block') {
              if (this.verifiedBlockKey === confirmed.key) {
                blockOk = true;
              } else if (typeof frame.gpuOnsetSpreadMs === 'number') {
                blockOk = frame.gpuOnsetSpreadMs <= TIMING_DEFAULTS.BLOCK_WINDOW_MS;
                if (blockOk) {
                  this.verifiedBlockKey = confirmed.key;
                } else {
                  this.blockSyncState = 'rejected';
                }
              } else {
                const sync = checkBlockSynchrony(
                  this.onsetTracker,
                  Array.from(target.pcSet),
                  TIMING_DEFAULTS.BLOCK_WINDOW_MS,
                  this.activeBlockChord
                );
                blockOk = sync.isBlock;
                if (blockOk) {
                  this.verifiedBlockKey = confirmed.key;
                } else {
                  this.blockSyncState = (!sync.missingOnset && sync.spreadMs > TIMING_DEFAULTS.BLOCK_WINDOW_MS)
                    ? 'rejected'
                    : 'waiting';
                }
              }
            }

            if (blockOk) {
              this.prevCompletedKey = null;
              this.wrongCandidateKey = null;
              this.wrongCandidateMs = 0;
              this.lastWrongKey = null;
              if (!gateRes.inGlitchGrace) {
                if (gateRes.justConfirmed) {
                  this.holdAccumMs = Math.min(holdTimeMs, Math.max(this.holdAccumMs, gateRes.candidateMs));
                } else {
                  this.holdAccumMs += dtMs;
                }
              }
              if (this.holdAccumMs >= holdTimeMs) {
                advanceEvent = this.advanceStep(nowMs, false);
                if (advanceEvent.type === 'next' && this.currentTarget) {
                  matchRes = chordMatchesTarget(
                    confirmed.detection,
                    this.currentTarget,
                    confirmed.bassPc,
                    strictness,
                    enforceSlash
                  );
                }
                blockOk = false;
              }
            } else {
              this.holdAccumMs = 0;
              this.wrongCandidateKey = null;
              this.wrongCandidateMs = 0;
            }
          } else {
            this.verifiedBlockKey = null;
            this.holdAccumMs = 0;
            if (!gateRes.inGlitchGrace) {
              if (playStyle === 'block' && confirmed.key !== this.prevCompletedKey) {
                const nonTargetSync = checkBlockSynchrony(
                  this.onsetTracker,
                  confirmed.chord.pitchClasses,
                  TIMING_DEFAULTS.BLOCK_WINDOW_MS,
                  this.activeBlockChord
                );
                if (nonTargetSync.isBlock) {
                  this.activeBlockChord = confirmed.chord;
                }
              }

              if (this.prevCompletedKey && confirmed.key === this.prevCompletedKey) {
                // Ignore trailing release of the chord that just completed the previous step
                this.wrongCandidateKey = null;
                this.wrongCandidateMs = 0;
              } else if (matchRes.reason === 'wrong_chord' && confirmed.confidence >= 0.58) {
                this.prevCompletedKey = null;
                const wrongKey = `${this.stepIndex}:${confirmed.key}`;
                if (this.wrongCandidateKey === wrongKey) {
                  this.wrongCandidateMs += dtMs;
                } else {
                  this.wrongCandidateKey = wrongKey;
                  this.wrongCandidateMs = dtMs;
                }
                if (this.wrongCandidateMs >= TIMING_DEFAULTS.MISPLAY_HOLD_MS && this.lastWrongKey !== wrongKey) {
                  this.lastWrongKey = wrongKey;
                  this.wrongChordEvents++;
                }
              } else {
                this.wrongCandidateKey = null;
                this.wrongCandidateMs = 0;
              }
            }
          }
        } else {
          this.verifiedBlockKey = null;
          this.holdAccumMs = 0;
          this.wrongCandidateKey = null;
          this.wrongCandidateMs = 0;
        }
      } else {
        this.verifiedBlockKey = null;
        this.holdAccumMs = 0;
      }

      const showHold = Boolean(
        !advanceEvent &&
        !this.completed &&
        gateRes.isConfirmedLive &&
        matchRes &&
        matchRes.match &&
        blockOk &&
        !this.needReattack
      );
      const holdPct = showHold ? Math.min(100, (this.holdAccumMs / holdTimeMs) * 100) : 0;

      this.lastSnapshot = {
        hasLiveAudio,
        micPreviewMuted,
        isConfirmedLive: gateRes.isConfirmedLive,
        inGlitchGrace: gateRes.inGlitchGrace,
        confirmed: gateRes.confirmed,
        lastRecognized: gateRes.lastRecognized,
        isConfirmedSingleNote: gateRes.isConfirmedSingleNote,
        matchRes,
        blockSyncState: this.blockSyncState,
        holdPct,
        needReattack: this.needReattack,
        prevCompletedKey: this.prevCompletedKey,
        advanceEvent,
      };
      return this.lastSnapshot;
    }

    advanceStep(nowMs, fromManualSkip = false) {
      const elapsed = this.stepStartMs ? (nowMs - this.stepStartMs) / 1000 : 0;
      this.stepTimes[this.stepIndex] = elapsed;
      const prevChord = this.sequence[this.stepIndex];
      const confirmed = this.gate.confirmed;
      const completedKey = !fromManualSkip
        ? ((confirmed && confirmed.key) || `${prevChord.root}:${prevChord.typeId}`)
        : null;

      if (!fromManualSkip) {
        this.activeBlockChord = (confirmed && confirmed.chord) || prevChord;
      }
      this.verifiedBlockKey = null;
      this.holdAccumMs = 0;
      this.lastWrongKey = null;
      this.wrongCandidateKey = null;
      this.wrongCandidateMs = 0;
      this.blockSyncState = 'ok';

      const hasNext = this.stepIndex + 1 < this.sequence.length;
      if (hasNext || this.loop) {
        let lapChanged = false;
        if (hasNext) {
          this.stepIndex++;
        } else {
          this.lapCount++;
          this.stepIndex = 0;
          lapChanged = true;
        }
        this.stepStartMs = nowMs;
        const nextChord = this.sequence[this.stepIndex];
        const sameAsPrev =
          nextChord.root === prevChord.root &&
          nextChord.typeId === prevChord.typeId &&
          nextChord.slashBassPc === prevChord.slashBassPc;

        if (sameAsPrev) {
          this.needReattack = true;
          this.reattackReady = false;
          this.peakRmsSinceAdvance = this.rms;
          this.prevCompletedKey = null;
        } else {
          this.needReattack = false;
          this.prevCompletedKey = completedKey;
        }
        return { type: 'next', lapChanged, lapCount: this.lapCount };
      }

      this.completed = true;
      this.prevCompletedKey = null;
      return { type: 'complete', stats: this.getCompletionStats(nowMs) };
    }

    getCompletionStats(nowMs) {
      const totalSec = this.sessionStartMs ? (nowMs - this.sessionStartMs) / 1000 : 0;
      const validTimes = this.stepTimes.filter(t => typeof t === 'number' && t >= 0);
      const avgSec = validTimes.length ? validTimes.reduce((a, b) => a + b, 0) / validTimes.length : 0;
      let slowestIdx = -1;
      let slowestVal = -1;
      this.stepTimes.forEach((t, i) => {
        if (typeof t === 'number' && t > slowestVal) { slowestVal = t; slowestIdx = i; }
      });
      const slowestText = slowestIdx >= 0
        ? ` · Slowest: ${this.sequence[slowestIdx].displayName} (${slowestVal.toFixed(1)}s)`
        : '';
      return `${this.sequence.length} chords in ${totalSec.toFixed(1)}s (avg ${avgSec.toFixed(1)}s/chord)${slowestText} · Misplays: ${this.wrongChordEvents}`;
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PracticeSession;
  }
  if (rootScope) {
    rootScope.PracticeSession = PracticeSession;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
