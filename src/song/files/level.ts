/**
 * A line of a track's level in the song's numbers. A line here goes straight
 * in decibels, and in a DAWproject straight in what the sound is multiplied
 * by, so a fade between two points gets points of its own on the way: 3 dB
 * apart, the two lines are never further than 0.2 dB from each other.
 */

import { dbFromGain, gainFromDb, TRACK_GAIN_MIN_DB } from '../automation';
import type { AutomationPoint } from '../types';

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
