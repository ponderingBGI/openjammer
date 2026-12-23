import type { Arrangement } from './types';

/**
 * The song the first clip or the first take starts: one track. Its `ref` names
 * nothing yet; the patch gives it its instrument (`core/coreSong.ts`).
 */
export function emptySong(): Arrangement {
    return {
        name: 'Untitled song',
        tempoBpm: 120,
        ppq: 960,
        timeSignature: [4, 4],
        graph: { nodes: [], connections: [] },
        tracks: [{ id: 'track-1', name: 'Track 1', ref: 'track-1', clips: [] }],
    };
}
