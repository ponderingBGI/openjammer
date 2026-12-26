// src/music/key.ts — the key of a song: found from its notes, moved about in, and chords built from it (MIDI-integer, pure).

import { clampMidi } from './note';
import { INTERVALS, type Mode } from './scale';

export interface Key {
    /** 0 for C to 11 for B. */
    root: number;
    mode: Mode;
}

const ROOTS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;

/** The scales a song can be set to, as a person says them. */
export const MODE_NAMES: Readonly<Record<Mode, string>> = {
    major: 'major',
    minor: 'minor',
    harmonicMinor: 'harmonic minor',
    dorian: 'dorian',
    phrygian: 'phrygian',
    lydian: 'lydian',
    mixolydian: 'mixolydian',
    locrian: 'locrian',
    majorPentatonic: 'major pentatonic',
    minorPentatonic: 'minor pentatonic',
};

const pitchClass = (pitch: number): number => ((pitch % 12) + 12) % 12;

export const rootName = (root: number): string => ROOTS[pitchClass(root)]!;

/** As the song's file holds it: `C minor`, `E♭ major pentatonic`. */
export const keyName = ({ root, mode }: Key): string => `${rootName(root)} ${MODE_NAMES[mode]}`;

const LETTERS = 'CDEFGAB';
const NATURALS = [0, 2, 4, 5, 7, 9, 11] as const;

