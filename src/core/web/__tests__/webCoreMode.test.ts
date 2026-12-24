/**
 * A returning visitor's work on the page's engine: the song this browser kept
 * on the old engine comes in by itself, once, before the page opens a
 * project, so it opens on it; one that comes late never moves the page under
 * the person's hands. The old data is only read.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Kind } from '../../protocol';
import { useCoreRuntime } from '../../coreRuntime';
import { useLogStore } from '../../../store/logStore';
import type { CoreGraphBinding } from '../../coreGraph';
import { showProject } from '../webCore';
import { carryOldSong, CARRY_WAIT_MS, type CarryParts, type OpenPage } from '../webCoreMode';
import { CARRIED, IMPORTED, bringOldSongOnce, importOldSong, oldSongWaiting } from '../webImportOld';
import { useWebProject } from '../webProjectStore';
import { REMEMBERED, chooseProject, rememberProject, rememberedProject, type ProjectChoice, type ProjectWriter } from '../webProjects';
import type { ProjectMeta, ProjectStorage } from '../webStorage';
import { memory } from './memoryStorage';

const OLD = 'openjammer-graph-v2';
const kept = JSON.stringify({ state: { nodes: [['a', { id: 'a', type: 'oscillator', position: { x: 0, y: 0 }, data: {} }]], connections: [] }, version: 2 });
const KINDS = new Map<string, Kind>([['audio.out', { id: 'audio.out', dir: null, in: [], out: [] }]]);
const kinds = async () => KINDS;
const never = new Promise<never>(() => {});

/** This browser's parts, on a storage in memory; the wait for the old song never ends unless a test says so. */
function parts(storage: ProjectStorage, more: Partial<CarryParts> = {}): CarryParts {
    return {
        waiting: () => oldSongWaiting(),
        storage: async () => storage,
        bring: (into, known) => importOldSong(into, known),
        lock: (_name, then) => then(true),
        remember: rememberProject,
        wait: () => never,
        ...more,
    };
}

/** The page's engine start, choosing its project as `startWebCore` does: the example only when there is none. */
const choose = (storage: ProjectStorage) =>
    chooseProject({ storage: async () => storage, example: { name: 'Wobble', patch: '' }, remembered: rememberedProject, remember: rememberProject, lock: async () => true });

/** The page with a project open, as `startWebCore` shows it. */
function show(storage: ProjectStorage, meta: ProjectMeta) {
    const project: ProjectChoice = { storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [], versions: '', logBytes: 0 };
    showProject(project, null, null, [], []);
}

let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useWebProject.setState({ name: null, save: null, actions: null, oldSong: false });
    useCoreRuntime.setState({ binding: { session: { kinds: KINDS } } as unknown as CoreGraphBinding });
    reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload, replace: reload } as unknown as Location);
});

afterEach(() => {
    vi.restoreAllMocks();
    useCoreRuntime.setState({ binding: null });
});

describe('the old song, before the page opens a project', () => {
    it('is brought in first, so the page opens on it: no example made, no reload; once; the old data left as it was', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();

        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('opened');
        const choice = await choose(store.storage);
        expect(choice.meta?.name).toBe('Old song');
        expect(choice.firstSummary).toBe('Imported');
        // The only project: the example was never made for this visitor, so it is in no list.
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Old song']);
        expect(reload).not.toHaveBeenCalled();
        expect(localStorage.getItem(OLD)).toBe(kept);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();

        // The next open does not bring it again.
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('none');
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Old song']);
    });

    it('does nothing with no old song, when another tab holds the lock or brought it in, or when storage is refused or the kinds cannot be read', async () => {
        const store = memory();
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('none');

        localStorage.setItem(OLD, kept);
        expect(await carryOldSong(kinds, never, parts(store.storage, { lock: (_name, then) => then(false) }))).toBe('none');
        let asked = 0;
        // Brought in by another tab while this one waited for the lock.
        expect(await carryOldSong(kinds, never, parts(store.storage, { waiting: () => ++asked === 1 }))).toBe('none');
        expect(await carryOldSong(kinds, never, parts(store.storage, { storage: () => Promise.reject(new Error('no storage in a private window')) }))).toBe('none');
        expect(await carryOldSong(() => Promise.reject(new Error('no worker')), never, parts(store.storage))).toBe('none');

        // The page then opens as it would have: the example, usable, and the chip to try again.
        expect((await store.storage.list()).map((p) => p.name)).toEqual([]);
        expect((await choose(store.storage)).meta?.name).toBe('Wobble');
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect(localStorage.getItem(OLD)).toBe(kept);
        expect(useLogStore.getState().entries.some((e) => e.scope === 'core' && e.message.startsWith('the old song was not brought in: no storage'))).toBe(true);
        expect(reload).not.toHaveBeenCalled();
    });
});

