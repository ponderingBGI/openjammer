/**
 * U6 — a fresh track is unbound, and pointing it at a node binds it.
 *
 * A track's `ref` names the node in the song's own graph that voices it. A
 * track drawn by hand carries the literal string `'track-1'` over an empty
 * graph, so it plays nothing until its ref is repointed with `setTrackRef`,
 * one reversible edit.
 */

import { describe, it, expect } from 'vitest';
import { trackIsBound, unboundTracks } from '../trackBinding';
import { applyVerbs } from '../verbs';
import type { Arrangement } from '../types';

function freshSong(): Arrangement {
    return {
        name: 'Untitled song',
        tempoBpm: 120,
        ppq: 960,
        timeSignature: [4, 4],
        graph: { nodes: [], connections: [] },
        tracks: [{ id: 'track-1', name: 'Track 1', ref: 'track-1', clips: [] }],
    };
}

describe('an unbound track', () => {
    it('is what a freshly drawn track IS', () => {
        const song = freshSong();
        expect(trackIsBound(song, song.tracks[0]!)).toBe(false);
        expect(unboundTracks(song)).toEqual([{ name: 'Track 1', ref: 'track-1' }]);
    });

    it('stops being one the moment it is bound', () => {
        const song = freshSong();
        const { next } = applyVerbs(song, [
            { kind: 'addGraphNode', node: { ref: 'voice', type: 'instrument' } },
            { kind: 'setTrackRef', trackId: 'track-1', ref: 'voice' },
        ]);
        expect(trackIsBound(next, next.tracks[0]!)).toBe(true);
        expect(unboundTracks(next)).toEqual([]);
    });
});

describe('the setTrackRef verb on its own', () => {
    it('inverts to the ref the track had before', () => {
        const song = freshSong();
        const { next, inverse } = applyVerbs(song, [{ kind: 'setTrackRef', trackId: 'track-1', ref: 'voice' }]);
        expect(next.tracks[0]!.ref).toBe('voice');
        expect(inverse).toEqual([{ kind: 'setTrackRef', trackId: 'track-1', ref: 'track-1' }]);
    });

    it('refuses an empty ref — a binding to nothing is the bug, not the fix', () => {
        expect(() => applyVerbs(freshSong(), [{ kind: 'setTrackRef', trackId: 'track-1', ref: '' }])).toThrow();
    });
});
