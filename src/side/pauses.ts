/**
 * Where one song of a side ends and the next one begins.
 *
 * Between two songs a record is as quiet as its groove: quieter than anything
 * beside it, for a second or more. Songs fade out, have quiet middles and
 * follow each other without a pause too, so every quiet place gets a mark for
 * how much of a pause it is. Where the sleeve is known, how long its songs are
 * says which of these places are the ends of songs (`cutBySleeve`).
 */

import { LEVELS } from './sound';

/** A quiet place, in seconds, and how sure it is that a song ends there, 0 to 1. */
export interface Pause {
    from: number;
    to: number;
    sure: number;
}
/** The songs of a side: each begins where the one before ends. */
export interface Cuts {
    /** Where the first song begins and the last one ends. */
    from: number;
    to: number;
    /** Where the songs between them begin. */
    at: readonly number[];
}

/** A pause lasts this long at least, in seconds. */
const LEAST = 0.6;
/** What is beside a pause is listened to for so long. */
const BESIDE = 15;
/** So much quieter than what is beside it a place may be a pause, and so much is surely one, in decibels. */
const MAYBE = 6;
const SURELY = 26;
/** Louder than the groove by less than this is still the groove. */
const GROOVE = 9;
/** Without a sleeve no song is shorter than this. */
const SHORTEST = 45;
/** Two songs begin so far from each other at least, whatever the sleeve says. */
const APART = 2;
/** A song begins so long before its first sound, and ends so long after its last. */
const BEFORE = 0.4;
const AFTER = 1;

const mean = (of: Float32Array, from: number, to: number) => {
    let sum = 0;
    for (let n = from; n < to; n++) sum += of[n]!;
    return sum / Math.max(1, to - from);
};
/** How loud the louder part of a stretch is. */
function loudOf(of: Float32Array, from: number, to: number): number {
    const some = of.slice(Math.max(0, from), Math.min(of.length, to)).sort();
    return some[Math.floor(some.length * 0.7)] ?? -120;
}

/** The quiet places of a side, and where its music begins and ends. */
export function pausesOf(quiet: Float32Array): { pauses: Pause[]; from: number; to: number } {
    const long = Math.round(LEAST * LEVELS);
    const count = Math.max(1, quiet.length - long);
    // The level of each short stretch: one loud moment is no music, one quiet moment no pause.
    const smooth = new Float32Array(count);
    for (let n = 0; n < count; n++) smooth[n] = mean(quiet, n, n + long);
    // Before the needle is down there is less than the groove, and as it lands more: only what lies between loud music is asked.
    const loud = loudOf(quiet, 0, quiet.length);
    let [first, last] = [0, count - 1];
    while (first < last && smooth[first]! < loud - 10) first++;
    while (last > first && smooth[last]! < loud - 10) last--;
    let groove = loud;
    for (let n = first; n <= last; n++) groove = Math.min(groove, smooth[n]!);
    // From there back to where it was the groove for a while: a song may begin softly.
    const music = Math.min(groove + GROOVE, loud - 12);
    const rests = Math.round(1.5 * LEVELS);
    for (let still = 0, n = first; n >= 0 && still < rests; n--) {
        if (quiet[n]! > music) [first, still] = [n, 0];
        else still++;
    }
    for (let still = 0, n = last; n < quiet.length && still < rests; n++) {
        if (quiet[n]! > music) [last, still] = [n, 0];
        else still++;
    }

    const pauses: Pause[] = [];
    const wide = BESIDE * LEVELS;
    const near = 3 * LEVELS;
    for (let n = first + near; n < Math.min(count, last - near); n++) {
        const here = smooth[n]!;
        // The quietest of what is near.
        let least = true;
        for (let m = Math.max(first, n - near); m < Math.min(count, n + near) && least; m++) least = smooth[m]! > here || (smooth[m] === here && m >= n);
        if (!least) continue;
        const deep = Math.min(loudOf(quiet, n - wide, n), loudOf(quiet, n + long, n + long + wide)) - here;
        if (deep < MAYBE) continue;
        const edge = here + Math.min(6, deep / 3);
        let [from, to] = [n, n + long];
        while (from > first && (quiet[from - 1]! <= edge || quiet[from - 2]! <= edge)) from--;
        while (to < last && (quiet[to]! <= edge || quiet[to + 1]! <= edge)) to++;
        // A middle that is only quiet is louder than the groove.
        const over = Math.max(0, here - groove - 3) / 20;
        const lasting = Math.min(1, (to - from) / LEVELS / 1.2);
        const sure = Math.max(0, Math.min(1, (deep - MAYBE) / (SURELY - MAYBE)) * (0.4 + 0.6 * lasting) - over);
        pauses.push({ from: from / LEVELS, to: to / LEVELS, sure });
    }
    return { pauses, from: Math.max(0, first / LEVELS - BEFORE), to: Math.min(quiet.length, last + 1 + AFTER * LEVELS) / LEVELS };
}

