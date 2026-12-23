import type { Arrangement } from './types';

/**
 * The song before there is one, and the one the first clip, take or Play
 * starts: one track, named after the instrument it plays. Its `ref`
 * says which that is, when the canvas has one (`core/coreSong.ts`).
 */
export function emptySong(name = 'Track 1', instrument = 'track-1', also?: string[]): Arrangement {
    return {
        name: 'Untitled song',
        tempoBpm: 120,
        ppq: 960,
        timeSignature: [4, 4],
        graph: { nodes: [], connections: [] },
        tracks: [{ id: 'track-1', name, ref: instrument, ...(also?.length ? { also } : {}), clips: [] }],
    };
}
