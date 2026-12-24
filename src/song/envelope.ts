/**
 * The line a clip's gain follows along the clip: points a hand puts on it, each
 * with what the clip's gain is multiplied by there, at ticks from the clip's
 * start. Two of them on one tick are a step. Between two the cube root goes
 * straight from one to the other, which is how it is drawn (`placeOfGain`) and
 * how the engine plays it (`Swell` in `core/oj-timeline`).
 */

import { timebase } from './time';
import type { Arrangement, ArrangementClip, ClipEnvelopePoint } from './types';
import type { Verb } from './verbs';

type Line = readonly ClipEnvelopePoint[];

/** The most a gain is multiplied by. */
const MOST = 4;

/** What the gain is multiplied by `tick` ticks into the clip. On a step it is what comes after. */
export function swellAt(line: Line | undefined, tick: number): number {
    if (!line?.length) return 1;
    const next = line.findIndex((point) => point.tick > tick);
    if (next <= 0) return line.at(next)!.gain;
    const [a, b] = [line[next - 1]!, line[next]!];
    const [from, to] = [Math.cbrt(a.gain), Math.cbrt(b.gain)];
    return (from + (to - from) * (tick - a.tick) / (b.tick - a.tick)) ** 3;
}

/** The line of the part of a clip from `from` to `to`, ticks from the clip's start: at a cut it is as loud as it was there. */
export function partOfLine(line: Line | undefined, from: number, to: number): ClipEnvelopePoint[] | undefined {
    if (!line?.length) return undefined;
    const part = line.filter(({ tick }) => tick >= from && tick <= to);
    if (line[0]!.tick < from && part[0]?.tick !== from) part.unshift({ tick: from, gain: swellAt(line, from) });
    if (line.at(-1)!.tick > to && part.at(-1)?.tick !== to) part.push({ tick: to, gain: swellAt(line, to) });
    return part.map(({ tick, gain }) => ({ tick: tick - from, gain }));
}

/**
 * The edit that gives a clip the line `line`, whose points multiply `own`. A
 * point may be four times as loud as the clip and no more: where one is to be
 * louder, the clip itself is, and the other points are as much lower.
 */
export function drawn(clip: ArrangementClip, own: number, line: Line): Verb[] {
    const clipId = clip.id!;
    const over = Math.max(1, ...line.map(({ gain }) => gain / MOST));
    const gain = own * over;
    return [
        ...(gain === (clip.gain ?? 1) ? [] : [{ kind: 'setClipGain', clipId, gain: gain === 1 ? undefined : gain } as const]),
        { kind: 'setClipEnvelope', clipId, envelope: line.length ? line.map((point) => (over === 1 ? point : { ...point, gain: point.gain / over })) : undefined },
    ];
}

/** Whether `b` says nothing that its neighbours do not. */
const between = (a: ClipEnvelopePoint, b: ClipEnvelopePoint, c: ClipEnvelopePoint): boolean =>
    c.tick > a.tick && Math.abs(Math.cbrt(swellAt([a, c], b.tick)) - Math.cbrt(b.gain)) < 1e-3 && b.tick > a.tick && b.tick < c.tick;

/** How long the way is from one level to the next, in seconds: too short to hear, and no click. */
const WAY = 0.01;

/**
 * What plays from `fromTick` to `toTick` of the song in a clip, as loud as
 * `gainOf` says of the gain it has now; the rest of the clip stays as it is. The
 * way there is over where the part begins, and back where it ends, so that a
 * beat on either edge is as loud as it should be from the start.
 */
export function levelledPart(song: Arrangement, clip: ArrangementClip, fromTick: number, toTick: number, gainOf: (gain: number) => number): Verb[] {
    const clipId = clip.id!;
    const [from, to] = [Math.max(0, fromTick - clip.startTick), Math.min(clip.lengthTick, toTick - clip.startTick)];
    const { gain = 1 } = clip;
    if (from === 0 && to === clip.lengthTick) {
        // All of it: the line keeps its shape.
        const next = gainOf(gain);
        return next === gain ? [] : [{ kind: 'setClipGain', clipId, gain: next === 1 ? undefined : next }];
    }
    const { ppq, tempoBpm } = timebase(song);
    const way = Math.max(1, Math.min(Math.floor((to - from) / 2), Math.round((WAY * ppq * tempoBpm) / 60)));
    // A silent clip has only its line to say how loud a part of it is.
    const own = gain || 1;
    const line = gain ? clip.envelope : [{ tick: 0, gain: 0 }];
    const was = (tick: number) => swellAt(line, tick);
    const loud = (by: number) => Math.min(MOST, gainOf(own * by)) / own;
    /** Every place the line has a point at, and those the part needs. */
    const edges = [...(from ? [Math.max(0, from - way), from] : [from]), ...(to < clip.lengthTick ? [to - way, to] : [to])];
    const points = [
        ...(line ?? []).filter(({ tick }) => !edges.includes(tick)),
        ...edges.map((tick) => ({ tick, gain: was(tick) })),
    ].sort((a, b) => a.tick - b.tick).map(({ tick, gain: by }) => ({ tick, gain: tick >= from && (tick < to || to === clip.lengthTick) ? loud(by) : by }));
    // What the edges put in goes again where it says nothing.
    const kept = points.filter((point, at) => !(edges.includes(point.tick) && points[at - 1] && points[at + 1] && between(points[at - 1]!, point, points[at + 1]!)));
    const flat = kept.every((point) => Math.abs(point.gain - 1) < 1e-6);
    return drawn(clip, own, flat ? [] : kept);
}
