/**
 * What a clip plays of its source, and where in the song.
 *
 * A clip is a window onto its source: from `sourceStart`, for its length. One
 * with a `round` is a loop: it plays the `round` ticks from there again and
 * again for its length, and begins `into` the first. The engine plays the same
 * rounds (`rounds` in `core/oj-timeline/src/song.rs`); whoever draws a clip,
 * cuts it or writes notes into it asks here.
 */

import { partOfLine } from './envelope';
import { sourceDelta } from './time';
import type { Arrangement, ArrangementClip, ArrangementNote, ClipFade } from './types';

type Window = Pick<ArrangementClip, 'startTick' | 'lengthTick' | 'sourceStart' | 'round' | 'into'>;

/** As many as the engine plays. */
const MOST_ROUNDS = 4096;

/** One time a clip plays its source through, in ticks of the song. */
export interface Round {
    /** Where its first tick falls, which can lie before the clip. */
    origin: number;
    /** What of it the clip lets through. */
    from: number;
    to: number;
}

/** A tick on a circle of `round` ticks. */
export const wrap = (tick: number, round: number): number => ((tick % round) + round) % round;

/** The length of the source a clip plays, in ticks. */
export const lengthOfRound = (clip: Pick<Window, 'round' | 'lengthTick'>): number => clip.round ?? clip.lengthTick;

const firstOrigin = (clip: Window): number => clip.startTick - (clip.round ? wrap(clip.into ?? 0, clip.round) : 0);

/** The rounds of a clip, one after another; one that does not repeat has one. */
export function roundsOf(clip: Window): Round[] {
    const end = clip.startTick + clip.lengthTick;
    const long = lengthOfRound(clip);
    const rounds: Round[] = [];
    for (let origin = firstOrigin(clip); origin < end && rounds.length < MOST_ROUNDS; origin += long) {
        rounds.push({ origin, from: Math.max(origin, clip.startTick), to: Math.min(origin + long, end) });
    }
    return rounds;
}

/** The round a tick of the song falls in. */
export function roundAt(clip: Window, tick: number): Round {
    const end = clip.startTick + clip.lengthTick;
    const long = lengthOfRound(clip);
    const first = firstOrigin(clip);
    const origin = clip.round ? first + Math.floor((tick - first) / long) * long : first;
    return { origin, from: Math.max(origin, clip.startTick), to: Math.min(origin + long, end) };
}

/** The tick of its notes that sounds at a tick of the song. */
export const tickInSource = (clip: Window, tick: number): number => (clip.sourceStart ?? 0) + tick - roundAt(clip, tick).origin;

/** One time a note is heard, in ticks of the song. */
export interface Heard {
    tick: number;
    endTick: number;
    /** What lies between the note's own tick and the song's, this time. */
    shift: number;
}

/** Each time a clip lets a note through, cut where its round or its window ends. */
export function heardOf(note: Pick<ArrangementNote, 'tick' | 'durTick'>, clip: Window, rounds = roundsOf(clip)): Heard[] {
    const heard: Heard[] = [];
    for (const { origin, from, to } of rounds) {
        const shift = origin - (clip.sourceStart ?? 0);
        const tick = Math.max(from, note.tick + shift);
        const endTick = Math.min(to, note.tick + note.durTick + shift);
        if (endTick > tick) heard.push({ tick, endTick, shift });
    }
    return heard;
}

/** A fade that fits in a clip of `lengthTick`. */
export const shorter = (fade: ClipFade, lengthTick: number): ClipFade => (fade.lengthTick > lengthTick ? { ...fade, lengthTick } : fade);

/**
 * The part of a clip between two ticks of the song, as a clip of its own. It
 * may be longer than the clip too: a loop goes on, and another shows more of
 * its source. What lies inside one round does not repeat any more. The line of its
 * gain is cut with it, and a fade is where the clip itself begins or ends.
 */
export function partOf(arrangement: Arrangement, clip: ArrangementClip, from: number, to: number): ArrangementClip {
    const { sourceStart = 0, round, into: _, envelope, fadeIn, fadeOut, ...rest } = clip;
    const part: ArrangementClip = { ...rest, startTick: from, lengthTick: to - from };
    const origin = roundAt(clip, from).origin;
    const loops = round !== undefined && to > origin + round;
    const start = loops ? sourceStart : sourceStart + sourceDelta(arrangement, clip.sourceId, origin, from - origin);
    if (start) part.sourceStart = start;
    if (loops) {
        part.round = round;
        if (from > origin) part.into = from - origin;
    }
    const line = partOfLine(envelope, from - clip.startTick, to - clip.startTick);
    if (line) part.envelope = line;
    if (fadeIn && from <= clip.startTick) part.fadeIn = shorter(fadeIn, part.lengthTick);
    if (fadeOut && to >= clip.startTick + clip.lengthTick) part.fadeOut = shorter(fadeOut, part.lengthTick);
    return part;
}

/** How often a clip plays its round, counted from where the first begins. */
export const timesOf = (clip: Window): number => (clip.startTick + clip.lengthTick - firstOrigin(clip)) / lengthOfRound(clip);

/** A clip pulled out to a tick of the song: what it played once comes again and again, and never less than once. */
export function pulledTo(arrangement: Arrangement, clip: ArrangementClip, end: number): ArrangementClip {
    const round = lengthOfRound(clip);
    const once = firstOrigin(clip) + round;
    return partOf(arrangement, { ...clip, round }, clip.startTick, Math.max(once, Math.min(end, once + (MOST_ROUNDS - 1) * round)));
}

/** The seam between two rounds, or the end of the first, that is nearest to a tick. */
export function seamNear(clip: Window, tick: number): number {
    const [first, round] = [firstOrigin(clip), lengthOfRound(clip)];
    return first + Math.max(1, Math.round((tick - first) / round)) * round;
}

/** The window of a clip, all of it said, for `setClipWindow`. */
export const windowOf = ({ startTick, lengthTick, sourceStart = 0, round, into }: ArrangementClip): Window => ({ startTick, lengthTick, sourceStart, round, into });