/** An import held until the test lets it go, and a wait that is over at once. */
async function late(acted: boolean) {
    localStorage.setItem(OLD, kept);
    const store = memory();
    let go: () => void = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    const waits: number[] = [];
    let page: (open: OpenPage) => void = () => {};
    const opened = new Promise<OpenPage>((resolve) => (page = resolve));
    const said = await carryOldSong(kinds, opened, parts(store.storage, {
        bring: async (into, known) => {
            await held;
            return importOldSong(into, known);
        },
        wait: async (ms) => void waits.push(ms),
    }));
    expect(said).toBe('later');
    expect(waits).toEqual([CARRY_WAIT_MS]);
    // The page opened what it had: the example.
    const first = await choose(store.storage);
    expect(first.meta?.name).toBe('Wobble');
    show(store.storage, first.meta!);
    expect(useWebProject.getState().oldSong).toBe(true);
    page({ acted: () => acted });
    go();
    await vi.waitFor(() => expect(localStorage.getItem(CARRIED) ?? localStorage.getItem(IMPORTED)).not.toBeNull());
    // Whatever it does next, it has done it once the import is kept.
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { store, first: first.meta! };
}

describe('an old song that comes in after the page opened', () => {
    it('never switches once the person heard or changed something; the Old song chip opens it, and no second is made', async () => {
        const { store, first } = await late(true);
        expect(reload).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(first.id);
        // Not done: the chip stays, and opens the project already made.
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect(useWebProject.getState().oldSong).toBe(true);
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        expect(localStorage.getItem(CARRIED)).toBe(made.id);

        await useWebProject.getState().actions!.importOld();
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(made.id);
        expect((await store.storage.list()).map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
        expect(localStorage.getItem(CARRIED)).toBeNull();
        expect(localStorage.getItem(OLD)).toBe(kept);
    });

    it('a song kept unopened on an earlier open opens on the next one, and is not made again', async () => {
        const { store } = await late(true);
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        expect(localStorage.getItem(CARRIED)).toBe(made.id);

        // The next open: it opens on that project, before the page shows one.
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('opened');
        expect((await choose(store.storage)).meta?.id).toBe(made.id);
        expect((await store.storage.list()).map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
        expect(localStorage.getItem(CARRIED)).toBeNull();
    });

    it('is not listed until it is whole, so a page that opens meanwhile opens the example, not half of it', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const write = store.storage.writeNote.bind(store.storage);
        const listed: string[][] = [];
        store.storage.writeNote = async (id, name, text) => {
            listed.push((await store.storage.list()).map((p) => p.name));
            return write(id, name, text);
        };
        const made = await importOldSong(store.storage, KINDS);
        expect(listed).toEqual([[]]);
        expect((await store.storage.list()).map((p) => p.id)).toEqual([made.id]);
    });

    it('opens it when the person has not heard or changed anything yet', async () => {
        const { store } = await late(false);
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(made.id);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
        expect(localStorage.getItem(OLD)).toBe(kept);
    });
});

/** Local storage that refuses to keep `refused` keys, as a full one does. */
function full(refused: (key: string) => boolean = () => true) {
    // The test setup's local storage is a mock already (`setupTests.ts`): its own way of keeping is put back after the test.
    const setItem = vi.mocked(localStorage.setItem);
    const keep = setItem.getMockImplementation()!;
    setItem.mockImplementation((key, value) => {
        if (refused(key)) throw new DOMException('the quota has been exceeded', 'QuotaExceededError');
        keep(key, value);
    });
    onTestFinished(() => void setItem.mockImplementation(keep));
}

describe('when the page cannot keep that the old song came in', () => {
    it('is not brought in by itself, so it is not brought in again on every open; the chip stays', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        full();
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('none');
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('none');
        expect(await store.storage.list()).toEqual([]);
        expect(reload).not.toHaveBeenCalled();
        expect(useLogStore.getState().entries.some((e) => e.scope === 'core' && /local storage is full/.test(e.message))).toBe(true);

        // The page opens as before, usable, with the chip to bring it in when they choose.
        const first = await choose(store.storage);
        show(store.storage, first.meta!);
        expect(useWebProject.getState().oldSong).toBe(true);
        expect(localStorage.getItem(OLD)).toBe(kept);
    });

    it('a late one never moves the page by itself, even when the person did nothing yet', async () => {
        full((key) => key === IMPORTED);
        const { store } = await late(false);
        expect(reload).not.toHaveBeenCalled();
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect(useWebProject.getState().oldSong).toBe(true);
        expect((await store.storage.list()).filter((p) => p.name === 'Old song')).toHaveLength(1);
    });
});

