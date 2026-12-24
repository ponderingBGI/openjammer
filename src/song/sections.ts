/**
 * The parts of a song: a verse, a chorus. A section goes on to its own end, to
 * the next section, or to the end of the song, and can be carried as a whole.
 */

import type { Location } from './types';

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
