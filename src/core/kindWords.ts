/**
 * What people call the things the engine has, for the field on the canvas: a
 * musician types "mic", "drums" or "tempo", not the name a kind was given.
 * Each word names its kind as its own name does (`Action.aka`), so Enter adds
 * it. A word that fits several kinds names each of them.
 */

import { fromCards } from './cards';
import { recordedOf, wordsOf } from './recorded';

/** By kind, separated by commas: a word can be two. */
const WORDS: Readonly<Record<string, string>> = {
    ...fromCards((card) => card.words),
};

const listed = (words: string) => words.split(',').map((word) => word.trim());

/** What people call a kind, beside its name: an instrument by the one table of them (`recorded.ts`). */
export function wordsForKind(kind: string): readonly string[] {
    const recorded = recordedOf(kind);
    if (recorded) return wordsOf(recorded);
    return WORDS[kind] ? listed(WORDS[kind]) : [];
}
