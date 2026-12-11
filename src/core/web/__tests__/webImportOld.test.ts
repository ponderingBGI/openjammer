/**
 * Finding the song this browser kept before the core, without changing it.
 */

import { describe, expect, it } from 'vitest';
import { IMPORTED, oldSong, oldSongWaiting } from '../webImportOld';

const node = (id: string) => ({ id, type: 'oscillator', position: { x: 0, y: 0 }, data: {} });
const edge = { id: 'e', sourceNodeId: 'a', sourcePortId: 'out', targetNodeId: 'b', targetPortId: 'in' };

/** Old local storage, read only: any write would throw. */
function old(keys: Record<string, unknown>) {
    const text = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    return (key: string) => text[key] ?? null;
}

describe('the old song', () => {
    it('is the canvas the old app kept as it was edited, named by its backup', () => {
        const get = old({
            'openjammer-graph-v2': { state: { nodes: [['a', node('a')], ['b', node('b')]], connections: [['e', edge]] }, version: 2 },
            'openjammer-emergency-backup': { nodes: [node('x')], edges: [], projectName: ' Night set ' },
        });
        expect(oldSong(get)).toEqual({ name: 'Night set', graph: { nodes: [node('a'), node('b')], edges: [edge] } });
        expect(oldSongWaiting(get)).toBe(true);
    });

    it('is the backup when the canvas is empty or unreadable', () => {
        const get = old({ 'openjammer-graph-v2': '{torn', 'openjammer-emergency-backup': { nodes: [node('x')], edges: [edge] } });
        expect(oldSong(get)).toEqual({ name: 'Old song', graph: { nodes: [node('x')], edges: [edge] } });
    });

    it('is the arrangement alone when the canvas is empty, but not an arrangement with no tracks', () => {
        const arrangement = { name: 'Song', tempoBpm: 120, graph: { nodes: [], edges: [] }, tracks: [{ id: 't1', name: 'Keys', clips: [] }] };
        const get = old({ 'openjammer-graph-v2': { state: { nodes: [], connections: [] } }, 'openjammer-emergency-backup': { nodes: [], edges: [], arrangement, projectName: 'Sketch' } });
        expect(oldSong(get)).toEqual({ name: 'Sketch', graph: { nodes: [], edges: [] }, arrangement });
        expect(oldSongWaiting(get)).toBe(true);
        const bare = old({ 'openjammer-emergency-backup': { nodes: [], edges: [], arrangement: { ...arrangement, tracks: [] } } });
        expect(oldSong(bare)).toBeNull();
        expect(oldSongWaiting(bare)).toBe(false);
    });

    it('is not offered when there is none, an empty one, or it was brought in', () => {
        expect(oldSong(old({}))).toBeNull();
        expect(oldSong(old({ 'openjammer-graph-v2': { state: { nodes: [], connections: [] } } }))).toBeNull();
        expect(oldSongWaiting(old({ 'openjammer-graph-v2': { state: { nodes: [['a', node('a')]] } }, [IMPORTED]: '1' }))).toBe(false);
    });
});
