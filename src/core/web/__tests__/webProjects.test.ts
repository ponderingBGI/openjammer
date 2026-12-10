/**
 * The page's projects without a browser: the log's lines, which project a
 * tab opens, and the writer that keeps every edit, with a stand-in storage
 * that can refuse, fill up, or fail in the middle of a write.
 */

import { describe, expect, it } from 'vitest';
import { logText, readLog, stampsOf } from '../webLog';
import { ProjectWriter, byteLength, chooseProject, type ChooseOptions, type SaveState } from '../webProjects';
import { cleanName, isProjectId, newProjectId, type ProjectMeta, type ProjectStorage } from '../webStorage';

describe('the log', () => {
    it('takes the stamped lines of an answer by side', () => {
        expect(stampsOf(['undo set a.b 1', 'stamped 1@p set a.b 2', 'layout stamped 2@p node a place x=1 y=2', 'ok'])).toEqual({
            patch: ['1@p set a.b 2'],
            layout: ['2@p node a place x=1 y=2'],
        });
    });

    it('reads back whole lines only: a write cut short, or a line of neither side, is not read', () => {
        const text = logText({ patch: ['1@p set a.b 2', 'bad\nline'], layout: ['2@p node a place x=1 y=2'] });
        expect(text).toBe('p 1@p set a.b 2\nl 2@p node a place x=1 y=2\n');
        expect(readLog(text)).toEqual({ patch: ['1@p set a.b 2'], layout: ['2@p node a place x=1 y=2'] });
        expect(readLog(`${text}p 3@p set a.b`)).toEqual(readLog(text));
        expect(readLog(`x what\n${text}`)).toEqual(readLog(text));
        expect(readLog('')).toEqual({ patch: [], layout: [] });
    });

    it('counts bytes as UTF-8', () => {
        for (const text of ['', 'abc', 'é', '€', '🎹', 'a🎹é€\n']) expect(byteLength(text)).toBe(new TextEncoder().encode(text).length);
    });
});

describe('names and ids', () => {
    it('makes ids of its own shape, and keeps a name to one clean line', () => {
        const id = newProjectId();
        expect(isProjectId(id)).toBe(true);
        expect(isProjectId('../p0123456789abcdef')).toBe(false);
        expect(isProjectId('P0123456789ABCDEF')).toBe(false);
        expect(cleanName('  My\nsong\u0000 ')).toBe('My song');
        expect(cleanName('')).toBe('Untitled song');
        expect(cleanName('x'.repeat(200))).toHaveLength(80);
    });
});

/** A storage in memory: every project's files, and a way to make it fail. */
function memory() {
    const metas = new Map<string, ProjectMeta>();
    const logs = new Map<string, string>();
    const versions = new Map<string, string>();
    let fail: ((text: string) => string | null) | null = null;
    let clock = 1000;
    const storage: ProjectStorage = {
        list: async () => [...metas.values()].sort((a, b) => b.opened - a.opened),
        async create(name) {
            const meta = { id: newProjectId(), name: cleanName(name), created: ++clock, opened: clock };
            metas.set(meta.id, meta);
            logs.set(meta.id, '');
            return meta;
        },
        async touch(meta) {
            const touched = { ...meta, opened: ++clock };
            metas.set(meta.id, touched);
            return touched;
        },
        read: async (id) => logs.get(id) ?? '',
        async append(id, text) {
            const why = fail?.(text);
            if (why) throw new Error(why);
            logs.set(id, (logs.get(id) ?? '') + text);
        },
        async rewrite(id, text) {
            logs.set(id, text);
        },
        async rename(meta, name) {
            const renamed = { ...meta, name: cleanName(name) };
            metas.set(meta.id, renamed);
            return renamed;
        },
        readVersions: async (id) => versions.get(id) ?? '',
        async writeVersions(id, text) {
            versions.set(id, text);
        },
    };
    return { storage, logs, versions, metas, failWith: (f: typeof fail) => (fail = f) };
}

function options(storage: ProjectStorage | Error, extra: Partial<ChooseOptions> = {}): ChooseOptions & { remembered_: string[] } {
    const remembered_: string[] = [];
    return {
        storage: async () => {
            if (storage instanceof Error) throw storage;
            return storage;
        },
        example: { name: 'Wobble', patch: 'node out audio.out\n' },
        remembered: () => null,
        remember: (id) => remembered_.push(id),
        lock: async () => true,
        remembered_,
        ...extra,
    };
}

