import { describe, expect, it } from 'vitest';
import { findKey, inKey, chordFrom, invertChord, keyName, nextChord, readKey, spelled, stepInKey, stepsBetween, toKey, type Key } from '../key';

const C: Key = { root: 0, mode: 'major' };
const Am: Key = { root: 9, mode: 'minor' };
const Cm: Key = { root: 0, mode: 'minor' };
const played = (...pitches: number[]) => pitches.map((pitch) => ({ pitch, durTick: 480 }));

describe('a note by its name in a key', () => {
    const row = (words: string) => Array.from({ length: 12 }, (_, i) => spelled(60 + i, readKey(words)!)).join(' ');
    it('is flat or sharp as the key has it', () => {
        expect(row('D minor')).toBe('C4 C#4 D4 Eb4 E4 F4 F#4 G4 G#4 A4 Bb4 B4');
        expect(row('E major')).toBe('C4 C#4 D4 D#4 E4 F4 F#4 G4 G#4 A4 A#4 B4');
        expect(row('E♭ major')).toBe('C4 Db4 D4 Eb4 E4 F4 Gb4 G4 Ab4 A4 Bb4 B4');
        expect(spelled(0, readKey('A minor')!)).toBe('C-1');
    });
});

describe('the key of a song', () => {
    it('is found from what is heard longest', () => {
        expect(findKey(played(60, 62, 64, 65, 67, 69, 71, 72, 67, 60))).toEqual(C);
        expect(findKey(played(57, 60, 64, 57, 62, 65, 57, 64, 68, 71, 57))).toEqual(Am);
        expect(findKey(played(48, 51, 55, 44, 48, 51, 46, 50, 53, 48))).toEqual(Cm);
        expect(findKey(played(48, 60, 55, 67))).toBeNull();
        expect(findKey([])).toBeNull();
    });

    it('is one its chords are in, whichever of them is heard most', () => {
        const song = (...triads: string[]) => {
            const roots: Record<string, number> = { C: 48, D: 50, E: 52, F: 53, G: 55, A: 57, B: 59 };
            const key = findKey(triads.flatMap((name) => { const root = roots[name[0]!]!; return played(root - 12, root, root + (name.endsWith('m') ? 3 : 4), root + 7); }))!;
            return keyName(key);
        };
        expect(['C major', 'A minor']).toContain(song('Am', 'G', 'F', 'G'));
        expect(['C major', 'A minor']).toContain(song('Am', 'F', 'C', 'G'));
        expect(['C major', 'A minor']).toContain(song('G', 'F', 'C', 'G'));
        expect(['G major', 'E minor']).toContain(song('Em', 'C', 'G', 'D'));
        expect(song('C', 'G', 'Am', 'F', 'C')).toBe('C major');
        expect(song('Am', 'Dm', 'E', 'Am')).toBe('A minor');
        expect(song('D', 'A', 'Bm', 'G', 'D')).toBe('D major');
    });

    it('goes to words and back', () => {
        for (const key of [C, Am, { root: 3, mode: 'majorPentatonic' }, { root: 6, mode: 'harmonicMinor' }] as Key[]) expect(readKey(keyName(key))).toEqual(key);
        expect(['Bb minor', 'F# dorian', 'D# minor'].map((word) => keyName(readKey(word)!))).toEqual(['B♭ minor', 'F♯ dorian', 'E♭ minor']);
        for (const word of [undefined, '', 'C', 'H minor', 'C loud']) expect(readKey(word)).toBeNull();
    });

    it('says what is in it, and what is nearest', () => {
        expect([60, 61, 62, 63].map((pitch) => inKey(pitch, C))).toEqual([true, false, true, false]);
        expect([61, 63, 66, 0, 127].map((pitch) => toKey(pitch, C))).toEqual([60, 62, 65, 0, 127]);
    });

    it('is walked in steps, over octaves and under its own root, and never out of reach', () => {
        expect([0, 1, 2, 7, -1, -7].map((steps) => stepInKey(60, steps, C))).toEqual([60, 62, 64, 72, 59, 48]);
        expect(stepInKey(57, 2, Am)).toBe(60);
        expect(stepInKey(8, -1, { root: 9, mode: 'major' })).toBe(6);
        expect(stepInKey(126, 40, C)).toBe(127);
        expect(stepInKey(2, -40, C)).toBe(0);
        for (const [from, to] of [[60, 67], [67, 60], [59, 61], [48, 84]] as const) expect(stepInKey(from, stepsBetween(from, to, C), C)).toBe(toKey(to, C));
    });
});

describe('a chord on a note', () => {
    it('goes round: turned over twice, a seventh, a ninth, and the one note again', () => {
        const chords: number[][] = [[62]];
        for (let i = 0; i < 6; i++) {
            const held = chords.at(-1)!;
            const next = nextChord(held, C)!;
            chords.push(next === 'turn' ? [...invertChord(held, C).values()].sort((a, b) => a - b) : next);
        }
        expect(chords).toEqual([[62], [62, 65, 69], [65, 69, 74], [69, 74, 77], [62, 65, 69, 72], [62, 65, 69, 72, 76], [62]]);
        expect(nextChord([57], Am)).toEqual([57, 60, 64]);
    });

    it('is built on a note beside the key too, and stays whole in a scale of five', () => {
        expect(nextChord([61], C)).toEqual([61, 64, 67]);
        expect(nextChord([57], { root: 9, mode: 'minorPentatonic' })).toEqual([57, 60, 64]);
    });

    it('only turns over a chord that is none of these', () => {
        expect(nextChord([60, 65, 67], C)).toBe('turn');
        expect(nextChord([60, 64], C)).toBe('turn');
        expect(nextChord([], C)).toBeNull();
    });

    it('turns over, its lowest note on top each time, and comes back to where it began', () => {
        let chord = [60, 64, 67];
        const seen = [chord];
        for (let i = 0; i < 3; i++) {
            const to = invertChord(chord, C);
            chord = chord.map((pitch) => to.get(pitch)!).sort((a, b) => a - b);
            seen.push(chord);
        }
        expect(seen).toEqual([[60, 64, 67], [64, 67, 72], [67, 72, 76], [60, 64, 67]]);
        expect(invertChord([60], C).size).toBe(0);
    });
});

describe('a chord from another note', () => {
    const minor = { root: 9, mode: 'minor' } as const;
    it('stays in the key by its steps, turned over or not', () => {
        expect(chordFrom([57, 60, 64], 55, minor)).toEqual([55, 59, 62]);
        expect(chordFrom([60, 64, 69], 59, minor)).toEqual([59, 62, 67]);
    });
    it('keeps its shape outside the key, without one, and at the top of the keys', () => {
        expect(chordFrom([57, 60, 64], 56, minor)).toEqual([56, 59, 63]);
        expect(chordFrom([57, 61, 64], 55, null)).toEqual([55, 59, 62]);
        expect(chordFrom([57, 60, 64], 124, minor)).toEqual([124, 127]);
    });
});
