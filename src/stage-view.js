(function (rootScope) {
  'use strict';

  const Theory = rootScope && rootScope.ChordTheory;
  if (!Theory) {
    throw new Error('ChordTheory module must be loaded before stage-view.js.');
  }

  const { formatPc, midiOctave, parseChordToken, getSuggestedPianoMidis } = Theory;

  function formatBassLabel(bassPc, bassMidi, useFlats) {
    if (bassPc === -1) return '';
    return `Bass: ${formatPc(bassPc, useFlats)}${midiOctave(bassMidi)}`;
  }

  const BADGE_CLASS_BY_STATE = {
    idle: 'ds-badge ds-badge--neutral',
    sticky: 'ds-badge ds-badge--accent',
    live: 'ds-badge ds-badge--accent',
    match: 'ds-badge ds-badge--success',
    warn: 'ds-badge ds-badge--warning',
  };

  // ===========================================================================
  // PRACTICE STAGE VIEW
  // Owns sequence rail, target chord & pills, prominent coaching banner,
  // voicing guide UI, confirmed-gated sticky detector, synth pads & level meter.
  // ===========================================================================
  class StageView {
    constructor(el, { onSelectStep, onPadClick }) {
      this.el = el;
      this.onSelectStep = onSelectStep;
      this.onPadClick = onPadClick;

      this.targetNotePills = [];
      this.activeStepMiniBar = null;
      this.lastBadgeClass = '';
      this.voicingButtons = Array.from(el.voicingSegmented.querySelectorAll('.voicing-btn'));
    }

    setDetectorState(state, pillText) {
      this.el.detectorPanel.dataset.detectState = state;
      const badgeClass = BADGE_CLASS_BY_STATE[state] || BADGE_CLASS_BY_STATE.idle;
      if (this.lastBadgeClass !== badgeClass) {
        this.el.matchStatusPill.className = badgeClass;
        this.lastBadgeClass = badgeClass;
      }
      this.el.matchStatusPill.textContent = pillText;
    }

    setCoachingState(state) {
      this.el.coachingBanner.dataset.coachState = state;
    }

    updateLevelMeter(rms) {
      const meterPct = Math.min(100, (rms / 0.12) * 100);
      this.el.levelMeterFill.style.width = meterPct.toFixed(1) + '%';
      this.el.rmsReadout.textContent = (rms * 100).toFixed(1) + '%';
    }

    resetLevelMeter() {
      this.el.levelMeterFill.style.width = '0%';
      this.el.rmsReadout.textContent = '0.0%';
    }

    updateTimer(elapsedSec) {
      this.el.timerReadout.textContent = elapsedSec.toFixed(1) + 's';
    }

    showLap(lapCount) {
      this.el.lapBadge.classList.remove('hidden');
      this.el.lapBadge.textContent = `Lap ${lapCount}`;
    }

    showCompletion(statsText) {
      this.el.completionStats.textContent = statsText;
      this.el.completionBanner.classList.remove('hidden');
      this.setDetectorState('match', 'Finished!');
      this.setCoachingState('match');
      this.el.feedbackHint.textContent = 'Sequence complete! Practice again or try the next progression.';
    }

    hideCompletion() {
      this.el.completionBanner.classList.add('hidden');
    }

    resetProgressChrome() {
      this.el.timerReadout.textContent = '0.0s';
      this.el.lapBadge.classList.add('hidden');
      this.el.completionBanner.classList.add('hidden');
    }

    renderSequenceRail(session) {
      this.el.sequenceRail.innerHTML = '';
      this.activeStepMiniBar = null;
      const total = session.sequence.length;
      this.el.progressSummary.textContent = session.completed
        ? `Completed ${total} of ${total} chords`
        : `Step ${session.stepIndex + 1} of ${total}`;

      session.sequence.forEach((ch, idx) => {
        const isDone = session.completed || idx < session.stepIndex;
        const isCurrent = !session.completed && idx === session.stepIndex;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.step = String(idx);
        btn.className = 'step-card ' + (isCurrent ? 'is-current' : isDone ? 'is-done' : 'is-upcoming');
        if (isCurrent) btn.setAttribute('aria-current', 'step');
        const statusSuffix = isCurrent ? ', current' : isDone ? ', completed' : '';
        btn.setAttribute('aria-label', `Step ${idx + 1}: ${ch.displayName}${statusSuffix}`);

        const topRow = document.createElement('div');
        topRow.className = 'step-top';
        topRow.innerHTML = `<span class="mono">${idx + 1}</span>` +
          (isDone ? '<span class="step-check">✓</span>' : '');

        const chordEl = document.createElement('div');
        chordEl.className = 'step-chord';
        chordEl.textContent = ch.displayName;

        btn.appendChild(topRow);
        btn.appendChild(chordEl);

        if (isCurrent) {
          const progTrack = document.createElement('div');
          progTrack.className = 'step-mini-track';
          const progFill = document.createElement('div');
          progFill.className = 'step-mini-fill';
          progFill.style.width = '0%';
          progTrack.appendChild(progFill);
          btn.appendChild(progTrack);
          this.activeStepMiniBar = progFill;
        }

        btn.addEventListener('click', () => this.onSelectStep(idx));
        this.el.sequenceRail.appendChild(btn);

        if (isCurrent) {
          requestAnimationFrame(() => {
            try {
              btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            } catch {}
          });
        }
      });
    }

    updateVoicingUI(session, inversion) {
      const target = session.currentTarget;
      if (!target) return;
      const maxInv = target.intervals.length;
      const effectiveInv = ((inversion % maxInv) + maxInv) % maxInv;

      this.voicingButtons.forEach((btn) => {
        const idx = Number(btn.dataset.inversion);
        const visible = idx < maxInv;
        const active = visible && idx === effectiveInv;
        btn.classList.toggle('hidden', !visible);
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });

      const useFlats = target.preferFlats || session.preferFlats;
      const { midis } = getSuggestedPianoMidis(target, effectiveInv);
      this.el.voicingNotesHint.textContent = midis
        .map((m) => `${formatPc(m % 12, useFlats)}${midiOctave(m)}`)
        .join(' – ');
    }

    renderTargetChord(session, inversion, animatePop = false) {
      const target = session.currentTarget;
      if (!target) return;

      this.el.targetChordName.textContent = target.displayName;
      this.el.targetChordDesc.textContent = target.desc;

      if (animatePop) {
        this.el.targetChordName.classList.remove('pop-match');
        void this.el.targetChordName.offsetWidth;
        this.el.targetChordName.classList.add('pop-match');
      }

      this.updateVoicingUI(session, inversion);

      this.el.targetNotesRow.innerHTML = '';
      this.targetNotePills = [];
      let pcs = [...target.pitchClasses];
      if (target.slashBassPc !== null) {
        pcs = [target.slashBassPc, ...pcs.filter(pc => pc !== target.slashBassPc)];
      }

      pcs.forEach((pc, idx) => {
        const badge = document.createElement('span');
        badge.dataset.pc = String(pc);
        badge.className = 'target-note-pill mono';
        const name = formatPc(pc, target.preferFlats || session.preferFlats);
        const role = target.slashBassPc === pc && idx === 0
          ? 'Bass'
          : pc === target.root ? 'Root' : '';
        badge.innerHTML = `<span>${name}</span>${role ? `<span class="target-note-role">${role}</span>` : ''}`;
        this.el.targetNotesRow.appendChild(badge);
        this.targetNotePills.push({ pc, node: badge });
      });

      this.renderSynthPads(session);
    }

    renderSynthPads(session) {
      this.el.synthChordPads.innerHTML = '';
      const seen = new Set();
      const padChords = [];
      for (const ch of session.sequence) {
        if (!seen.has(ch.displayName)) {
          seen.add(ch.displayName);
          padChords.push(ch);
        }
      }
      ['Am', 'Dm', 'E7', 'F#m'].forEach((tok) => {
        if (!seen.has(tok) && padChords.length < 10) {
          const parsed = parseChordToken(tok);
          if (parsed) { seen.add(tok); padChords.push(parsed); }
        }
      });

      const currentTarget = session.currentTarget;
      padChords.forEach((ch) => {
        const isCurrent = currentTarget && ch.displayName === currentTarget.displayName;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ds-btn ds-btn--secondary synth-pad-btn' + (isCurrent ? ' is-target' : '');
        btn.textContent = ch.displayName;
        btn.addEventListener('click', () => this.onPadClick(ch));
        this.el.synthChordPads.appendChild(btn);
      });
    }

    renderLiveState({ running, mode, playStyle, session, snap }) {
      const target = session.currentTarget;
      const isConfirmedLive = Boolean(running && snap && snap.isConfirmedLive && snap.confirmed);
      const holdPct = running && snap ? snap.holdPct : 0;

      this.el.holdProgressBar.style.width = holdPct.toFixed(0) + '%';
      if (this.activeStepMiniBar) this.activeStepMiniBar.style.width = holdPct.toFixed(0) + '%';

      // Target note pills light ONLY when a chord is confirmed (>= T) and includes that pitch class
      const confirmedPcSet = isConfirmedLive ? snap.confirmed.chord.pcSet : null;
      for (const item of this.targetNotePills) {
        item.node.classList.toggle('is-heard', Boolean(confirmedPcSet && confirmedPcSet.has(item.pc)));
      }

      if (!running) {
        this.el.detectedChordName.textContent = '—';
        this.el.detectedBassReadout.textContent = '';
        this.el.confidenceReadout.textContent = '0%';
        this.setDetectorState('idle', 'Ready');
        this.setCoachingState('ready');
        this.el.feedbackHint.textContent = mode === 'mic'
          ? 'Tap Listen to start'
          : 'Tap Start or a chord pad below';
        return;
      }

      if (session.completed) return;

      const useFlats = (target && target.preferFlats) || session.preferFlats;

      if (isConfirmedLive) {
        const confirmed = snap.confirmed;
        const detChord = confirmed.chord;
        const detName = formatPc(detChord.root, useFlats) + detChord.label;
        this.el.detectedChordName.textContent = detName;
        this.el.detectedBassReadout.textContent = formatBassLabel(confirmed.bassPc, confirmed.bassMidi, useFlats);
        this.el.confidenceReadout.textContent = `${Math.round(confirmed.confidence * 100)}%`;

        const matchRes = snap.matchRes || { match: false, reason: 'wrong_chord' };

        if (matchRes.match && snap.needReattack) {
          this.setDetectorState('live', `Re-strike ${target.displayName}`);
          this.setCoachingState('live');
          this.el.feedbackHint.textContent = 'Same chord twice in a row — release briefly and strike again.';
        } else if (matchRes.match && playStyle === 'block' && snap.blockSyncState === 'rejected') {
          this.setDetectorState('warn', 'Play as block');
          this.setCoachingState('warn');
          this.el.feedbackHint.textContent = 'Play as a block chord — strike keys together.';
        } else if (matchRes.match && playStyle === 'block' && snap.blockSyncState === 'waiting') {
          this.setDetectorState('live', 'Live');
          this.setCoachingState('live');
          this.el.feedbackHint.textContent = `Strike all keys of ${target.displayName} together.`;
        } else if (matchRes.match) {
          this.setDetectorState('match', `Holding ${Math.round(holdPct)}%`);
          this.setCoachingState('match');
          this.el.feedbackHint.textContent = `Great ${target.displayName}! Hold steady to lock in…`;
        } else if (snap.prevCompletedKey && confirmed.key === snap.prevCompletedKey) {
          this.setDetectorState('live', `Next: ${target.displayName}`);
          this.setCoachingState('live');
          this.el.feedbackHint.textContent = `Great! Release ${detName} and play ${target.displayName}.`;
        } else if (matchRes.reason === 'wrong_bass') {
          this.setDetectorState('warn', 'Check bass note');
          this.setCoachingState('warn');
          const wantBass = formatPc(target.slashBassPc, useFlats);
          this.el.feedbackHint.textContent = `Chord matches, but lowest note should be ${wantBass}.`;
        } else {
          this.setDetectorState('warn', 'Wrong chord');
          this.setCoachingState('warn');
          const missing = target.pitchClasses
            .filter(pc => !detChord.pcSet.has(pc))
            .map(pc => formatPc(pc, useFlats));
          this.el.feedbackHint.textContent = missing.length
            ? `Heard ${detName} instead of ${target.displayName} — missing ${missing.join(', ')}.`
            : `Heard ${detName} — target is ${target.displayName}.`;
        }
        return;
      }

      // Sticky state: keep last confirmed chord calmly pinned through silence, noise & < T transients
      if (snap && snap.lastRecognized) {
        const sticky = snap.lastRecognized;
        const stickyName = formatPc(sticky.chord.root, useFlats) + sticky.chord.label;
        this.el.detectedChordName.textContent = stickyName;
        this.el.detectedBassReadout.textContent = formatBassLabel(sticky.bassPc, sticky.bassMidi, useFlats);
        this.el.confidenceReadout.textContent = '0%';

        if (snap.micPreviewMuted) {
          this.setDetectorState('sticky', 'Reference');
          this.setCoachingState('sticky');
          this.el.feedbackHint.textContent = 'Mic paused briefly during chord preview.';
        } else if (snap.needReattack) {
          this.setDetectorState('sticky', `Re-strike ${target.displayName}`);
          this.setCoachingState('sticky');
          this.el.feedbackHint.textContent = `Lift and play ${target.displayName} again for the next step.`;
        } else {
          this.setDetectorState('sticky', 'Last heard');
          this.setCoachingState('sticky');
          this.el.feedbackHint.textContent = playStyle === 'block'
            ? `Play ${target.displayName} as a block chord.`
            : `Play ${target.displayName} clearly on your piano.`;
        }
        return;
      }

      // Idle state (no confirmed chord yet in this run)
      this.el.detectedChordName.textContent = '—';
      this.el.detectedBassReadout.textContent = '';
      this.el.confidenceReadout.textContent = '0%';
      this.setCoachingState('idle');
      if (snap && snap.micPreviewMuted) {
        this.setDetectorState('idle', 'Reference');
        this.el.feedbackHint.textContent = 'Mic paused briefly during chord preview.';
      } else if (snap && snap.isConfirmedSingleNote) {
        this.setDetectorState('idle', 'Play full chord');
        this.el.feedbackHint.textContent = 'Hearing a single note — press all notes of the chord together.';
      } else {
        this.setDetectorState(
          'idle',
          snap && snap.needReattack ? `Re-strike ${target.displayName}` : 'Listening…'
        );
        this.el.feedbackHint.textContent = snap && snap.needReattack
          ? `Lift and play ${target.displayName} again for the next step.`
          : (playStyle === 'block'
              ? `Play ${target.displayName} as a block chord.`
              : `Play ${target.displayName} clearly on your piano.`);
      }
    }
  }

  if (rootScope) {
    rootScope.StageView = StageView;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
