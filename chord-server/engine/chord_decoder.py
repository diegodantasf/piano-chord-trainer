"""Deterministic 88-key chord, inversion, and slash-chord decoder from frame/onset activations."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Optional

import numpy as np

from .piano_model import BEGIN_MIDI, FRAMES_PER_SECOND, InferenceResult

END_MIDI = BEGIN_MIDI + 87


PIANO_NOTE_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
SHARP_NOTE_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
FLAT_NOTE_NAMES = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")

NOTE_TO_PC: dict[str, int] = {
    "C": 0, "B#": 0,
    "C#": 1, "DB": 1,
    "D": 2,
    "D#": 3, "EB": 3,
    "E": 4, "FB": 4,
    "F": 5, "E#": 5,
    "F#": 6, "GB": 6,
    "G": 7,
    "G#": 8, "AB": 8,
    "A": 9,
    "A#": 10, "BB": 10,
    "B": 11, "CB": 11,
}


@dataclass(frozen=True, slots=True)
class ChordType:
    type_id: str
    desc: str
    intervals: tuple[int, ...]
    parsimony: float


# Aligned with diegodantasf/piano-chord-trainer (src/theory.js)
CHORD_TYPES: tuple[ChordType, ...] = (
    ChordType("",     "Major",           (0, 4, 7),     0.000),
    ChordType("m",    "Minor",           (0, 3, 7),     0.000),
    ChordType("7",    "Dominant 7th",    (0, 4, 7, 10), 0.012),
    ChordType("maj7", "Major 7th",       (0, 4, 7, 11), 0.012),
    ChordType("m7",   "Minor 7th",       (0, 3, 7, 10), 0.012),
    ChordType("sus4", "Suspended 4th",   (0, 5, 7),     0.018),
    ChordType("sus2", "Suspended 2nd",   (0, 2, 7),     0.018),
    ChordType("dim",  "Diminished",      (0, 3, 6),     0.018),
    ChordType("aug",  "Augmented",       (0, 4, 8),     0.022),
    ChordType("dim7", "Diminished 7th",  (0, 3, 6, 9),  0.022),
    ChordType("m7b5", "Half-Diminished", (0, 3, 6, 10), 0.022),
    ChordType("add9", "Major Add 9",     (0, 4, 7, 2),  0.028),
    ChordType("6",    "Major 6th",       (0, 4, 7, 9),     0.032),
    ChordType("m6",   "Minor 6th",       (0, 3, 7, 9),     0.032),
    ChordType("maj9", "Major 9th",       (0, 4, 7, 11, 2), 0.036),
    ChordType("9",    "Dominant 9th",    (0, 4, 7, 10, 2), 0.036),
    ChordType("m9",   "Minor 9th",       (0, 3, 7, 10, 2), 0.036),
    ChordType("5",    "Power Chord",     (0, 7),           0.045),
)

INVERSION_LABELS = ("Root", "1st Inv", "2nd Inv", "3rd Inv", "4th Inv")


def midi_to_name(midi: int, prefer_flats: bool = False) -> str:
    """Convert MIDI number (21..108) to pitch name with octave, e.g. 60 -> C4."""
    names = FLAT_NOTE_NAMES if prefer_flats else PIANO_NOTE_NAMES
    octave = (midi // 12) - 1
    return f"{names[midi % 12]}{octave}"


def format_pc(pc: int, prefer_flats: Optional[bool] = None) -> str:
    """Format pitch class 0..11 using standard piano naming (or explicit sharp/flat)."""
    if prefer_flats is True:
        return FLAT_NOTE_NAMES[pc % 12]
    if prefer_flats is False:
        return SHARP_NOTE_NAMES[pc % 12]
    return PIANO_NOTE_NAMES[pc % 12]


@dataclass(slots=True)
class ActiveNote:
    midi: int
    name: str
    pitch_class: int
    frame_prob: float
    peak_prob: float
    velocity: int


@dataclass(slots=True)
class ChordCandidate:
    chord: str
    root: str
    root_pc: int
    quality: str
    bass_note: str
    bass_pc: int
    inversion: str
    score: float
    confidence: float


@dataclass(slots=True)
class ChordDecoding:
    chord: str
    root: Optional[str]
    root_pc: Optional[int]
    quality: Optional[str]
    bass_note: Optional[str]
    bass_pc: Optional[int]
    bass_midi: Optional[int]
    inversion: Optional[str]
    confidence: float
    active_midis: list[int]
    active_notes: list[dict[str, Any]]
    onset_spread_ms: float
    pedal_active: bool
    alternatives: list[dict[str, Any]]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class ChordDecoder:
    """Decodes 88-key piano frame/onset/pedal predictions into structured chord labels."""

    def __init__(
        self,
        note_threshold: float = 0.25,
        onset_threshold: float = 0.25,
        pedal_threshold: float = 0.45,
        tail_ms: float = 100.0,
        edge_skip_ms: float = 20.0,
        min_midi: int = BEGIN_MIDI,
        max_midi: int = END_MIDI,
        fps: int = FRAMES_PER_SECOND,
    ) -> None:
        self.note_threshold = note_threshold
        self.onset_threshold = onset_threshold
        self.pedal_threshold = pedal_threshold
        self.tail_ms = tail_ms
        self.edge_skip_ms = edge_skip_ms
        self.min_midi = max(BEGIN_MIDI, min(END_MIDI, int(min_midi)))
        self.max_midi = max(self.min_midi, min(END_MIDI, int(max_midi)))
        self.fps = fps

    def decode(
        self,
        result: InferenceResult,
        tail_ms: Optional[float] = None,
        edge_skip_ms: Optional[float] = None,
        note_threshold: Optional[float] = None,
        prefer_flats: Optional[bool] = None,
        min_midi: Optional[int] = None,
        max_midi: Optional[int] = None,
    ) -> ChordDecoding:
        """Decode the most recent active region of an InferenceResult into a chord."""
        frame_probs = result.frame_probs
        num_frames = frame_probs.shape[0]
        if num_frames == 0:
            return self._empty_decoding()

        t_ms = self.tail_ms if tail_ms is None else tail_ms
        skip_ms = self.edge_skip_ms if edge_skip_ms is None else edge_skip_ms
        thr = self.note_threshold if note_threshold is None else note_threshold
        lo_midi = self.min_midi if min_midi is None else max(BEGIN_MIDI, min(END_MIDI, int(min_midi)))
        hi_midi = self.max_midi if max_midi is None else max(BEGIN_MIDI, min(END_MIDI, int(max_midi)))
        if hi_midi < lo_midi:
            lo_midi, hi_midi = hi_midi, lo_midi
        lo_idx = max(0, min(87, lo_midi - BEGIN_MIDI))
        hi_idx = max(lo_idx, min(87, hi_midi - BEGIN_MIDI))

        skip_frames = min(int(round(skip_ms * self.fps / 1000.0)), max(0, num_frames - 1))
        end_frame = num_frames - skip_frames
        tail_frames = max(1, int(round(t_ms * self.fps / 1000.0)))
        start_frame = max(0, end_frame - tail_frames)

        tail_slice = frame_probs[start_frame:end_frame]  # (W, 88)
        vel_slice = result.velocity[start_frame:end_frame]

        mean_probs = tail_slice.mean(axis=0)
        peak_probs = tail_slice.max(axis=0)
        note_scores = 0.65 * mean_probs + 0.35 * peak_probs

        active_indices = np.where(note_scores[lo_idx : hi_idx + 1] >= thr)[0] + lo_idx
        active_notes: list[ActiveNote] = []
        pc_strength = np.zeros(12, dtype=np.float32)

        for idx in active_indices:
            midi = BEGIN_MIDI + int(idx)
            pc = midi % 12
            score = float(note_scores[idx])
            peak = float(peak_probs[idx])
            vel_norm = float(vel_slice[:, idx].max()) if vel_slice.size else 0.0
            vel_midi = max(1, min(127, int(round(vel_norm * 128.0))))
            active_notes.append(
                ActiveNote(
                    midi=midi,
                    name=midi_to_name(midi, prefer_flats=bool(prefer_flats)),
                    pitch_class=pc,
                    frame_prob=round(score, 4),
                    peak_prob=round(peak, 4),
                    velocity=vel_midi,
                )
            )
            if score > pc_strength[pc]:
                pc_strength[pc] = score

        # Pedal state in the evaluation tail
        pedal_active = False
        if result.pedal_probs is not None and result.pedal_probs.size > 0:
            p_slice = result.pedal_probs[start_frame:end_frame]
            pedal_active = bool(p_slice.size > 0 and float(p_slice.mean()) >= self.pedal_threshold)

        # Onset spread across active notes: scan backward from end_frame for each note's
        # most recent local onset peak in the last 600 ms so earlier chords sharing notes
        # cannot cause false 900ms spreads.
        onset_spread_ms = 0.0
        if len(active_indices) >= 2:
            onset_times_ms: list[float] = []
            lookback_frames = max(1, int(round(600.0 * self.fps / 1000.0)))
            onset_start = max(0, end_frame - lookback_frames)
            onset_window = result.onset_probs[onset_start:end_frame]
            w_len = onset_window.shape[0]
            if w_len > 0:
                for idx in active_indices:
                    col = onset_window[:, idx]
                    for t in range(w_len - 1, -1, -1):
                        val = float(col[t])
                        if val < self.onset_threshold:
                            continue
                        left_ok = t == 0 or val >= float(col[t - 1])
                        right_ok = t == w_len - 1 or val >= float(col[t + 1])
                        if left_ok and right_ok:
                            onset_times_ms.append((onset_start + t) * 1000.0 / self.fps)
                            break
            if len(onset_times_ms) >= 2:
                latest_ms = max(onset_times_ms)
                cluster = [t for t in onset_times_ms if (latest_ms - t) <= 450.0]
                if len(cluster) >= 2:
                    onset_spread_ms = round(max(cluster) - min(cluster), 1)

        active_midis = [n.midi for n in active_notes]
        active_pcs = {n.pitch_class for n in active_notes}

        if len(active_pcs) < 2:
            return ChordDecoding(
                chord="N",
                root=None,
                root_pc=None,
                quality=None,
                bass_note=active_notes[0].name[:-1] if active_notes else None,
                bass_pc=active_notes[0].pitch_class if active_notes else None,
                bass_midi=active_notes[0].midi if active_notes else None,
                inversion=None,
                confidence=0.0,
                active_midis=active_midis,
                active_notes=[asdict(n) for n in active_notes],
                onset_spread_ms=onset_spread_ms,
                pedal_active=pedal_active,
                alternatives=[],
            )

        # Bass note: lowest confidently active MIDI note
        bass_midi = active_midis[0]
        bass_pc = bass_midi % 12
        bass_name = format_pc(bass_pc, prefer_flats=prefer_flats)

        candidates: list[ChordCandidate] = []
        total_active_energy = float(sum(pc_strength[pc] for pc in active_pcs))

        for root_pc in range(12):
            for ctype in CHORD_TYPES:
                chord_pcs_ordered = [(root_pc + iv) % 12 for iv in ctype.intervals]
                chord_pc_set = set(chord_pcs_ordered)
                matched_pcs = chord_pc_set & active_pcs
                if len(matched_pcs) < min(len(chord_pc_set), 2):
                    continue

                # Weighted template coverage & precision
                recall_num = 0.0
                recall_den = 0.0
                for pos, pc in enumerate(chord_pcs_ordered):
                    w = 1.08 if pos == 0 else 1.0
                    recall_den += w
                    if pc in active_pcs:
                        recall_num += w * min(1.0, float(pc_strength[pc]) / 0.65)
                weighted_recall = recall_num / recall_den

                # Penalize missing chord tones strictly so triads aren't beaten by 7ths/6ths/9ths
                missing_count = len(chord_pc_set) - len(matched_pcs)
                missing_penalty = 0.42 * missing_count

                # Penalize extra pitch classes not in chord (half-penalize slash bass if it's the lowest note)
                extra_pcs = active_pcs - chord_pc_set
                extra_penalty = 0.0
                for pc in extra_pcs:
                    strength_ratio = float(pc_strength[pc]) / max(total_active_energy, 1e-6)
                    if pc == bass_pc and len(chord_pc_set) >= 3:
                        extra_penalty += 0.14 * (0.5 + strength_ratio)
                    else:
                        extra_penalty += 0.48 * (0.6 + strength_ratio)

                # Bass weighting
                bass_bonus = 0.0
                if bass_pc == root_pc:
                    bass_bonus = 0.12
                elif bass_pc in chord_pc_set:
                    bass_bonus = 0.04

                # Power chord ('5') should only win when only 2 PCs are present (root + 5th)
                if ctype.type_id == "5" and len(active_pcs) > 2:
                    extra_penalty += 0.25

                raw_score = (
                    weighted_recall
                    + bass_bonus
                    - missing_penalty
                    - extra_penalty
                    - ctype.parsimony
                )

                # Determine inversion / slash label
                root_name = format_pc(root_pc, prefer_flats=prefer_flats)
                if bass_pc == root_pc:
                    inversion = "Root"
                    chord_label = f"{root_name}{ctype.type_id}"
                elif bass_pc in chord_pc_set:
                    pos = chord_pcs_ordered.index(bass_pc)
                    inversion = INVERSION_LABELS[pos] if pos < len(INVERSION_LABELS) else "Inversion"
                    chord_label = f"{root_name}{ctype.type_id}/{bass_name}"
                else:
                    inversion = "Slash"
                    chord_label = f"{root_name}{ctype.type_id}/{bass_name}"

                conf = max(0.0, min(1.0, raw_score / 1.12))
                candidates.append(
                    ChordCandidate(
                        chord=chord_label,
                        root=root_name,
                        root_pc=root_pc,
                        quality=ctype.type_id,
                        bass_note=bass_name,
                        bass_pc=bass_pc,
                        inversion=inversion,
                        score=round(raw_score, 4),
                        confidence=round(conf, 4),
                    )
                )

        if not candidates:
            return self._empty_decoding(active_notes=active_notes, pedal_active=pedal_active)

        candidates.sort(key=lambda c: c.score, reverse=True)
        best = candidates[0]
        alts = [asdict(c) for c in candidates[1:5]]

        return ChordDecoding(
            chord=best.chord,
            root=best.root,
            root_pc=best.root_pc,
            quality=best.quality,
            bass_note=best.bass_note,
            bass_pc=best.bass_pc,
            bass_midi=bass_midi,
            inversion=best.inversion,
            confidence=best.confidence,
            active_midis=active_midis,
            active_notes=[asdict(n) for n in active_notes],
            onset_spread_ms=onset_spread_ms,
            pedal_active=pedal_active,
            alternatives=alts,
        )

    @staticmethod
    def _empty_decoding(
        active_notes: Optional[list[ActiveNote]] = None,
        pedal_active: bool = False,
    ) -> ChordDecoding:
        notes = active_notes or []
        return ChordDecoding(
            chord="N",
            root=None,
            root_pc=None,
            quality=None,
            bass_note=notes[0].name[:-1] if notes else None,
            bass_pc=notes[0].pitch_class if notes else None,
            bass_midi=notes[0].midi if notes else None,
            inversion=None,
            confidence=0.0,
            active_midis=[n.midi for n in notes],
            active_notes=[asdict(n) for n in notes],
            onset_spread_ms=0.0,
            pedal_active=pedal_active,
            alternatives=[],
        )


class ChordStreamSmoother:
    """Anti-flicker hysteresis filter for real-time chord streaming."""

    def __init__(
        self,
        confirm_frames: int = 2,
        silence_frames: int = 2,
        high_confidence_threshold: float = 0.85,
    ) -> None:
        self.confirm_frames = max(1, confirm_frames)
        self.silence_frames = max(1, silence_frames)
        self.high_confidence_threshold = high_confidence_threshold
        self.current_chord: str = "N"
        self._pending_chord: Optional[str] = None
        self._pending_count: int = 0
        self._silence_count: int = 0

    def reset(self) -> None:
        self.current_chord = "N"
        self._pending_chord = None
        self._pending_count = 0
        self._silence_count = 0

    def update(self, raw_chord: str, confidence: float) -> str:
        """Return smoothed chord label given the latest raw chord and confidence."""
        if raw_chord == "N":
            self._pending_chord = None
            self._pending_count = 0
            self._silence_count += 1
            if self._silence_count >= self.silence_frames:
                self.current_chord = "N"
            return self.current_chord

        self._silence_count = 0
        if raw_chord == self.current_chord:
            self._pending_chord = None
            self._pending_count = 0
            return self.current_chord

        if confidence >= self.high_confidence_threshold:
            self.current_chord = raw_chord
            self._pending_chord = None
            self._pending_count = 0
            return self.current_chord

        if raw_chord == self._pending_chord:
            self._pending_count += 1
        else:
            self._pending_chord = raw_chord
            self._pending_count = 1

        if self._pending_count >= self.confirm_frames:
            self.current_chord = raw_chord
            self._pending_chord = None
            self._pending_count = 0

        return self.current_chord
