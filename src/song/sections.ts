/**
 * The parts of a song: a verse, a chorus. A section goes on to its own end, to
 * the next section, or to the end of the song, and can be carried as a whole.
 */

import { arrangementLengthTicks } from './time';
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

/** The parts whose ends something may wait for, in ticks (`nextLine`): the sections, and the loop while it is on. */
export function partsOf(arrangement: Arrangement, looping: boolean): { from: number; to: number }[] {
    const parts = sectionSpans(arrangement.locations ?? [], arrangementLengthTicks(arrangement)).map(({ fromTick: from, toTick: to }) => ({ from, to }));
    const loop = looping ? arrangement.locations?.find(({ kind }) => kind === 'loop') : undefined;
    if (loop?.endTick !== undefined) parts.push({ from: loop.startTick, to: loop.endTick });
    return parts;
}
