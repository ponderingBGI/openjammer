/**
 * Names that nothing new takes: while a project stands at an earlier step,
 * the steps that wait make nodes and clips of these names when they apply
 * again (`src/steps`), and two of one name would become one.
 */

import { arrangementId } from './coreSongNotes';

let kept: ReadonlySet<string> = new Set();

/** Keep these names free, as the engine writes them, and none that were kept before. */
export function keepFree(names: ReadonlySet<string>): void {
    kept = new Set([...names, ...[...names].map(arrangementId)]);
}

export const isKeptFree = (name: string): boolean => kept.has(name);
