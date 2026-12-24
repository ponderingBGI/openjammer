/**
 * What the page's project bar and the songs' sheets can do (`showProject`): a tab
 * that does not hold the project's lock writes nothing, not even its name.
 * And what writes the project (`projectSavers`): a sound that was not written
 * keeps it `Not saved` until it is.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSavers, showProject, startOnTouch } from '../webCore';
import { useWebProject } from '../webProjectStore';
import { ProjectWriter, spilledProject, startText, unspillProject, type ProjectChoice, type SaveState } from '../webProjects';
import { Recipe } from '../../../steps/recipe';
import { useSteps } from '../../../steps/view';
import type { StepKeeper } from '../../../steps/keeper';
import { useInk } from '../../../song/ink';
import { memory } from './memoryStorage';

async function shown(readOnly: boolean) {
    const store = memory();
    const meta = await store.storage.create('Wobble');
    const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly, recent: [meta], steps: '' };
    showProject(project, new Map(), []);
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

describe('opening another project', () => {
    async function failing() {
        const store = memory();
        const meta = await store.storage.create('Wobble');
        const other = await store.storage.create('Other');
        store.failWith(() => 'QuotaExceededError: the disk is full');
        const writer = new ProjectWriter(store.storage, meta.id, () => {});
        const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [other], steps: '' };
        showProject(project, new Map([[meta.id, writer]]), []);
        writer.keep({ patch: ['1@p set a.b 1'], layout: [] });
        await writer.drained();
        return { store, meta, other, writer };
    }

    it('stays on this project when its last edits can be neither written nor kept for the next tab', async () => {
        const { meta, other, writer } = await failing();
        // The setup's local storage stand-in, full for the one write this tries.
        vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
            throw new Error('QuotaExceededError');
        });
        await expect(useWebProject.getState().actions!.open(other.id)).rejects.toThrow(/could not be written/);
        // The edit still waits, to go with the next write.
        expect(writer.unwritten()).toBe('p 1@p set a.b 1\n');
        expect(spilledProject(meta.id)).toBeNull();
    });

    it('keeps the last edits for the next tab when they cannot be written, and goes', async () => {
        const { meta, other } = await failing();
        await useWebProject.getState().actions!.open(other.id);
        expect(spilledProject(meta.id)).toBe('p 1@p set a.b 1\n');
        unspillProject(meta.id);
    });
});

describe('projectSavers', () => {
    it('keeps the project unsaved while a sound is not written, though the log is, and writes it with a later edit', async () => {
        const store = memory();
        const meta = await store.storage.create('Wobble');
        const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [meta], steps: '' };
        const said: Array<[SaveState, string | undefined]> = [];
        const { writer, desk } = projectSavers(project, (state, why) => said.push([state, why]));
        const bytes = new Uint8Array(64).fill(3);
        const hash = 'ab'.repeat(32);
        // A sample too large for what is left: the blob is refused, the log is not.
        const write = store.storage.writeBlob;
        store.storage.writeBlob = async () => {
            throw new Error('QuotaExceededError: the disk is full');
        };
        await desk.put(hash, bytes);
        writer!.keep({ patch: ['1@p set a.b 1'], layout: [] });
        await writer!.drained();
        await desk.retry();
        expect(store.logs.get(meta.id)).toBe('p 1@p set a.b 1\n');
        expect(said[said.length - 1]).toEqual(['unsaved', 'QuotaExceededError: the disk is full']);
        expect(store.blobsOf(meta.id).size).toBe(0);
        // Room again: the next edit's write takes the sound with it, and only then is the project saved.
        store.storage.writeBlob = write;
        writer!.keep({ patch: ['2@p set a.b 2'], layout: [] });
        await writer!.drained();
        await desk.retry();
        expect(store.blobsOf(meta.id).get(hash)).toEqual(bytes);
        expect(said[said.length - 1]).toEqual(['saved', undefined]);
    });

    it('writes nothing in a read-only tab', async () => {
        const store = memory();
        const meta = await store.storage.create('Wobble');
        const project: ProjectChoice = { storage: store.storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: true, recent: [meta], steps: '' };
        const { writer, desk } = projectSavers(project, () => {});
        expect(writer).toBeNull();
        await desk.put('ab'.repeat(32), new Uint8Array(4));
        expect(store.blobsOf(meta.id).size).toBe(0);
    });
});

describe('startOnTouch', () => {
    function suspended() {
        const context = { state: 'suspended' as AudioContextState, resume: vi.fn(() => Promise.resolve()) };
        return context;
    }

    it('asks for the sound at once, and again on a tap\'s pointerup, touchend and click, where a finger gives the page activation', () => {
        const context = suspended();
        const target = new EventTarget();
        const stop = startOnTouch(context, () => undefined, target as unknown as Window);
        expect(context.resume).toHaveBeenCalledTimes(1);
        for (const name of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) target.dispatchEvent(new Event(name));
        expect(context.resume).toHaveBeenCalledTimes(6);
        stop();
        target.dispatchEvent(new Event('pointerup'));
        expect(context.resume).toHaveBeenCalledTimes(6);
    });

    it('asks nothing of a context that already plays, and says when the browser answered', async () => {
        const context = suspended();
        const said = vi.fn();
        const target = new EventTarget();
        startOnTouch(context, said, target as unknown as Window);
        await Promise.resolve();
        await Promise.resolve();
        expect(said).toHaveBeenCalledTimes(1);
        context.state = 'running';
        target.dispatchEvent(new Event('click'));
        expect(context.resume).toHaveBeenCalledTimes(1);
    });
});

describe('leaving a project', () => {
    async function left(steps = 0, idle: () => Promise<void> = async () => {}) {
        const { storage } = memory();
        const [meta, other] = [await storage.create('New song'), await storage.create('Other')];
        await storage.writeNote(meta.id, 'start.json', startText({ patch: '', layout: '', example: true }));
        const project: ProjectChoice = { storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [other], steps: '' };
        const keeper = { recipe: new Recipe(), idle: vi.fn(idle) };
        for (let id = 1; id <= steps; id++) keeper.recipe.add({ k: 'step', id, t: id, says: 'Move Keys', lines: ['layout set keys.x 3'] });
        useSteps.setState({ keeper: keeper as unknown as StepKeeper });
        showProject(project, new Map(), []);
        vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, replace: () => {} } as unknown as Location);
        try {
            await useWebProject.getState().actions!.open(other.id);
        } finally {
            vi.restoreAllMocks();
            useSteps.setState({ keeper: null });
        }
        expect(keeper.idle).toHaveBeenCalledOnce();
        return (await storage.list()).map(({ name }) => name).sort();
    }

    it('takes a new one that was only looked at along', async () => {
        expect(await left()).toEqual(['Other']);
    });

    it('keeps one with an edit in it, one that could not be looked through, and one with something played', async () => {
        expect(await left(1)).toEqual(['New song', 'Other']);
        expect(await left(0, () => Promise.reject(new Error('the engine is gone')))).toEqual(['New song', 'Other']);
        useInk.setState({ phrases: [{}] as never });
        expect(await left()).toEqual(['New song', 'Other']);
        useInk.setState({ phrases: [] });
    });
});

describe('throwing a project away', () => {
    it('takes it off the list until it is brought back, or opened from the set', async () => {
        const { storage } = memory();
        const [meta, other] = [await storage.create('Here'), await storage.create('Other')];
        showProject({ storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [other], steps: '' }, new Map(), []);
        const { throwAway, bringBack } = useWebProject.getState().actions!;
        const names = () => [useWebProject.getState().recent, useWebProject.getState().thrown].map((list) => list.map(({ name }) => name));
        await throwAway(other.id);
        expect(names()).toEqual([[], ['Other']]);
        await bringBack(other.id);
        expect(names()).toEqual([['Other'], []]);
        await expect(useWebProject.getState().actions!.open('nowhere')).rejects.toThrow('no longer kept here');
    });
});