describe('chooseProject', () => {
    it('plays the example, unsaved, when the page may keep no files', async () => {
        const choice = await chooseProject(options(new Error('SecurityError: storage is refused')));
        expect(choice.storage).toBeNull();
        expect(choice.start).toEqual({ patch: 'node out audio.out\n' });
        expect(choice.unsaved).toMatch(/refused/);
        expect(choice.readOnly).toBe(false);
    });

    it('makes a first project of the example, and remembers it', async () => {
        const { storage, metas } = memory();
        const opts = options(storage);
        const choice = await chooseProject(opts);
        expect(choice.meta?.name).toBe('Wobble');
        expect(choice.start).toEqual({ patch: 'node out audio.out\n' });
        expect(opts.remembered_).toEqual([choice.meta!.id]);
        expect(metas.size).toBe(1);
    });

    it('opens the remembered project from its log and versions, the others listed', async () => {
        const { storage, logs, versions } = memory();
        const a = await storage.create('A');
        const b = await storage.create('B');
        logs.set(a.id, 'p 1@x node out audio.out\nl 2@x node out place x=1 y=1\np 3@x set ou');
        versions.set(a.id, '{"v":1,"versions":[]}');
        const choice = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(choice.meta?.id).toBe(a.id);
        expect(choice.start.log).toEqual({ patch: ['1@x node out audio.out'], layout: ['2@x node out place x=1 y=1'] });
        expect(choice.versions).toBe('{"v":1,"versions":[]}');
        expect(choice.logBytes).toBe(logs.get(a.id)!.length);
        expect(choice.recent.map((p) => p.id)).toEqual([b.id]);
    });

    it('drops a torn last line, then writes what a tab that went left unwritten', async () => {
        const { storage, logs } = memory();
        const a = await storage.create('A');
        logs.set(a.id, 'p 1@x node out audio.out\np 2@x set ou');
        const unspilled: string[] = [];
        const choice = await chooseProject(options(storage, { spilled: () => 'p 3@x set out.level 1\n', unspill: (id) => unspilled.push(id) }));
        expect(logs.get(a.id)).toBe('p 1@x node out audio.out\np 3@x set out.level 1\n');
        expect(choice.start.log?.patch).toEqual(['1@x node out audio.out', '3@x set out.level 1']);
        expect(unspilled).toEqual([a.id]);
    });

    it('leaves what a tab left unwritten to the tab that holds the project', async () => {
        const { storage, logs } = memory();
        const a = await storage.create('A');
        await chooseProject(options(storage, { lock: async () => false, spilled: () => 'p 3@x set out.level 1\n' }));
        expect(logs.get(a.id)).toBe('');
    });

    it('opens a project another tab holds read only', async () => {
        const { storage } = memory();
        await storage.create('A');
        const choice = await chooseProject(options(storage, { lock: async () => false }));
        expect(choice.readOnly).toBe(true);
        expect(choice.storage).not.toBeNull();
    });

    it('plays the example, unsaved, when the storage lists but cannot be written', async () => {
        const { storage } = memory();
        const broken: ProjectStorage = { ...storage, create: async () => { throw new Error('QuotaExceededError'); } };
        const choice = await chooseProject(options(broken));
        expect(choice.storage).toBeNull();
        expect(choice.unsaved).toMatch(/Quota/);
    });
});

describe('ProjectWriter', () => {
    it('writes each edit in order, and says saved once it is on disk', async () => {
        const { storage, logs } = memory();
        const meta = await storage.create('A');
        const said: SaveState[] = [];
        const writer = new ProjectWriter(storage, meta.id, (state) => said.push(state));
        writer.keep({ patch: ['1@p set a.b 1'], layout: [] });
        writer.keep({ patch: [], layout: ['2@p node a place x=1 y=1'] });
        writer.keep({ patch: ['3@p set a.b 3'], layout: [] });
        await writer.drained();
        expect(logs.get(meta.id)).toBe('p 1@p set a.b 1\nl 2@p node a place x=1 y=1\np 3@p set a.b 3\n');
        expect(said[said.length - 1]).toBe('saved');
        expect(writer.accepted).toBe(byteLength(logs.get(meta.id)!));
    });

    it('keeps what a failed write held and writes it, in order and with no gap, with the next edit', async () => {
        const { storage, logs, failWith } = memory();
        const meta = await storage.create('A');
        const said: Array<[SaveState, string | undefined]> = [];
        const writer = new ProjectWriter(storage, meta.id, (state, why) => said.push([state, why]));
        failWith(() => 'QuotaExceededError: the disk is full');
        writer.keep({ patch: ['1@p set a.b 1'], layout: [] });
        await writer.drained();
        expect(logs.get(meta.id)).toBe('');
        expect(said[said.length - 1]).toEqual(['unsaved', 'QuotaExceededError: the disk is full']);
        failWith(null);
        writer.keep({ patch: ['2@p set a.b 2'], layout: [] });
        await writer.drained();
        expect(logs.get(meta.id)).toBe('p 1@p set a.b 1\np 2@p set a.b 2\n');
        expect(said[said.length - 1]![0]).toBe('saved');
    });

    it('never says saved while a later edit waits behind a write under way', async () => {
        const { storage, logs } = memory();
        const meta = await storage.create('A');
        let release: () => void = () => {};
        const slow: ProjectStorage = {
            ...storage,
            append: async (id, text) => {
                await new Promise<void>((resolve) => (release = resolve));
                await storage.append(id, text);
            },
        };
        const said: SaveState[] = [];
        const writer = new ProjectWriter(slow, meta.id, (state) => said.push(state));
        writer.keep({ patch: ['1@p set a.b 1'], layout: [] });
        await Promise.resolve();
        writer.keep({ patch: ['2@p set a.b 2'], layout: [] });
        release();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(said).not.toContain('saved');
        release();
        await writer.drained();
        expect(logs.get(meta.id)).toBe('p 1@p set a.b 1\np 2@p set a.b 2\n');
        expect(said[said.length - 1]).toBe('saved');
    });
});
