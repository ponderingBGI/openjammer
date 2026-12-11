/**
 * A track plays something when its `ref` names a node of the song's graph; on
 * the core that graph lists the instruments the tracks' nodes are wired to
 * (`core/coreSong.ts`). The lane's chip and the transport's message read this.
 */

import { describe, expect, it } from 'vitest';
import { trackIsBound, unboundTracks } from '../trackBinding';
import type { Arrangement } from '../types';

const song: Arrangement = {
    name: 'Two tracks',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [{ ref: 'piano', type: 'instrument' }], connections: [] },
    tracks: [
        { id: 'a', name: 'Keys', ref: 'piano', clips: [] },
        { id: 'b', ref: 'nothing-yet', clips: [] },
    ],
};

describe('which tracks play something', () => {
    it('a track whose ref names a node of the graph is bound', () => {
        expect(trackIsBound(song, song.tracks[0]!)).toBe(true);
        expect(trackIsBound(song, song.tracks[1]!)).toBe(false);
    });

    it('the unbound ones, in song order, by name or else by ref', () => {
        expect(unboundTracks(song)).toEqual([{ name: 'nothing-yet', ref: 'nothing-yet' }]);
        expect(unboundTracks({ ...song, graph: { nodes: [], connections: [] } })).toEqual([
            { name: 'Keys', ref: 'piano' },
            { name: 'nothing-yet', ref: 'nothing-yet' },
        ]);
    });
});
