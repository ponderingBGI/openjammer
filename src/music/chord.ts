// src/music/chord.ts — chord construction (MIDI-integer, pure).

import { degreeToMidi, type Mode } from './scale';
import { clampMidi } from './note';

/** A chord is an ordered set of MIDI pitches (low -> high). */
type Chord = number[];

/**
 * The diatonic triad rooted on scale `degree`: stacked thirds within the mode
 * (root, +2 scale steps, +4 scale steps), so it stays in key (e.g. in A minor,
 * degree 0 = Am, degree 4 = Em). Add `extensions` (further stacked thirds) for
 * 7ths/9ths.
 */
export function diatonicChord(
    rootMidi: number,
    mode: Mode,
    degree: number,
    extensions = 0,
): Chord {
    const steps = 3 + extensions;
    return Array.from({ length: steps }, (_, i) => degreeToMidi(rootMidi, mode, degree + i * 2));
}

/** Triad qualities as absolute semitone offsets from the chord root. */
const QUALITIES = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    diminished: [0, 3, 6],
    augmented: [0, 4, 8],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
} as const;

type ChordQuality = keyof typeof QUALITIES;

/** An absolute triad on `rootMidi` of the given quality. */
export function triad(rootMidi: number, quality: ChordQuality = 'major'): Chord {
    return QUALITIES[quality].map((i) => clampMidi(rootMidi + i));
}

/** The chords people write, by what stands behind their root: in semitones above it. */
const NAMED: readonly (readonly [names: string, tones: readonly number[]])[] = [
    ['|maj|M', [0, 4, 7]],
    ['m|min|-', [0, 3, 7]],
    ['5', [0, 7]],
    ['dim|°|o', [0, 3, 6]],
    ['aug|+', [0, 4, 8]],
    ['sus2', [0, 2, 7]],
    ['sus|sus4', [0, 5, 7]],
    ['6|maj6', [0, 4, 7, 9]],
    ['m6|min6|-6', [0, 3, 7, 9]],
    ['6/9|69', [0, 4, 7, 9, 14]],
    ['add9', [0, 4, 7, 14]],
    ['madd9|m(add9)', [0, 3, 7, 14]],
    ['7', [0, 4, 7, 10]],
    ['maj7|M7|Δ|Δ7', [0, 4, 7, 11]],
    ['m7|min7|-7', [0, 3, 7, 10]],
    ['mMaj7|mmaj7|mM7', [0, 3, 7, 11]],
    ['m7b5|ø|ø7|-7b5', [0, 3, 6, 10]],
    ['dim7|°7|o7', [0, 3, 6, 9]],
    ['7sus|7sus4', [0, 5, 7, 10]],
    ['7b5', [0, 4, 6, 10]],
    ['7#5|aug7|+7', [0, 4, 8, 10]],
    ['7b9', [0, 4, 7, 10, 13]],
    ['7#9', [0, 4, 7, 10, 15]],
    ['7#11', [0, 4, 7, 10, 18]],
    ['7b13', [0, 4, 7, 10, 20]],
    ['maj7#11|M7#11', [0, 4, 7, 11, 18]],
    ['9', [0, 4, 7, 10, 14]],
    ['maj9|M9', [0, 4, 7, 11, 14]],
    ['m9|min9|-9', [0, 3, 7, 10, 14]],
    ['9sus|9sus4|11', [0, 5, 7, 10, 14]],
    ['m11|min11|-11', [0, 3, 7, 10, 14, 17]],
    ['13', [0, 4, 7, 10, 14, 21]],
    ['13sus|13sus4', [0, 5, 7, 10, 14, 21]],
    ['maj13|M13', [0, 4, 7, 11, 14, 21]],
    ['m13|min13|-13', [0, 3, 7, 10, 14, 21]],
];
const TONES = new Map(NAMED.flatMap(([names, tones]) => names.split('|').map((name) => [name, tones] as const)));
export const CHORD_ENDINGS: readonly string[] = NAMED.map(([names]) => names.split('|').find(Boolean)!);

const NATURAL: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const classOf = (letter: string, bend = '') => (NATURAL[letter]! + (bend === '#' ? 1 : bend === 'b' ? 11 : 0)) % 12;

/** A chord by its name: `Dm9`, `Bbmaj7`, `F/A`. The pitches it has, 0 for C to 11, and the one it stands on where that is said. */
export function chordNamed(name: string): { tones: number[]; bass?: number } | null {
    // The stroke of 6/9 is not one that a bass note stands behind.
    const [, letter, bend, ending, low, lowBend] = /^([A-G])([#b]?)(.*?)(?:\/([A-G])([#b]?))?$/.exec(name) ?? [];
    const tones = letter && TONES.get(ending!);
    if (!tones) return null;
    const root = classOf(letter, bend);
    return { tones: tones.map((tone) => (root + tone) % 12), ...(low ? { bass: classOf(low, lowBend) } : {}) };
}

/** Where the hands of a keyboard player lie: the lowest key of a chord, and the highest. */
const [LOWEST, HIGHEST] = [48, 76];
const MIDDLE = 60;

/**
 * A chord as it is played after another: the keys that lie nearest to those of
 * `before`, close together. Of more than four pitches the root goes, which the
 * bass has, and then the fifth.
 */
export function voiced({ tones, bass }: { tones: readonly number[]; bass?: number }, before?: readonly number[]): number[] {
    const [root, , fifth] = tones;
    let kept = [...tones];
    for (const gone of [root, fifth]) if (kept.length > 4) kept = kept.filter((tone) => tone !== gone);
    if (bass !== undefined) kept = [bass, ...kept.filter((tone) => tone !== bass)];
    const mean = (row: readonly number[]) => row.reduce((sum, value) => sum + value, 0) / row.length;
    let best: number[] = [];
    let least = Infinity;
    for (let low = LOWEST; low < LOWEST + 24; low++) {
        if (bass === undefined ? !kept.includes(low % 12) : low % 12 !== bass) continue;
        const keys = kept.map((tone) => low + ((tone - low) % 12 + 12) % 12).sort((a, b) => a - b);
        if (keys.at(-1)! > HIGHEST) continue;
        const way = before?.length ? mean(keys.map((key) => Math.min(...before.map((other) => Math.abs(other - key))))) + mean(before.map((other) => Math.min(...keys.map((key) => Math.abs(other - key))))) : 0;
        // It stays about the middle, however long the song is, and no two lowest keys rub.
        const cost = way + Math.abs(mean(keys) - MIDDLE) * (before?.length ? 0.15 : 1) + (keys[1]! - keys[0]! === 1 ? 1 : 0);
        if (cost < least) [least, best] = [cost, keys];
    }
    return best;
}