describe('one import of the old song at a time', () => {
    it('the Old song chip, while the one that came by itself is under way, opens that one: no second is made', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        let go: () => void = () => {};
        const held = new Promise<void>((resolve) => (go = resolve));
        let page: (open: OpenPage) => void = () => {};
        const opened = new Promise<OpenPage>((resolve) => (page = resolve));
        const brought = vi.fn(async (into: ProjectStorage, known: ReadonlyMap<string, Kind>) => {
            await held;
            return importOldSong(into, known);
        });
        expect(await carryOldSong(kinds, opened, parts(store.storage, { bring: brought, wait: async () => {} }))).toBe('later');
        const first = await choose(store.storage);
        show(store.storage, first.meta!);
        page({ acted: () => true });

        // The person clicks the chip while the import goes on.
        const click = useWebProject.getState().actions!.importOld();
        go();
        await click;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(brought).toHaveBeenCalledOnce();
        const projects = await store.storage.list();
        expect(projects.map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(projects.find((p) => p.name === 'Old song')!.id);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
        expect(localStorage.getItem(CARRIED)).toBeNull();
    });

    it('an ask while one is under way joins it; once one fails, the next tries again', async () => {
        const meta: ProjectMeta = { id: 'p0000000000000001', name: 'Old song', created: 1, opened: 1 };
        let fail: (error: Error) => void = () => {};
        const failing = bringOldSongOnce(() => new Promise((_resolve, reject) => (fail = reject)));
        const second = vi.fn(async () => meta);
        const joined = bringOldSongOnce(second);
        expect(joined).toBe(failing);
        fail(new Error('the disk is full'));
        await expect(joined).rejects.toThrow(/disk is full/);
        expect(second).not.toHaveBeenCalled();
        expect(await bringOldSongOnce(second)).toBe(meta);
        expect(second).toHaveBeenCalledOnce();
    });

    it('a chip left from before another tab brought it in makes nothing', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const first = await choose(store.storage);
        show(store.storage, first.meta!);
        expect(useWebProject.getState().oldSong).toBe(true);
        // Another tab brought it in since.
        localStorage.setItem(IMPORTED, '1');
        await useWebProject.getState().actions!.importOld();
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Wobble']);
        expect(useWebProject.getState().oldSong).toBe(false);
        expect(reload).not.toHaveBeenCalled();
    });
});

