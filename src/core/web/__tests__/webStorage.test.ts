/**
 * The page's OPFS storage over a stand-in for the browser's handles: a file
 * that is there but cannot be read is not read as an empty one.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { chooseProject } from '../webProjects';
import { opfsStorage } from '../webStorage';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

interface FakeFile {
    kind: 'file';
    text: string;
    unreadable: boolean;
    getFile(): Promise<{ text(): Promise<string>; size: number }>;
    createWritable(): Promise<unknown>;
}

function file(text = ''): FakeFile {
    const handle: FakeFile = {
        kind: 'file',
        text,
        unreadable: false,
        async getFile() {
            if (handle.unreadable) throw named('NotReadableError', 'the disk did not answer');
            return { text: async () => handle.text, size: handle.text.length };
        },
        async createWritable() {
            let written = '';
            return {
                seek: async () => undefined,
                write: async (chunk: unknown) => void (written += String(chunk)),
                close: async () => void (handle.text = written),
                abort: async () => undefined,
            };
        },
    };
    return handle;
}

function dir(entries = new Map<string, unknown>()) {
    const handle = {
        kind: 'directory' as const,
        entries_: entries,
        async getDirectoryHandle(name: string, options?: { create?: boolean }) {
            let found = entries.get(name);
            if (!found) {
                if (!options?.create) throw named('NotFoundError', `no ${name}`);
                entries.set(name, (found = dir()));
            }
            return found;
        },
        async getFileHandle(name: string, options?: { create?: boolean }) {
            let found = entries.get(name);
            if (!found) {
                if (!options?.create) throw named('NotFoundError', `no ${name}`);
                entries.set(name, (found = file()));
            }
            return found;
        },
        async removeEntry(name: string) {
            if (!entries.delete(name)) throw named('NotFoundError', `no ${name}`);
        },
        async *entries() {
            yield* entries;
        },
    };
    return handle;
}

const had = Object.getOwnPropertyDescriptor(navigator, 'storage');

function browser() {
    const root = dir();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
    return root;
}

/** A project's folder in the stand-in. */
async function folderOf(root: ReturnType<typeof dir>, id: string) {
    const core = (await root.getDirectoryHandle('openjammer-core')) as ReturnType<typeof dir>;
    const projects = (await core.getDirectoryHandle('projects')) as ReturnType<typeof dir>;
    return (await projects.getDirectoryHandle(id)) as ReturnType<typeof dir>;
}

afterEach(() => {
    if (had) Object.defineProperty(navigator, 'storage', had);
    else delete (navigator as { storage?: unknown }).storage;
});

