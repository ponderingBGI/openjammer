/** A clip played backwards, and how loud the loudest place of one is: what is worked out of it without its sound. */

import { swellAt } from './envelope';
import type { OpResult } from './ops';
import { lengthOfRound, wrap } from './rounds';
import { STRIPS, turnedOver } from './strips';
import { sourceDelta } from './time';
import type { Arrangement, ArrangementClip } from './types';
import type { Verb } from './verbs';

/** The part of its sound that `clip` plays, in the sound's frames: of a loop, one round. */
export function framesHeard(arrangement: Arrangement, clip: ArrangementClip): { from: number; to: number } {
    const from = Math.round(clip.sourceStart ?? 0);
    return { from, to: from + Math.max(1, sourceDelta(arrangement, clip.sourceId, clip.startTick, lengthOfRound(clip))) };
}

/** How loud the loudest place of `clip` is at a gain of one, along the line drawn on it: `peaks` are the highest samples of equal parts of what it plays. */
export function loudestOf(clip: ArrangementClip, peaks: ArrayLike<number>): number {
    const round = lengthOfRound(clip);
    const into = clip.into ?? 0;
    let most = 0;
    for (let origin = -into; origin < clip.lengthTick; origin += round) {
        for (let part = 0; part < peaks.length; part++) {
            const tick = origin + ((part + 0.5) / peaks.length) * round;
            if (tick >= 0 && tick < clip.lengthTick) most = Math.max(most, peaks[part]! * swellAt(clip.envelope, tick));
        }
    }
    return most;
}

/** The verbs that have `clip` play the sound `sourceId`, in which what it plays lies backwards from the frame `sourceStart` on: its fades, its line and its round are turned round with it. */
export function turnedRound(clip: ArrangementClip, sourceId: string, sourceStart: number): Verb[] {
    const clipId = clip.id!;
    return [
        { kind: 'setClipSource', clipId, sourceId, sourceStart },
        ...(clip.round ? [{ kind: 'setClipWindow', clipId, into: intoRound(clip) } as const] : []),
        ...(clip.fadeIn || clip.fadeOut ? [{ kind: 'setClipFades', clipId, fadeIn: clip.fadeOut, fadeOut: clip.fadeIn } as const] : []),
        ...(clip.envelope ? [{ kind: 'setClipEnvelope', clipId, envelope: clip.envelope.map(({ tick, gain }) => ({ tick: clip.lengthTick - tick, gain })).reverse() } as const] : []),
    ];
}

/** How far into its round a loop begins when it is played from its end. */
const intoRound = (clip: ArrangementClip): number => wrap(-(clip.into ?? 0) - clip.lengthTick, lengthOfRound(clip));

/**
 * The notes `noteIds` played from the last to the first between two ticks of their source, or in the time they take
 * themselves. Their bends and vibrato are turned round with them, unless another note is heard there that stays.
 */
export function notesTurnedRound(arrangement: Arrangement, noteIds: ReadonlySet<string>, between?: readonly [from: number, to: number]): OpResult {
    const notes = Object.values(arrangement.sources ?? {}).flatMap((source) => (source.kind === 'midi' ? source.notes.filter(({ id }) => noteIds.has(id!)) : []));
    const [from, to] = between ?? [Math.min(...notes.map(({ tick }) => tick)), Math.max(...notes.map(({ tick, durTick }) => tick + durTick))];
    const moved = notes.flatMap(({ id, tick, durTick }): Verb[] => {
        if (tick < from || tick >= to) return [];
        // What rings on over the end is cut there, for nothing comes before the start.
        const long = Math.min(durTick, to - tick);
        const at = from + to - tick - long;
        return at === tick && long === durTick ? [] : [{ kind: 'editNote', noteId: id!, patch: { tick: at, durTick: long } }];
    });
    const bent = Object.values(arrangement.sources ?? {}).flatMap((source): Verb[] => {
        if (source.kind !== 'midi' || !(source.bend || source.wheel) || !source.notes.some(({ id }) => noteIds.has(id!))) return [];
        if (source.notes.some(({ id, tick, durTick }) => !noteIds.has(id!) && tick < to && tick + durTick > from)) return [];
        const lines = turnedOver({ ...(source.bend && { bend: source.bend }), ...(source.wheel && { wheel: source.wheel }) }, from, to);
        return STRIPS.flatMap((strip): Verb[] => (lines[strip] ? [{ kind: 'setSourceStrip', sourceId: source.id, strip, points: lines[strip] }] : []));
    });
    return { verbs: [...moved, ...bent] };
}

/** The verb that lets a loop of notes begin where it ended. */
export const loopTurnedRound = (clip: ArrangementClip): Verb[] => (clip.round ? [{ kind: 'setClipWindow', clipId: clip.id!, into: intoRound(clip) }] : []);
