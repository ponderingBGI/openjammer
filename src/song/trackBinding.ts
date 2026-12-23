// src/song/trackBinding.ts — whether a track plays anything: its `ref` names a
// node of the song's graph (on the core, the instrument its timeline.track node
// is wired to). The lane's chip and the transport's message ask the same thing.

import type { Arrangement } from './types';

/**
 * Is this track pointing at a node that will actually sound? The chip, the
 * transport's error message and the lane header all ask the same question of the
 * same field, so they can never disagree about which tracks are unbound.
 */
export function trackIsBound(arr: Arrangement, track: { ref: string }): boolean {
    return arr.graph.nodes.some((node) => node.ref === track.ref);
}

/** Every track in the song that has no voice yet, in song order. */
export function unboundTracks(arr: Arrangement): { name: string; ref: string }[] {
    return arr.tracks
        .filter((track) => !trackIsBound(arr, track))
        .map((track) => ({ name: track.name ?? track.ref, ref: track.ref }));
}
