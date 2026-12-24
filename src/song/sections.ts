/**
 * The parts of a song: a verse, a chorus. A section goes on to its own end, to
 * the next section, or to the end of the song, and can be carried as a whole.
 */

import { arrangementLengthTicks, barToTick, type Timebase } from './time';
import type { Arrangement, Location } from './types';

export interface SectionSpan {
    location: Location;
    fromTick: number;
    toTick: number;
}

/** The sections in the order they are heard, and how far each goes. */
export function sectionSpans(locations: readonly Location[], songEnd: number): SectionSpan[] {
    const sections = locations.filter(({ kind }) => kind === 'section').sort((a, b) => a.startTick - b.startTick);
    return sections.map((location, index) => ({
        location,
        fromTick: location.startTick,
        toTick: location.endTick ?? sections[index + 1]?.startTick ?? Math.max(songEnd, location.startTick + 1),
    }));
}

/**
 * Where a section can go: between two others, to either end of the song, and to
 * a bar where the song has no sections.
 */
export function placesFor(spans: readonly SectionSpan[], { fromTick, toTick }: Pick<SectionSpan, 'fromTick' | 'toTick'>, songEnd: number, tb: Timebase, copy = false): number[] {
    const places = new Set([0, songEnd, fromTick]);
    for (const span of spans) for (const tick of [span.fromTick, span.toTick]) places.add(tick);
    for (let bar = 2, tick = barToTick(tb, bar); tick < songEnd; tick = barToTick(tb, ++bar)) if (!spans.some((span) => tick > span.fromTick && tick < span.toTick)) places.add(tick);
    return [...places].filter((tick) => tick <= songEnd && (copy ? tick <= fromTick || tick >= toTick : tick <= fromTick || tick > toTick)).sort((a, b) => a - b);
}

/** Where a stretch begins once it was carried to `atTick`. */
export const beginsAt = ({ fromTick, toTick }: Pick<SectionSpan, 'fromTick' | 'toTick'>, atTick: number, copy = false): number => (copy || atTick <= fromTick ? atTick : atTick - (toTick - fromTick));

/** The parts whose ends something may wait for, in ticks (`nextLine`): the sections, and the loop while it is on. */
export function partsOf(arrangement: Arrangement, looping: boolean): { from: number; to: number }[] {
    const parts = sectionSpans(arrangement.locations ?? [], arrangementLengthTicks(arrangement)).map(({ fromTick: from, toTick: to }) => ({ from, to }));
    const loop = looping ? arrangement.locations?.find(({ kind }) => kind === 'loop') : undefined;
    if (loop?.endTick !== undefined) parts.push({ from: loop.startTick, to: loop.endTick });
    return parts;
}
