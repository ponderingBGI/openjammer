/**
 * A line of a track's level in the song's numbers. A line here goes straight
 * in decibels, and in a DAWproject straight in what the sound is multiplied
 * by, so a fade between two points gets points of its own on the way: 3 dB
 * apart, the two lines are never further than 0.2 dB from each other.
 */

import { between as needless } from '../envelope';
import { dbFromGain, gainFromDb, TRACK_GAIN_MIN_DB } from '../automation';
import type { AutomationPoint, ClipEnvelopePoint } from '../types';

const STEP_DB = 3;

/** The levels between two, `STEP_DB` apart. */
function between(from: number, to: number): number[] {
    const steps = Math.ceil(Math.abs(to - from) / STEP_DB);
    return Array.from({ length: Math.max(0, steps - 1) }, (_, n) => from + ((to - from) * (n + 1)) / steps);
}

/** Points with those that `ways` gives between each and the next. */
function along(points: readonly AutomationPoint[], ways: (a: AutomationPoint, b: AutomationPoint) => AutomationPoint[]): AutomationPoint[] {
    return points.flatMap((point, at) => {
        const next = points[at + 1];
        return next && next.tick > point.tick ? [point, ...ways(point, next)] : [point];
    });
}

/** Points in decibels as gains; `steps` when each holds until the next. */
export function gainsOf(points: readonly AutomationPoint[], steps: boolean): AutomationPoint[] {
    const all = steps ? points : along(points, (a, b) => between(a.value, b.value).map((value) => ({ tick: Math.round(a.tick + ((b.tick - a.tick) * (value - a.value)) / (b.value - a.value)), value })));
    return all.map(({ tick, value }) => ({ tick, value: gainFromDb(value) }));
}

/** Points in gains as decibels, silence at the bottom of the fader. */
export function levelsOf(points: readonly AutomationPoint[], steps: boolean): AutomationPoint[] {
    const all = steps ? points : along(points, (a, b) => between(dbFromGain(a.value), dbFromGain(b.value)).map((db) => {
        const value = gainFromDb(Math.max(TRACK_GAIN_MIN_DB, db));
        return { tick: Math.round(a.tick + ((b.tick - a.tick) * (value - a.value)) / (b.value - a.value)), value };
    }));
    return all.map(({ tick, value }) => ({ tick, value: dbFromGain(value) }));
}

/** How many straight lines stand for one whose cube root is straight, between two of its cube roots. What was made of such steps is not cut again. */
const rootSteps = (from: number, to: number): number => Math.ceil(Math.abs(to - from) / 0.1 - 1e-3);

/** The line of a clip's gain, whose cube root goes straight, with points on the way close enough that the gain may: never further off than 0.1 dB where it is heard. */
export function swellsOf(line: readonly ClipEnvelopePoint[]): AutomationPoint[] {
    return line.flatMap(({ tick, gain }, at) => {
        const here = { tick, value: gain };
        const next = line[at + 1];
        if (!next || next.tick <= tick) return [here];
        const [from, to] = [Math.cbrt(gain), Math.cbrt(next.gain)];
        const steps = rootSteps(from, to);
        return [here, ...Array.from({ length: Math.max(0, steps - 1) }, (_, n) => ({ tick: tick + ((next.tick - tick) * (n + 1)) / steps, value: (from + ((to - from) * (n + 1)) / steps) ** 3 }))];
    });
}

/** The other way: a line whose gain goes straight between its points, as one of a clip's, with no point that its neighbours say already. */
export function swellFrom(points: readonly AutomationPoint[]): ClipEnvelopePoint[] {
    const all = points.flatMap(({ tick, value }, at): ClipEnvelopePoint[] => {
        const here = { tick, gain: value };
        const next = points[at + 1];
        if (!next || next.tick <= tick) return [here];
        const [from, to] = [Math.cbrt(value), Math.cbrt(next.value)];
        const steps = rootSteps(from, to);
        return [here, ...Array.from({ length: Math.max(0, steps - 1) }, (_, n) => {
            const gain = (from + ((to - from) * (n + 1)) / steps) ** 3;
            return { tick: tick + ((next.tick - tick) * (gain - value)) / (next.value - value), gain };
        })];
    });
    const kept: ClipEnvelopePoint[] = [];
    for (const [at, point] of all.entries()) {
        const [before, next] = [kept.at(-1), all[at + 1]];
        if (!before || !next || !needless(before, point, next)) kept.push(point);
    }
    return kept;
}
