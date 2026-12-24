/**
 * Names that nothing new takes: a step of the project made a node or a clip
 * of that name once (`src/steps`), and it may come back, when the step is
 * put back or what deleted it is taken out. Two of one name would become one.
 */

import { songId } from './coreSongNotes';

let kept: ReadonlySet<string> = new Set();

const AS_WRITTEN: ReadonlyMap<string, string> = new Map();

/** Keep these names free, as the engine writes them, also those the set gets later, and none that were kept before. */
export function keepFree(names: ReadonlySet<string>): void {
    kept = names;
}

/** How the name of a node inside a kind stands among the names. */
export const nameWithin = (kind: string, name: string): string => `${kind}/${name}`;

/** Whether a name is kept, as the engine writes it or as the arrangement does: at the top, or inside the kind `within`. */
export const isKeptFree = (name: string, within?: string): boolean =>
    within === undefined ? kept.has(name) || kept.has(songId(name, AS_WRITTEN)) : kept.has(nameWithin(within, name));
