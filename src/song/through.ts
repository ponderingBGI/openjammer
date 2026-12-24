/**
 * Effects that only some clips go through: a clip names their nodes
 * (`through`), and the patch has each off (`core/docs/kinds.md`, "Taking an
 * effect out"), so the rest of the track is heard without it.
 */

import { songId } from '../core/coreSongNotes';
import type { Arrangement, ArrangementClip } from './types';

/** Every clip that goes through the effect `node`. */
export function clipsThrough(arrangement: Arrangement | null | undefined, node: string): ArrangementClip[] {
    return arrangement?.tracks.flatMap((track) => track.clips.filter((clip) => clip.through?.includes(node))) ?? [];
}

/** Every name a clip gives an effect. One of a card that is gone counts: an undo brings the card back, and no other may answer to it. */
export function effectsNamed(arrangement: Arrangement | null | undefined): Set<string> {
    return new Set(arrangement?.tracks.flatMap((track) => track.clips.flatMap((clip) => clip.through ?? [])));
}

const ON = '_on_';

/**
 * What stands for the effect `node` on the track `track`: an effect is on one
 * track, so a clip that goes to another goes through one there that is set the
 * same. All its clips there go through the same one. The core makes it
 * (`src/core/clipEffects.ts`), and takes it away when no clip is left on it.
 */
export function standIn(node: string, track: string): string {
    return `${rootOf(node)}${ON}${songId(track)}`;
}

/** The effect a stand-in was first made after, and any other as it is. */
export const rootOf = (node: string): string => (node.lastIndexOf(ON) > 0 ? node.slice(0, node.lastIndexOf(ON)) : node);

/** What a clip that goes from the track `from` to `to` goes through there. */
export const throughOn = (through: readonly string[] | undefined, from: string, to: string): string[] | undefined => (from === to ? through?.slice() : through?.map((node) => standIn(node, to)));
