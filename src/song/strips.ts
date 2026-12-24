/**
 * The two strips beside the keys, how far they were pushed while notes were
 * played: the pitch bend and the mod wheel. Where they went is a line of
 * points, straight from one to the next. A phrase that is still ink has one of
 * its own (`ink.ts`), and a source of the song keeps it with its notes, in its
 * own ticks, so that it goes wherever they go. The engine plays it
 * (`strips` in `core/oj-timeline/src/song.rs`).
 */

import type { AutomationPoint, MidiSource } from './types';

/** Named as the outputs of a keyboard and the inputs of an instrument are. */
export const STRIPS = ['bend', 'wheel'] as const;
export type Strip = (typeof STRIPS)[number];
/** What each strip did; one that is not said was not moved. */
export type StripLines = Pick<MidiSource, Strip>;
type Line = readonly AutomationPoint[];

/** A strip that moves again after this many ticks rested until then. */
const RESTED = 60;
/** How far off the way a strip went the line drawn of it may be. */
const NEAR = 0.004;
/** How many pixels one quiver of a vibrato is drawn in. */
const QUIVER = 9;

/** Where a strip is at `tick` of its line; at rest when it has none. */
export function stripAt(line: Line | undefined, tick: number): number {
    if (!line?.length) return 0;
    // Asked for every other pixel of a clip that is drawn.
    let [before, after] = [-1, line.length];
    while (after - before > 1) {
        const middle = (before + after) >> 1;
        if (line[middle]!.tick < tick) before = middle;
        else after = middle;
    }
    const [a, b] = [line[before], line[after]];
    if (!a || !b) return (a ?? b)!.value;
    return a.value + (b.value - a.value) * ((tick - a.tick) / (b.tick - a.tick));
}

/** How far above its key a note bent by these lines is drawn at `tick`, in semitones: two at the most, and it quivers along `x`, in pixels, where the wheel is up. */
export const drawnAbove = (lines: StripLines, tick: number, x: number): number =>
    2 * stripAt(lines.bend, tick) + stripAt(lines.wheel, tick) * Math.sin(2 * Math.PI * x / QUIVER) / 2;

/** The way a strip went, now that it is pushed to `value`. It stood at `was` before there was a line. */
export function pushed(line: Line | undefined, tick: number, value: number, was = 0): Line {
    const way = line?.length ? [...line] : [{ tick: 0, value: was }];
    const last = way.at(-1)!;
    if (tick <= last.tick) way.pop();
    else if (tick - last.tick > RESTED) way.push({ tick: tick - 1, value: last.value });
    way.push({ tick: Math.max(tick, last.tick), value: Math.round(value * 1000) / 1000 });
    return way;
}

/** The same way with as few points as draw it. */
function fewer(line: Line): AutomationPoint[] {
    const kept: AutomationPoint[] = [];
    // The stretches still to look at, the first on top: a long way is no deep recursion.
    const open: [number, number][] = [[0, line.length - 1]];
    while (open.length) {
        const [from, to] = open.pop()!;
        const [first, last] = [line[from]!, line[to]!];
        let [furthest, off] = [0, NEAR];
        for (let i = from + 1; i < to; i++) {
            const { tick, value } = line[i]!;
            const far = Math.abs(value - first.value - (last.value - first.value) * ((tick - first.tick) / (last.tick - first.tick)));
            if (far > off) [furthest, off] = [i, far];
        }
        if (furthest) open.push([furthest, to], [from, furthest]);
        else kept.push(first);
    }
    return [...kept, ...(line.length > 1 ? [line.at(-1)!] : [])];
}

/** What of a line lies from `from` to `to`, its ticks counted from `from`. */
function part(line: Line, from: number, to: number): AutomationPoint[] {
    return [
        { tick: 0, value: stripAt(line, from) },
        ...line.flatMap(({ tick, value }) => (tick > from && tick < to ? [{ tick: tick - from, value }] : [])),
        { tick: to - from, value: stripAt(line, to) },
    ];
}

/** One stretch of a phrase, and the tick of the source it is written at. */
export interface Stretch {
    from: number;
    to: number;
    at: number;
}

/**
 * The lines of a source with what the hand did in `played` written into them,
 * one stretch after another. What lies around a stretch stays, and a strip that
 * was not moved leaves the source's own line alone. With no `source` it is a new
 * one: a strip that is held at the end stays there for what rings on.
 */
export function written(source: StripLines | null, played: StripLines | undefined, stretches: readonly Stretch[]): StripLines {
    const lines: { [strip in Strip]?: AutomationPoint[] } = {};
    for (const strip of STRIPS) {
        const way = played?.[strip];
        if (!way) continue;
        let line: Line = source?.[strip] ?? [];
        for (const { from, to, at: start } of stretches) {
            if (to <= from) continue;
            const end = start + to - from;
            line = [
                ...line.filter(({ tick }) => tick < start - 1),
                ...(start > 0 ? [{ tick: start - 1, value: stripAt(line, start - 1) }] : []),
                ...part(way, from, to).map(({ tick, value }) => ({ tick: Math.round(start + tick), value })),
                ...(source ? [{ tick: end + 1, value: stripAt(line, end + 1) }, ...line.filter(({ tick }) => tick > end + 1)] : []),
            ];
        }
        lines[strip] = line.some(({ value }) => value !== 0) ? fewer(line) : [];
    }
    return lines;
}

/** The lines of a source that begins with this: only of the strips that were moved in it. */
export const begun = (played: StripLines | undefined, ...stretches: readonly Stretch[]): StripLines =>
    Object.fromEntries(Object.entries(written(null, played, stretches)).filter(([, line]) => line.length));

/** The lines, their ticks turned into others that come in the same order. */
export function moved(lines: StripLines | undefined, tickOf: (tick: number) => number): StripLines | undefined {
    return lines && Object.fromEntries(Object.entries(lines).map(([strip, line]) => [strip, line!.map(({ tick, value }) => ({ tick: Math.round(tickOf(tick)), value }))]));
}

/** The lines from `tick` on, which is their first tick now; before their own first they stood as they do there. */
export function from(lines: StripLines | undefined, tick: number): StripLines | undefined {
    return lines && Object.fromEntries(Object.entries(lines).map(([strip, line]) => [strip, [{ tick: 0, value: stripAt(line, tick) }, ...line!.flatMap((point) => (point.tick > tick ? [{ ...point, tick: point.tick - tick }] : []))]]));
}

/** Where a phrase that lies from `start` to `end` goes round a loop of `length`: a stretch for each round, the last over those before. */
export function roundsWritten(start: number, end: number, length: number): Stretch[] {
    const found: Stretch[] = [];
    for (let round = Math.floor(start / length) * length; round < end; round += length) {
        const [begins, ends] = [Math.max(start, round), Math.min(end, round + length)];
        found.push({ from: begins - start, to: ends - start, at: begins - round });
    }
    return found;
}

/** The lines with what they do from `start` to `end` done from the last to the first. */
export function turnedOver(lines: StripLines, start: number, end: number): StripLines {
    const back = Object.fromEntries(Object.entries(lines).map(([strip, line]) => [strip, line!.map(({ tick, value }) => ({ tick: start + end - tick, value })).reverse()]));
    return written(lines, back, [{ from: start, to: end, at: start }]);
}
