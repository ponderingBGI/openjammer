import type { Location } from '../../song/types';

const BARS_ROW = 30;
const SECTIONS_ROW = 22;

/** The ruler is one row of bars; the names of a song's parts get theirs above it once there are any. */
export function rulerHeight(sections: readonly Location[]): number {
    return BARS_ROW + (sections.length ? SECTIONS_ROW : 0);
}
