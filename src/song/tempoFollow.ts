/**
 * The beat of somebody who does not keep to one: where each beat was, in what
 * was played, where it gets slower and faster.
 *
 * Two things are found, one after the other. First which sixteenth each stroke
 * is on: of all the ways to read the strokes, the one is taken where each comes
 * about when the last few let one expect it, and more of them are on the beat
 * than beside it. Then how long each beat was: a line through the strokes that
 * bends as little as it can. A stroke that is only a little off its place does
 * not bend it, and one tempo going over into another does.
 */

import { create } from 'zustand';
import type { SongTempo } from './types';

const KEPT = 'openjammer.tempo-follows';

const readKept = (): boolean => {
    try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(KEPT) === 'on';
    } catch {
        return false;
    }
};

/** Whether the song goes along with the tempo of who plays. Off at first: most music keeps one. */
export const useTempoFollows = create<{ on: boolean }>(() => ({ on: readKept() }));

export function setTempoFollows(on: boolean): void {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(KEPT, on ? 'on' : 'off');
    } catch {
        // Ignore unavailable storage in headless/private contexts.
    }
    useTempoFollows.setState({ on });
}

/** The slowest and the fastest beat that is looked for, and the one most people mean. */
const SLOWEST = 50;
const FASTEST = 200;
const USUAL = 105;
/** Strokes nearer to each other than this are one, a chord that is rolled. */
const ROLLED_MS = 45;
/** What a stroke costs on the beat, and on the first, second and third sixteenth behind it. */
const BESIDE = [0, 0.65, 0.2, 0.65];
/** A stroke this much of a sixteenth off its place costs one. */
const LOOSE = 0.28;
/** How much of what a stroke is off is taken for the place of the beat, and for its tempo. */
const PLACE = 0.5;
const PACE = 0.6;
/** So many ways to read the strokes are followed at once. */
const WAYS = 160;
/** A pause longer than this many sixteenths says nothing of the tempo. */
const LONGEST = 64;
/** How hard the line through the strokes is to bend, against how far it may be off one of them. */
const STIFF = 2;

interface Way {
    /** The sixteenth of the last stroke, from the first on, and when that was. */
    at: number;
    ms: number;
    /** How long a sixteenth is now. */
    long: number;
    cost: number;
    before: Way | null;
}

/** The sixteenth each stroke is on, the first on 0. */
function placed(times: readonly number[]): number[] | null {
    let ways: Way[] = [];
    for (let bpm = SLOWEST; bpm <= FASTEST; bpm *= 1.025) ways.push({ at: 0, ms: times[0]!, long: 15_000 / bpm, cost: 2 * Math.abs(Math.log2(bpm / USUAL)), before: null });
    for (const ms of times.slice(1)) {
        const next = new Map<string, Way>();
        for (const way of ways) {
            const steps = (ms - way.ms) / way.long;
            for (const n of new Set([Math.floor(steps), Math.ceil(steps)])) {
                if (n < 1 || n > LONGEST) continue;
                const off = ms - way.ms - n * way.long;
                const at = way.at + n;
                // One that is a while after the last may be further off: the tempo went on changing meanwhile.
                const loose = LOOSE * way.long * Math.sqrt(1 + n / 5.5);
                const long = way.long + (PACE * off) / (n + 2.5);
                if (long > 15_000 / SLOWEST || long < 15_000 / FASTEST) continue;
                const cost = way.cost + Math.min(9, (off / loose) ** 2) + BESIDE[at % 4]!;
                const one: Way = { at, ms: way.ms + n * way.long + PLACE * off, long, cost, before: way };
                // Two that are at one place at about one tempo go on alike: the better one stays.
                const key = `${at} ${Math.round(Math.log2(long) * 40)}`;
                const there = next.get(key);
                if (!there || there.cost > cost) next.set(key, one);
            }
        }
        ways = [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, WAYS);
        if (!ways.length) return null;
    }
    const found: number[] = [];
    for (let way: Way | null = ways[0]!; way; way = way.before) found.push(way.at);
    return found.reverse();
}

/**
 * When each beat was, in milliseconds, the first with the first stroke, up to the one behind the last stroke.
 * `strokes` are when something was struck. Null where there is no beat to be found.
 */