describe('storage that answers only after the person brought the song in', () => {
    /** The page opens before storage answers; the chip brings the song in; storage then answers the one that came by itself. */
    async function slowStorage() {
        localStorage.setItem(OLD, kept);
        const store = memory();
        let answer: () => void = () => {};
        const slow = new Promise<void>((resolve) => (answer = resolve));
        let page: (open: OpenPage) => void = () => {};
        const opened = new Promise<OpenPage>((resolve) => (page = resolve));
        const brought = vi.fn((into: ProjectStorage, known: ReadonlyMap<string, Kind>) => importOldSong(into, known));
        const storage = async () => {
            await slow;
            return store.storage;
        };
        expect(await carryOldSong(kinds, opened, parts(store.storage, { storage, bring: brought, wait: async () => {} }))).toBe('later');
        const first = await choose(store.storage);
        show(store.storage, first.meta!);
        page({ acted: () => false });

        // The person clicks the chip; that import ends (and the page would reload) before storage answers the other.
        await useWebProject.getState().actions!.importOld();
        expect(reload).toHaveBeenCalledOnce();
        answer();
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { store, brought };
    }

    it('makes no second project: the one that came by itself finds the song in', async () => {
        const { store, brought } = await slowStorage();
        expect((await store.storage.list()).map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(brought).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledOnce();
        expect(localStorage.getItem(OLD)).toBe(kept);
    });

    it('makes no second project where local storage refused the mark: the projects say it came in', async () => {
        full((key) => key === IMPORTED || key === CARRIED);
        const { store, brought } = await slowStorage();
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect((await store.storage.list()).map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(brought).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledOnce();
        expect(localStorage.getItem(OLD)).toBe(kept);
    });
});

describe('the projects keep that the old song came in, where local storage cannot', () => {
    it('two opens whose write test passes but whose mark is refused make one project, and the chip does not offer it again', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        // The write test passes; local storage then fills before the mark (and the unopened project's id) is written.
        full((key) => key === IMPORTED || key === CARRIED);

        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('opened');
        const opened = await choose(store.storage);
        expect(opened.meta?.name).toBe('Old song');
        expect(localStorage.getItem(IMPORTED)).toBeNull();

        // The next open: the project's own start says the song came in, so none is made again.
        expect(await carryOldSong(kinds, never, parts(store.storage))).toBe('none');
        const again = await choose(store.storage);
        expect(again.meta?.id).toBe(opened.meta?.id);
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Old song']);

        // Nor does the chip offer it, nor a click make a second.
        show(store.storage, again.meta!);
        await vi.waitFor(() => expect(useWebProject.getState().oldSong).toBe(false));
        await useWebProject.getState().actions!.importOld();
        expect((await store.storage.list()).map((p) => p.name)).toEqual(['Old song']);
        expect(localStorage.getItem(OLD)).toBe(kept);
    });
});

/** Web Locks as a browser gives them to every tab of the origin: one holder a name, the others queued or turned away. */
function sharedLocks() {
    const held = new Map<string, Promise<void>>();
    const locks = {
        async request(name: string, a: unknown, b?: unknown) {
            const [options, then] = (typeof a === 'function' ? [{}, a] : [a, b]) as [{ ifAvailable?: boolean }, (lock: { name: string } | null) => Promise<unknown>];
            if (options.ifAvailable && held.has(name)) return then(null);
            while (held.has(name)) await held.get(name);
            let free: () => void = () => {};
            held.set(name, new Promise<void>((resolve) => (free = resolve)));
            try {
                return await then({ name });
            } finally {
                held.delete(name);
                free();
            }
        },
    };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, 'locks'));
    return locks;
}

