/**
 * What the page's project bar and File menu can do (`showProject`): a tab
 * that does not hold the project's lock writes nothing, not even its name.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { showProject } from '../webCore';
import { useWebProject } from '../webProjectStore';
import type { ProjectChoice } from '../webProjects';
import { memory } from './memoryStorage';

async function shown(readOnly: boolean) {
    const store = memory();
    const meta = await store.storage.create('Wobble');
    const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly, recent: [meta], versions: '', logBytes: 0 };
    showProject(project, null, null, [], []);
    return { store, meta };
}

beforeEach(() => {
    useWebProject.setState({ name: null, save: null, actions: null });
});

describe('showProject', () => {
    it('renames the project of the tab that holds it', async () => {
        const { store, meta } = await shown(false);
        await useWebProject.getState().actions!.rename('Bass line');
        expect(useWebProject.getState().name).toBe('Bass line');
        expect((await store.storage.list()).find((p) => p.id === meta.id)?.name).toBe('Bass line');
    });

    it('refuses to rename from a read-only tab, and writes nothing', async () => {
        const { store, meta } = await shown(true);
        expect(useWebProject.getState().save).toBe('readonly');
        await expect(useWebProject.getState().actions!.rename('Bass line')).rejects.toThrow('this project is open in another tab');
        expect(useWebProject.getState().name).toBe('Wobble');
        expect((await store.storage.list()).find((p) => p.id === meta.id)?.name).toBe('Wobble');
    });
});
