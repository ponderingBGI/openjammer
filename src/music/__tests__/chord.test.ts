import { describe, expect, it } from 'vitest';
import { chordNamed, voiced } from '../chord';

const NAMES = 'C Db D Eb E F Gb G Ab A Bb B'.split(' ');
const pitches = (name: string) => chordNamed(name)!.tones.map((tone) => NAMES[tone]).join(' ');
const line = (...names: string[]) => {
    let before: number[] | undefined;
    return names.map((name) => (before = voiced(chordNamed(name)!, before)).map((key) => `${NAMES[key % 12]}${Math.floor(key / 12) - 1}`).join(' '));
};

describe('a chord by its name', () => {
    it('has the pitches people mean', () => {
        expect(['Dm9', 'Bbmaj7', 'F#m7b5', 'C7sus4', 'E+', 'G13', 'Ebadd9'].map(pitches)).toEqual(['D F A C E', 'Bb D F A', 'Gb A C E', 'C F G Bb', 'E Ab C', 'G B D F A E', 'Eb G Bb F']);
        expect(chordNamed('F/A')).toEqual({ tones: [5, 9, 0], bass: 9 });
        expect(chordNamed('C6/9')).toEqual({ tones: [0, 4, 7, 9, 2] });
        for (const word of ['H7', 'Dm8', 'dm', '', 'D4', 'Cmaj7/H']) expect(chordNamed(word), word).toBeNull();
    });

    it('lies near the one before it, about the middle, and stands on the bass that is said', () => {
        expect(line('Dm9', 'Bbmaj7', 'F/A', 'C9sus')).toEqual(['F3 A3 C4 E4', 'F3 A3 Bb3 D4', 'A3 C4 F4', 'G3 Bb3 D4 F4']);
        const round = line(...Array.from({ length: 12 }, () => ['Am7', 'D7', 'Gmaj7', 'C']).flat());
        expect(round.slice(-4)).toEqual(round.slice(4, 8));
    });
});
