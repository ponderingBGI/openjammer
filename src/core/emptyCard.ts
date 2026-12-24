/**
 * A card that plays a sound and has none yet. None of its dials does anything
 * then, so it is a place for a sound and nothing else (`SoundWell.tsx`), as
 * wide as it will be: the rest comes with the sound.
 */

import { PLAYED_ALONG } from './corePlugins';
import { portsFromCards } from './cards';
import { CORE_DRIVEN_KEY } from './nodeKeys';

const PLAYS = portsFromCards((card) => card.plays);

/** Whether a card of a kind is empty: `has` says whether an input is set, `driven` which have a cable. What a keyboard brings goes nowhere yet; any other cable is seen where it ends. */
export function emptyCard(kind: string, has: (port: string) => boolean, driven: () => readonly string[]): boolean {
    const plays = PLAYS[kind];
    if (!plays || [...plays].some(has)) return false;
    return driven().every((port) => port === 'notes' || PLAYED_ALONG.has(port));
}

/** The same for a node of the store. */
export const isEmptyCard = (kind: string, data: Readonly<Record<string, unknown>>): boolean =>
    emptyCard(kind, (port) => Boolean(data[port]), () => Object.keys((data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>));
