/**
 * A returning visitor's work on the page's engine: the song this browser kept
 * on the old engine comes in by itself, once, and the old data is only read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kind } from '../../protocol';
import { useCoreRuntime } from '../../coreRuntime';
import { useLogStore } from '../../../store/logStore';
import type { CoreGraphBinding } from '../../coreGraph';
import { showProject } from '../webCore';
import { carryOldSong } from '../webCoreMode';
import { IMPORTED } from '../webImportOld';
import { useWebProject } from '../webProjectStore';
import type { ProjectChoice } from '../webProjects';
import { memory } from './memoryStorage';

const OLD = 'openjammer-graph-v2';
const kept = JSON.stringify({ state: { nodes: [['a', { id: 'a', type: 'oscillator', position: { x: 0, y: 0 }, data: {} }]], connections: [] }, version: 2 });
const free = (_name: string, then: (held: boolean) => Promise<void>) => then(true);

async function opened(readOnly = false) {
    const store = memory();
    const meta = await store.storage.create('Song 1');
    const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly, recent: [meta], versions: '', logBytes: 0 };
    showProject(project, null, null, [], []);
    return store;
}

let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useWebProject.setState({ name: null, save: null, actions: null, oldSong: false });
    const kinds = new Map<string, Kind>([['audio.out', { id: 'audio.out', dir: null, in: [], out: [] }]]);
    useCoreRuntime.setState({ binding: { session: { kinds } } as unknown as CoreGraphBinding });
    reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location);
});

afterEach(() => {
    vi.restoreAllMocks();
    useCoreRuntime.setState({ binding: null });
});

describe('the old song on the first open', () => {
    it('comes in by itself as a project of its own, once, and opens; the old data is left as it was', async () => {
        localStorage.setItem(OLD, kept);
        const store = await opened();
        expect(useWebProject.getState().oldSong).toBe(true);

        expect(await carryOldSong(false, free)).toBe(true);
        const projects = await store.storage.list();
        expect(projects.map((p) => p.name).sort()).toEqual(['Old song', 'Song 1']);
        const made = projects.find((p) => p.name === 'Old song')!;
        expect(JSON.parse(store.notes.get(`${made.id}/start.json`)!).summary).toBe('Imported');
        // The page opens it: the new project is the one remembered, by a reload.
        expect(reload).toHaveBeenCalledOnce();
        expect(localStorage.getItem(OLD)).toBe(kept);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();

        // The next open does not bring it again.
        await opened();
        expect(useWebProject.getState().oldSong).toBe(false);
        expect(await carryOldSong(false, free)).toBe(false);
        expect(reload).toHaveBeenCalledOnce();
    });

    it('does nothing with no old song, in a read-only tab, or when another tab holds the lock', async () => {
        const store = await opened();
        expect(await carryOldSong(false, free)).toBe(false);

        localStorage.setItem(OLD, kept);
        await opened(true);
        expect(await carryOldSong(true, free)).toBe(false);
        await opened();
        expect(await carryOldSong(false, (_name, then) => then(false))).toBe(false);
        // Brought in by another tab since this one opened.
        expect(await carryOldSong(false, free, () => false)).toBe(false);
        expect(reload).not.toHaveBeenCalled();
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Song 1']);
        expect(localStorage.getItem(IMPORTED)).toBeNull();
    });

    it('leaves the Old song chip to try again when it fails', async () => {
        localStorage.setItem(OLD, kept);
        await opened();
        useCoreRuntime.setState({ binding: null });
        expect(await carryOldSong(false, free)).toBe(false);
        expect(useWebProject.getState().oldSong).toBe(true);
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect(localStorage.getItem(OLD)).toBe(kept);
        expect(useLogStore.getState().entries.some((e) => e.scope === 'core' && e.message.startsWith('the old song was not brought in'))).toBe(true);
    });
});
