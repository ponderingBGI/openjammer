/**
 * Effects that only some clips go through: a clip names their nodes
 * (`through`), and the patch has each off (`core/docs/kinds.md`, "Taking an
 * effect out"), so the rest of the track is heard without it.
 */

import type { Arrangement, ArrangementClip } from './types';

/** Every clip that goes through the effect `node`. */
export function clipsThrough(arrangement: Arrangement | null | undefined, node: string): ArrangementClip[] {
    return arrangement?.tracks.flatMap((track) => track.clips.filter((clip) => clip.through?.includes(node))) ?? [];
}

/** Every name a clip gives an effect. One of a card that is gone counts: an undo brings the card back, and no other may answer to it. */
export function effectsNamed(arrangement: Arrangement | null | undefined): Set<string> {
    return new Set(arrangement?.tracks.flatMap((track) => track.clips.flatMap((clip) => clip.through ?? [])));
}