describe('two tabs', () => {
    it('the Old song chip in a second tab, while the first brings the song in, makes no second project: it opens the first one', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const locks = sharedLocks();
        let go: () => void = () => {};
        const held = new Promise<void>((resolve) => (go = resolve));
        const brought = vi.fn(async (into: ProjectStorage, known: ReadonlyMap<string, Kind>) => {
            await held;
            return importOldSong(into, known);
        });
        // Tab A: the song comes in by itself, late, under the lock, while its person plays.
        let page: (open: OpenPage) => void = () => {};
        const opened = new Promise<OpenPage>((resolve) => (page = resolve));
        const lock: CarryParts['lock'] = (name, then) => locks.request(name, { ifAvailable: true }, (got: unknown) => then(got !== null)) as Promise<void>;
        expect(await carryOldSong(kinds, opened, parts(store.storage, { bring: brought, wait: async () => {}, lock }))).toBe('later');
        const first = await choose(store.storage);
        page({ acted: () => true });

        // Tab B: the same storage and locks, its own page (its own modules).
        vi.resetModules();
        const tabB = { core: await import('../webCore'), store: await import('../webProjectStore'), runtime: await import('../../coreRuntime') };
        tabB.runtime.useCoreRuntime.setState({ binding: { session: { kinds: KINDS } } as unknown as CoreGraphBinding });
        tabB.core.showProject({ storage: store.storage, meta: first.meta!, start: { log: { patch: [], layout: [] } }, readOnly: true, recent: [], versions: '', logBytes: 0 }, null, null, [], []);
        expect(tabB.store.useWebProject.getState().oldSong).toBe(true);
        const click = tabB.store.useWebProject.getState().actions!.importOld();
        await new Promise((resolve) => setTimeout(resolve, 10));
        go();
        await click;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(brought).toHaveBeenCalledOnce();
        const projects = await store.storage.list();
        expect(projects.map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(projects.find((p) => p.name === 'Old song')!.id);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
        expect(localStorage.getItem(OLD)).toBe(kept);
    });
});

/** The page with a project open and its edits written by `writer`, as `startWebCore` shows it. */
function showWriting(storage: ProjectStorage, meta: ProjectMeta, writer: Pick<ProjectWriter, 'flush' | 'unwritten'>) {
    const project: ProjectChoice = { storage, meta, start: { log: { patch: [], layout: [] } }, readOnly: false, recent: [], versions: '', logBytes: 0 };
    showProject(project, writer as ProjectWriter, null, [], []);
}

/** A late import held until `go()`, the page opened on the example. */
async function lateOnExample(storage: ProjectStorage) {
    let go: () => void = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    let page: (open: OpenPage) => void = () => {};
    const opened = new Promise<OpenPage>((resolve) => (page = resolve));
    const bring = async (into: ProjectStorage, known: ReadonlyMap<string, Kind>) => {
        await held;
        return importOldSong(into, known);
    };
    expect(await carryOldSong(kinds, opened, parts(storage, { bring, wait: async () => {} }))).toBe('later');
    const first = (await choose(storage)).meta!;
    return { first, go, page };
}