/** A key as the song's file holds it, or as somebody types it: `Bb minor`, `F# dorian`. */
export function readKey(name: string | undefined): Key | null {
    const [, letter, bend, words] = /^([A-G])([♯♭#b]?) (.+)$/.exec(name ?? '') ?? [];
    const mode = (Object.keys(MODE_NAMES) as Mode[]).find((item) => MODE_NAMES[item] === words);
    return letter && mode ? { root: pitchClass(NATURALS[LETTERS.indexOf(letter)]! + (bend ? ('♯#'.includes(bend) ? 1 : -1) : 0)), mode } : null;
}

/** How far up the letters each step of twelve lies from the root: a third is a third, whichever black key it is. */
const LETTERS_UP = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6] as const;

/** A pitch by the name it has in a key, in plain letters: `Bb3` in D minor, where C sharp is `C#4`. */
export function spelled(pitch: number, { root, mode }: Key): string {
    const above = pitchClass(pitch - root);
    // Between the root and the second lies what leads to the second, but for a scale with a low third.
    const up = above === 1 && !INTERVALS[mode].includes(3) ? 0 : LETTERS_UP[above]!;
    const at = LETTERS.indexOf(rootName(root)[0]!) + up;
    const bend = ((pitch - NATURALS[at % 7]! + 6) % 12 + 12) % 12 - 6;
    // A white key goes by its own letter.
    const white = NATURALS.findIndex((natural) => natural === pitchClass(pitch));
    const letter = white >= 0 ? LETTERS[white]! : Math.abs(bend) === 1 ? `${LETTERS[at % 7]}${bend > 0 ? '#' : 'b'}` : rootName(pitch).replace('♯', '#').replace('♭', 'b');
    return `${letter}${Math.floor(pitch / 12) - 1}`;
}

export const inKey = (pitch: number, { root, mode }: Key): boolean => INTERVALS[mode].includes(pitchClass(pitch - root));

/** The nearest pitch of the key, the lower of two as near. */
export function toKey(pitch: number, key: Key): number {
    for (let away = 0; away < 12; away++) {
        if (pitch - away >= 0 && inKey(pitch - away, key)) return pitch - away;
        if (pitch + away <= 127 && inKey(pitch + away, key)) return pitch + away;
    }
    return pitch;
}

/** How many steps of the key lie below a pitch, from the lowest root there is. */
function stepOf(pitch: number, { root, mode }: Key): number {
    const scale = INTERVALS[mode];
    const above = pitch - root;
    return Math.floor(above / 12) * scale.length + scale.filter((step) => step < pitchClass(above)).length;
}

/** `steps` up or down in the key, never out of what a note can be. */
export function stepInKey(pitch: number, steps: number, key: Key): number {
    const scale = INTERVALS[key.mode];
    const at = stepOf(toKey(pitch, key), key) + steps;
    const to = key.root + Math.floor(at / scale.length) * 12 + scale[((at % scale.length) + scale.length) % scale.length]!;
    return toKey(clampMidi(to), key);
}

/** How many steps of the key it is from one pitch to another. */
export const stepsBetween = (from: number, to: number, key: Key): number => stepOf(toKey(to, key), key) - stepOf(toKey(from, key), key);

/*
 * How much each step of the octave belongs to a key, as listeners judged it:
 * the major and minor profiles of Krumhansl and Kessler (1982).
 */
const PROFILES = {
    major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
} as const;

/** How alike two rows of twelve are, -1 to 1. */
function alike(a: readonly number[], b: readonly number[]): number {
    const mean = (row: readonly number[]) => row.reduce((sum, value) => sum + value, 0) / row.length;
    const [ma, mb] = [mean(a), mean(b)];
    let [both, aa, bb] = [0, 0, 0];
    for (let i = 0; i < a.length; i++) {
        const [da, db] = [a[i]! - ma, b[i]! - mb];
        both += da * db;
        aa += da * da;
        bb += db * db;
    }
    return aa && bb ? both / Math.sqrt(aa * bb) : 0;
}

/** How much likelier another key must be before the one found earlier gives way, so that it does not flicker while notes are put in. */
const SURE = 0.06;

/**
 * How much a sound outside its scale speaks against a key. By their profile
 * alone Am, G, F, G are G major, whose own F is a sharp one. The step below the
 * root is at home in minor too: the E major of a song in A minor.
 */
const OUTSIDE = 1.5;

/** The key a song is most likely in, by how long each pitch is heard; `was` is what was found before. Fewer than three different ones say nothing. */
export function findKey(notes: Iterable<{ pitch: number; durTick: number }>, was: Key | null = null): Key | null {
    const heard = Array.from({ length: 12 }, () => 0);
    for (const { pitch, durTick } of notes) heard[pitchClass(pitch)]! += durTick;
    if (heard.filter(Boolean).length < 3) return null;
    const all = heard.reduce((sum, ticks) => sum + ticks, 0);
    let best: Key | null = null;
    let most = -Infinity;
    for (const mode of ['major', 'minor'] as const) for (let root = 0; root < 12; root++) {
        const steps = heard.map((_, step) => heard[(root + step) % 12]!);
        const outside = steps.reduce((sum, ticks, step) => (INTERVALS[mode].includes(step) || (mode === 'minor' && step === 11) ? sum : sum + ticks), 0) / all;
        const likely = alike(PROFILES[mode], steps) - OUTSIDE * outside + (was?.root === root && was.mode === mode ? SURE : 0);
        if (likely > most) [best, most] = [{ root, mode }, likely];
    }
    return best;
}

/** Chords stand on every other step of seven: a scale of five borrows them from the one it is part of. */
const forChords = ({ root, mode }: Key): Key => ({ root, mode: mode === 'majorPentatonic' ? 'major' : mode === 'minorPentatonic' ? 'minor' : mode });

const stacked = (root: number, size: number, key: Key): number[] => Array.from({ length: size }, (_, index) => (index ? stepInKey(root, index * 2, key) : root)).filter((pitch, index, all) => !all.slice(0, index).includes(pitch));

/**
 * The next chord on what is held. One note becomes the key's triad on it, which
 * turns over twice (`'turn'`, see {@link invertChord}), then with a seventh, with
 * a ninth, and the one note again. A chord of the player's own only turns over.
 */
export function nextChord(pitches: readonly number[], key: Key): number[] | 'turn' | null {
    const own = forChords(key);
    const held = [...new Set(pitches)].sort((a, b) => a - b);
    const [root] = held;
    if (root === undefined) return null;
    if (held.length === 1) return stacked(root, 3, own);
    if (held.length > 3 && held.length < 6 && stacked(root, held.length, own).join() === held.join()) return held.length === 4 ? stacked(root, 5, own) : [root];
    // Turned over twice, its root is the middle one of three.
    const [low, middle, high] = held as [number, number, number];
    const seventh = held.length === 3 && stacked(middle - 12, 3, own).join() === [middle - 12, high - 12, low].join();
    return seventh ? stacked(middle - 12, 4, own) : 'turn';
}

/** The same chord with its lowest note on top; once every note was there, it is back where it began. `from` to `to`, note by note. */
export function invertChord(pitches: readonly number[], key: Key): Map<number, number> {
    const held = [...new Set(pitches)].sort((a, b) => a - b);
    if (held.length < 2 || held[0]! + 12 > 127) return new Map();
    const up = held.map((pitch, index) => (index ? pitch : pitch + 12));
    const sorted = [...up].sort((a, b) => a - b);
    // Stacked in thirds from its own root again: a whole octave up, so it goes back down.
    const whole = stacked(sorted[0]!, sorted.length, forChords(key)).join() === sorted.join() ? 12 : 0;
    return new Map(held.map((pitch, index) => [pitch, up[index]! - whole]));
}

/**
 * A chord put down again from another lowest note: by the steps of the key when
 * both lie in it, so that each stays a chord of the song, else note for note.
 */
export function chordFrom(pitches: readonly number[], lowest: number, key: Key | null): number[] {
    const held = [...new Set(pitches)].sort((a, b) => a - b);
    const low = held[0] ?? lowest;
    const own = key && forChords(key);
    const fits = own && [...held, lowest].every((pitch) => inKey(pitch, own));
    const wide = held.map((pitch) => lowest + pitch - low);
    if (wide.some((pitch) => pitch > 127)) return wide.filter((pitch) => pitch <= 127);
    return fits ? held.map((pitch) => stepInKey(lowest, stepsBetween(low, pitch, own), own)) : wide;
}