/** Where the song after a pause begins. */
const after = ({ from, to }: Pause) => Math.max(from, to - BEFORE);

/** The songs of a side of which nothing is known. */
export function cutByPauses({ pauses, from, to }: ReturnType<typeof pausesOf>): Cuts {
    const at: number[] = [];
    for (const pause of pauses.filter(({ sure }) => sure >= 0.5).sort((a, b) => b.sure - a.sure)) {
        const here = after(pause);
        if ([from, to, ...at].every((other) => Math.abs(other - here) >= SHORTEST)) at.push(here);
    }
    return { from, to, at: at.sort((a, b) => a - b) };
}

/**
 * The songs of a side whose lengths are known, in their order, and how badly
 * they fit, 0 being best. A record turns a little fast or slow, and a sleeve
 * counts the pauses to a song or does not.
 */
export function cutBySleeve({ pauses, from, to }: ReturnType<typeof pausesOf>, lengths: readonly number[]): { cuts: Cuts; off: number } {
    const wrong = (seconds: number, length: number) => {
        const beside = Math.max(0, Math.abs(seconds - length) - 1) / (2 + 0.012 * length);
        return Math.min(beside * beside, 25);
    };
    /** Where a cut may be: in a pause, or where the lengths alone say. */
    const places = pauses.map((pause) => ({ at: after(pause), costs: 1.5 * (1 - pause.sure) }));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    let so = 0;
    for (const length of lengths.slice(0, -1)) {
        so += length;
        places.push({ at: from + (so / total) * (to - from), costs: 4 });
    }
    places.sort((a, b) => a.at - b.at);
    /** The best way to have ended a song at each place, and the place the one before ended at. */
    let best = places.map(({ at, costs }) => ({ off: wrong(at - from, lengths[0]!) + costs, way: [at] }));
    if (lengths.length === 1) return { cuts: { from, to, at: [] }, off: wrong(to - from, lengths[0]!) };
    for (const length of lengths.slice(1, -1)) {
        best = places.map(({ at, costs }, n) => {
            let [off, way]: [number, number[]] = [Infinity, []];
            for (let m = 0; m < n; m++) {
                // Two places may lie in one pause.
                if (at - places[m]!.at < APART) continue;
                const now = best[m]!.off + wrong(at - places[m]!.at, length);
                if (now < off) [off, way] = [now, best[m]!.way];
            }
            return { off: off + costs, way: [...way, at] };
        });
    }
    let [off, way]: [number, readonly number[]] = [Infinity, []];
    for (const one of best) {
        const now = one.off + wrong(to - one.way.at(-1)!, lengths.at(-1)!);
        if (now < off) [off, way] = [now, one.way];
    }
    return { cuts: { from, to, at: way }, off: off / lengths.length };
}

/** From where to where each song is written: what is only groove after it is left out. */
export function songsOf({ from, to, at }: Cuts, pauses: readonly Pause[]): Array<{ from: number; to: number }> {
    const begins = [from, ...at];
    return begins.map((start, n) => {
        const end = begins[n + 1] ?? to;
        const pause = pauses.find((one) => one.from < end && one.to >= end && one.sure > 0.3);
        return { from: start, to: pause ? Math.min(end, Math.max(start, pause.from) + AFTER) : end };
    });
}