describe('a late old song, and the page that must go to open it', () => {
    it('stays when the person starts playing while its edits are written: no reload, the chip opens it', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const { first, go, page } = await lateOnExample(store.storage);
        // The page's edits (its boot stamp) are still being written when the import ends.
        let written: (ok: boolean) => void = () => {};
        const flush = vi.fn(() => new Promise<boolean>((resolve) => (written = resolve)));
        showWriting(store.storage, first, { flush, unwritten: () => '' });
        let playing = false;
        page({ acted: () => playing });
        go();
        await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
        // Sound starts while the page waits for that write.
        playing = true;
        written(true);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(reload).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(first.id);
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        expect(localStorage.getItem(CARRIED)).toBe(made.id);
        expect(useWebProject.getState().oldSong).toBe(true);

        // The chip opens it when they choose.
        flush.mockResolvedValue(true);
        await useWebProject.getState().actions!.importOld();
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(made.id);
        expect(localStorage.getItem(IMPORTED)).not.toBeNull();
    });

    it('the chip keeps it to open again when the edits cannot be written: done only once the page can go', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const { first, go, page } = await lateOnExample(store.storage);
        // Nothing can be written: not the log, not the spill in local storage.
        const flush = vi.fn(async () => false);
        showWriting(store.storage, first, { flush, unwritten: () => 'edit\n' });
        page({ acted: () => true });
        go();
        await vi.waitFor(() => expect(localStorage.getItem(CARRIED)).not.toBeNull());
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        full((key) => key.startsWith('openjammer:core-web-unwritten:'));

        await expect(useWebProject.getState().actions!.importOld()).rejects.toThrow(/could not be written/);
        expect(reload).not.toHaveBeenCalled();
        expect(localStorage.getItem(IMPORTED)).toBeNull();
        expect(localStorage.getItem(CARRIED)).toBe(made.id);
        expect(useWebProject.getState().oldSong).toBe(true);

        // Storage answers again: the next click opens it, and makes no second.
        flush.mockResolvedValue(true);
        await useWebProject.getState().actions!.importOld();
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(made.id);
        expect((await store.storage.list()).map((p) => p.name).sort()).toEqual(['Old song', 'Wobble']);
    });

    it('where local storage keeps neither mark, the page still knows the project is unopened: the chip opens it', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        full((key) => key === IMPORTED || key === CARRIED);
        const { first, go, page } = await lateOnExample(store.storage);
        show(store.storage, first);
        page({ acted: () => false });
        go();
        await vi.waitFor(() => expect(useLogStore.getState().entries.some((e) => e.scope === 'core' && /could not keep that it was: the Old song chip/.test(e.message))).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(reload).not.toHaveBeenCalled();
        const made = (await store.storage.list()).find((p) => p.name === 'Old song')!;
        expect(useWebProject.getState().oldSong).toBe(true);

        await useWebProject.getState().actions!.importOld();
        expect(reload).toHaveBeenCalledOnce();
        expect(sessionStorage.getItem(REMEMBERED)).toBe(made.id);
        expect((await store.storage.list()).filter((p) => p.name === 'Old song')).toHaveLength(1);
    });
});

describe('the chip, while another import is making the project', () => {
    it('is asked under the imports\' lock, so it is not taken away between the project being listed and kept as unopened', async () => {
        localStorage.setItem(OLD, kept);
        const store = memory();
        const locks = sharedLocks();
        let go: () => void = () => {};
        const held = new Promise<void>((resolve) => (go = resolve));
        // Tab A: the song comes in by itself, late, under the lock; it stops once its project is listed, before it is kept as unopened.
        const brought = vi.fn(async (into: ProjectStorage, known: ReadonlyMap<string, Kind>) => {
            const meta = await importOldSong(into, known);
            await held;
            return meta;
        });
        let page: (open: OpenPage) => void = () => {};
        const opened = new Promise<OpenPage>((resolve) => (page = resolve));
        const lock: CarryParts['lock'] = (name, then) => locks.request(name, { ifAvailable: true }, (got: unknown) => then(got !== null)) as Promise<void>;
        expect(await carryOldSong(kinds, opened, parts(store.storage, { bring: brought, wait: async () => {}, lock }))).toBe('later');
        const first = await choose(store.storage);
        page({ acted: () => true });
        await vi.waitFor(async () => expect((await store.storage.list()).map((p) => p.name)).toContain('Old song'));
        expect(localStorage.getItem(CARRIED)).toBeNull();

        // Tab B opens now and asks whether the song waits.
        vi.resetModules();
        const tabB = { core: await import('../webCore'), store: await import('../webProjectStore') };
        tabB.core.showProject({ storage: store.storage, meta: first.meta!, start: { log: { patch: [], layout: [] } }, readOnly: true, recent: [], versions: '', logBytes: 0 }, null, null, [], []);
        await new Promise((resolve) => setTimeout(resolve, 10));
        go();
        await vi.waitFor(() => expect(localStorage.getItem(CARRIED)).not.toBeNull());
        await new Promise((resolve) => setTimeout(resolve, 10));

        // The project waits unopened, so both chips still offer it.
        expect(reload).not.toHaveBeenCalled();
        expect(tabB.store.useWebProject.getState().oldSong).toBe(true);
        expect(brought).toHaveBeenCalledOnce();
    });
});
