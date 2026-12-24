// src/song/trackBinding.ts — whether a track plays anything: its `ref` names a
// node of the song's graph (on the core, the instrument its timeline.track node
// is wired to). The lane's chip and the transport's message ask the same thing.

import { useGraphStore } from '../store/graphStore';
import { hearsOthers } from './groups';
import type { Arrangement } from './types';

/**
 * Is this track pointing at a node that will actually sound? The chip, the
 * transport's error message and the lane header all ask the same question of the
 * same field, so they can never disagree about which tracks are unbound. A track
 * made this moment plays the card it names already, before the engine has wired
 * it and the song's graph lists it. A group plays the tracks in it, and an effect they share what they let go there.
 */
export function trackIsBound(arr: Arrangement, track: { id?: string; ref: string }): boolean {
    return hearsOthers(arr.tracks, track.id ?? track.ref) || arr.graph.nodes.some((node) => node.ref === track.ref) || (track.ref !== track.id && useGraphStore.getState().nodes.has(track.ref));
}

/** Every track in the song that has no voice yet, in song order. */
export function unboundTracks(arr: Arrangement): { name: string; ref: string }[] {
    return arr.tracks
        .filter((track) => !trackIsBound(arr, track))
        .map((track) => ({ name: track.name ?? track.ref, ref: track.ref }));
}