describe('opfsStorage', () => {
    it('reads a missing versions.json or note as empty, and throws for one that is there but cannot be read', async () => {
        const root = browser();
        const storage = await opfsStorage();
        const meta = await storage.create('A');
        expect(await storage.readVersions(meta.id)).toBe('');
        expect(await storage.readNote(meta.id, 'library.json')).toBe('');

        await storage.writeVersions(meta.id, '{"v":1,"versions":[]}');
        await storage.writeNote(meta.id, 'library.json', '[]');
        expect(await storage.readVersions(meta.id)).toBe('{"v":1,"versions":[]}');
        const folder = await folderOf(root, meta.id);
        (folder.entries_.get('versions.json') as FakeFile).unreadable = true;
        (folder.entries_.get('library.json') as FakeFile).unreadable = true;
        await expect(storage.readVersions(meta.id)).rejects.toThrow(/did not answer/);
        await expect(storage.readNote(meta.id, 'library.json')).rejects.toThrow(/did not answer/);
    });

    it('says that the window keeps no files, whatever words the browser refuses in', async () => {
        const refused = new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');
        Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: () => Promise.reject(refused) } });
        await expect(opfsStorage()).rejects.toThrow('this window keeps no files for a page. A private window may be why');
    });

    it('lists a project only once whole, and leaves nothing of one whose making failed', async () => {
        const root = browser();
        const storage = await opfsStorage();
        const core = (await root.getDirectoryHandle('openjammer-core')) as ReturnType<typeof dir>;
        const projects = (await core.getDirectoryHandle('projects')) as ReturnType<typeof dir>;
        const folders = () => [...projects.entries_.keys()].filter((name) => name !== '.probe');
        await expect(
            storage.create('Old song', async (id) => {
                await storage.writeNote(id, 'start.json', '{}');
                expect(await storage.list()).toEqual([]);
                throw new Error('the disk is full');
            }),
        ).rejects.toThrow(/disk is full/);
        expect(folders()).toEqual([]);
        expect(await storage.list()).toEqual([]);

        const made = await storage.create('Old song', (id) => storage.writeNote(id, 'start.json', '{}'));
        expect((await storage.list()).map((p) => p.id)).toEqual([made.id]);
        expect(folders()).toEqual([made.id]);
    });

    it('leaves nothing of a project whose name could not be written last', async () => {
        const root = browser();
        const storage = await opfsStorage();
        const core = (await root.getDirectoryHandle('openjammer-core')) as ReturnType<typeof dir>;
        const projects = (await core.getDirectoryHandle('projects')) as ReturnType<typeof dir>;
        const folders = () => [...projects.entries_.keys()].filter((name) => name !== '.probe');
        await expect(
            storage.create('Old song', async (id) => {
                await storage.writeNote(id, 'start.json', '{}');
                // The disk fills before the name goes in: its write does not close.
                const name = file();
                name.createWritable = async () => ({
                    seek: async () => undefined,
                    write: async () => undefined,
                    close: async () => {
                        throw named('QuotaExceededError', 'the disk is full');
                    },
                    abort: async () => undefined,
                });
                (await folderOf(root, id)).entries_.set('meta.json', name);
            }),
        ).rejects.toThrow(/disk is full/);
        expect(folders()).toEqual([]);
        expect(await storage.list()).toEqual([]);
    });

    it('does not open a project whose history cannot be read, so its history is not written over', async () => {
        const root = browser();
        const storage = await opfsStorage();
        const meta = await storage.create('A');
        const history = '{"v":1,"versions":[{"id":"v1","time":1,"why":"open","summary":"New","patch":"","layout":"","at":0}]}';
        await storage.writeVersions(meta.id, history);
        const versions = (await folderOf(root, meta.id)).entries_.get('versions.json') as FakeFile;
        versions.unreadable = true;

        const choice = await chooseProject({
            storage: async () => storage,
            example: { name: 'Wobble', patch: 'node out audio.out\n' },
            remembered: () => meta.id,
            remember: () => undefined,
            lock: async () => true,
        });
        // The example plays, unsaved, with why: nothing of this project is written.
        expect(choice.storage).toBeNull();
        expect(choice.unsaved).toMatch(/did not answer/);
        versions.unreadable = false;
        expect(versions.text).toBe(history);
    });

    it('keeps a project that was thrown away, unlisted, until it is brought back or erased', async () => {
        browser();
        const storage = await opfsStorage();
        const [a, b] = [await storage.create('A'), await storage.create('B')];
        await storage.append(a.id, 'p 1@p node a audio.saw\n');
        await storage.throwAway(a.id);
        const ids = async () => [(await storage.list()).map(({ id }) => id), (await storage.thrown()).map(({ id }) => id)];
        expect(await ids()).toEqual([[b.id], [a.id]]);
        expect((await storage.thrown())[0]).toMatchObject({ name: 'A', created: a.created, thrown: expect.any(Number) });
        await storage.throwAway(a.id, false);
        expect((await ids())[1]).toEqual([]);
        expect((await storage.list()).find(({ id }) => id === a.id)).toEqual(a);
        expect(await storage.read(a.id)).toBe('p 1@p node a audio.saw\n');
        await storage.erase(b.id);
        expect(await ids()).toEqual([[a.id], []]);
    });

    it('knows a name the person gave', async () => {
        browser();
        const storage = await opfsStorage();
        const made = await storage.create('A');
        expect(made.named).toBeUndefined();
        await storage.touch(await storage.rename(made, 'Rain'));
        expect((await storage.list())[0]).toMatchObject({ name: 'Rain', named: true });
    });
});