export function beatsPlayed(strokes: readonly number[]): number[] | null {
    const all = [...strokes].sort((a, b) => a - b);
    const times = all.filter((ms, i) => i === 0 || ms - all[i - 1]! >= ROLLED_MS);
    if (times.length < 4) return null;
    const places = placed(times);
    if (!places) return null;
    const beats = Math.floor(places.at(-1)! / 4) + 2;
    if (beats < 3) return null;
    /*
     * The line T of beats that is least off the strokes, and bends least: the sum of (ms - T(place))², and of
     * STIFF · (T[k-1] - 2 T[k] + T[k+1])². It is two linear equations wide on each side of its middle.
     */
    const rows = Array.from({ length: beats }, () => [0, 0, 0, 0, 0]);
    const right = Array.from({ length: beats }, () => 0);
    const add = (row: number, column: number, value: number) => { rows[row]![column - row + 2]! += value; };
    for (const [i, ms] of times.entries()) {
        const k = Math.min(beats - 2, Math.floor(places[i]! / 4));
        const part = places[i]! / 4 - k;
        const weights = [[k, 1 - part], [k + 1, part]] as const;
        for (const [a, x] of weights) {
            right[a]! += x * ms;
            for (const [b, y] of weights) add(a, b, x * y);
        }
    }
    for (let k = 1; k < beats - 1; k++) {
        const bend = [[k - 1, 1], [k, -2], [k + 1, 1]] as const;
        for (const [a, x] of bend) for (const [b, y] of bend) add(a, b, STIFF * x * y);
    }
    for (let i = 0; i < beats; i++) {
        for (let j = i + 1; j <= Math.min(beats - 1, i + 2); j++) {
            const factor = rows[j]![i - j + 2]! / rows[i]![2]!;
            for (let k = i; k <= Math.min(beats - 1, i + 2); k++) add(j, k, -factor * rows[i]![k - i + 2]!);
            right[j]! -= factor * right[i]!;
        }
    }
    const line = Array.from({ length: beats }, () => 0);
    for (let i = beats - 1; i >= 0; i--) {
        let left = right[i]!;
        for (let k = i + 1; k <= Math.min(beats - 1, i + 2); k++) left -= rows[i]![k - i + 2]! * line[k]!;
        line[i] = left / rows[i]![2]!;
    }
    return line.every((ms, i) => Number.isFinite(ms) && (i === 0 || ms - line[i - 1]! > 60)) ? line : null;
}

/** The song's beat may be this far from the hand's before it changes its tempo: nobody hears it, and there are fewer to look at. */
const NEAR_MS = 18;

/** The tempo of what was played, from its first stroke on, and where in it a time is. */
export interface Pace {
    tempos: SongTempo[];
    /** The tick at so many milliseconds after the first stroke. */
    tickAt: (ms: number) => number;
}

/**
 * The tempos a song has to have to go along with what was played, as few as it takes, each from a beat on.
 * `strokes` are when something was struck. Null where there is no beat to be found.
 */
export function paceOf(strokes: readonly number[], ppq: number): Pace | null {
    const beats = beatsPlayed(strokes);
    if (!beats) return null;
    const zero = Math.min(...strokes);
    const parts: { beat: number; ms: number; long: number; bpm: number }[] = [];
    let [beat, ms] = [0, 0];
    while (beat < beats.length - 1) {
        let [end, bpm] = [beat, 0];
        for (let to = beat + 1; to < beats.length; to++) {
            // As a tempo is said and written.
            const said = Math.round((600_000 * (to - beat)) / (beats[to]! - zero - ms)) / 10;
            const fits = beats.slice(beat + 1, to + 1).every((at, i) => Math.abs(ms + ((i + 1) * 60_000) / said - (at - zero)) <= NEAR_MS);
            if (fits || !bpm) [end, bpm] = [to, said];
        }
        const long = 60_000 / bpm;
        parts.push({ beat, ms, long, bpm });
        ms += (end - beat) * long;
        beat = end;
    }
    return {
        tempos: parts.map(({ beat, bpm }) => ({ tick: beat * ppq, bpm })),
        tickAt: (at) => {
            const part = [...parts].reverse().find((part) => part.ms <= at) ?? parts[0]!;
            return Math.round((part.beat + (at - part.ms) / part.long) * ppq);
        },
    };
}
