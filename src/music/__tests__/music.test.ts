import { describe, expect, it } from 'vitest';
import { arpeggiate, euclid } from '../euclid';
import { diatonicChord, triad } from '../chord';
import { noteLabel } from '../../components/controls/noteNames';
import { clampMidi } from '../note';
import { degreeToMidi, scaleNotes } from '../scale';

describe('note math', () => {
    it('A4 = MIDI 69', () => {
        expect(noteLabel(69)).toBe('A4');
        expect(noteLabel(60)).toBe('C4');
        expect(noteLabel(0)).toBe('C-1');
    });
    it('clamps within [0,127]', () => {
        expect(clampMidi(-5)).toBe(0);
        expect(clampMidi(200)).toBe(127);
    });
});

describe('scale', () => {
    it('A minor (root 57) is all-white-note diatonic', () => {
        // A natural minor: A B C D E F G -> 57 59 60 62 64 65 67
        expect(scaleNotes(57, 'minor', 7)).toEqual([57, 59, 60, 62, 64, 65, 67]);
        // degree 7 wraps an octave up to the root.
        expect(degreeToMidi(57, 'minor', 7)).toBe(69);
    });
});

describe('chord', () => {
    it('diatonic triads stay in key (A minor: i = Am, v = Em)', () => {
        expect(diatonicChord(57, 'minor', 0)).toEqual([57, 60, 64]); // A C E = Am
        expect(diatonicChord(57, 'minor', 4)).toEqual([64, 67, 71]); // E G B = Em
    });
    it('absolute triad qualities', () => {
        expect(triad(60, 'major')).toEqual([60, 64, 67]);
        expect(triad(60, 'minor')).toEqual([60, 63, 67]);
    });
});

describe('euclid + arp', () => {
    it('spreads pulses evenly', () => {
        const p = euclid(4, 16);
        expect(p.filter(Boolean).length).toBe(4);
        // 4-in-16 lands a hit every 4 steps.
        expect(p.flatMap((hit, i) => (hit ? [i] : []))).toEqual([3, 7, 11, 15]);
    });
    it('arpeggiates a chord', () => {
        expect(arpeggiate([60, 64, 67], 4, 'up')).toEqual([60, 64, 67, 60]);
        expect(arpeggiate([60, 64, 67], 3, 'down')).toEqual([67, 64, 60]);
    });
});
