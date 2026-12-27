/**
 * The page's projects without a browser: the log's lines, which project a
 * tab opens, and the writer that keeps every edit, with a stand-in storage
 * that can refuse, fill up, or fail in the middle of a write.
 */

import { describe, expect, it } from 'vitest';
import { namedBlobs } from '../webBlobs';
import { Recipe, writeNotes, type Note } from '../../../steps/recipe';
import { insidesText, logText, readLog, stampsOf, wholeLog } from '../webLog';
import { KEPT_THROWN_MS, ProjectSaving, ProjectWriter, chooseProject, exampleProjectName, forgetThrown, isUntouched, lookAtProject, projectFromExample, readStart, startText, stepsOf, type ChooseOptions, type SaveState } from '../webProjects';
import { cleanName, isProjectId, newProjectId, type ProjectStorage } from '../webStorage';
import { memory } from './memoryStorage';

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

    it('keeps the project’s own kinds, each before the nodes of it', () => {
        const stamped = stampsOf(['own group.1', 'own group.1 node a audio.saw', 'stamped 1@p node g group.1', 'ok']);
        const text = logText(stamped);
        expect(text).toBe('b\nk group.1\nk group.1 node a audio.saw\np 1@p node g group.1\ne\n');
        expect(readLog(text)).toEqual({ patch: ['1@p node g group.1'], layout: [], own: ['group.1', 'group.1 node a audio.saw'] });
    });

    it('takes an edit that changes a kind whole or not at all, wherever its write was cut', () => {
        const before = logText({ patch: ['1@p node a audio.saw'], layout: [], own: ['group.1', 'group.1 node a audio.saw'] });
        const edit = logText({ patch: ['2@p set a.freq 2'], layout: ['3@p node a place x=1'], song: ['node t track'], own: ['group.1'] });
        for (let cut = 0; cut < edit.length; cut++) {
            const torn = before + edit.slice(0, cut);
            expect(wholeLog(torn)).toBe(before);
            expect(readLog(torn)).toEqual(readLog(before));
        }
        expect(wholeLog(before + edit)).toBe(before + edit);
        // Written again after a write that was cut short: read once.
        expect(readLog(`${before}b\nk group.1\n${edit}`)).toEqual(readLog(before + edit));
        expect(wholeLog('b\nk group.1\n')).toBe('');
        // Cut short twice: neither is left.
        expect(wholeLog(`${before}b\nk group.1\nb\nk group.1\n`)).toBe(before);
    });

    it('finds the sounds a group names inside', () => {
        const hash = 'a'.repeat(64);
        const own = `group.1\ngroup.1 in level value number -> s.level\ngroup.1 node s audio.sample sample=blob:${hash}:kick.wav\ngroup.1 layout node s place x=1 y=2\n`;
        expect(insidesText(own)).toBe(`node group.1/s audio.sample sample=blob:${hash}:kick.wav\n`);
        expect([...namedBlobs(insidesText(own)).keys()]).toEqual([hash]);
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

    it('starts a project made from an old one from its start note, until its log holds it', async () => {
        const { storage, logs } = memory();
        const a = await storage.create('Old');
        await storage.writeNote(a.id, 'start.json', startText({ patch: 'node out audio.out\n', layout: 'node out place x=1 y=1\n' }));
        const choice = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(choice.start).toEqual({ patch: 'node out audio.out\n', layout: 'node out place x=1 y=1\n', lenient: true });
        logs.set(a.id, 'p 1@x node out audio.out\n');
        const again = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(again.start).toEqual({ log: { patch: ['1@x node out audio.out'], layout: [] } });
    });

    it('makes a project of an example that starts from its patch, with the bytes it names', async () => {
        const { storage, blobsOf } = memory();
        await storage.create('Sampler');
        const bytes = new Uint8Array([1, 2, 3]);
        const meta = await projectFromExample(storage, { name: 'sampler', patch: 'node smp audio.sampler\n', layout: 'node smp place x=0 y=0\n', song: 'node song song\n', groups: 'group.1\ngroup.1 node lp audio.lowpass', blobs: [{ hash: 'a'.repeat(64), bytes }] });
        expect(meta.name).toBe('Sampler 2');
        expect(blobsOf(meta.id).get('a'.repeat(64))).toEqual(bytes);
        const choice = await chooseProject(options(storage, { remembered: () => meta.id }));
        expect(choice.start).toEqual({ patch: 'node smp audio.sampler\n', layout: 'node smp place x=0 y=0\n', song: 'node song song\n', own: 'group.1\ngroup.1 node lp audio.lowpass', lenient: true });
        expect(exampleProjectName('loop-station', [])).toBe('Loop station');
    });

    it('reads no start note that is not one', () => {
        expect(readStart('')).toBeNull();
        expect(readStart('{"patch":1}')).toBeNull();
        expect(readStart('not json')).toBeNull();
        // Of the groups, only requests that make them.
        const groups = ['group group.1 g a b', 'layout set g.x 4', 'own load', 'group group.2 h\nload'];
        expect(readStart(startText({ patch: '', layout: '', groups }))?.groups).toEqual(groups.slice(0, 2));
    });

    it('makes a first project of the example, and remembers it', async () => {
        const { storage, metas } = memory();
        const opts = options(storage);
        const choice = await chooseProject(opts);
        expect(choice.meta?.name).toBe('Wobble');
        expect(choice.start).toEqual({ patch: 'node out audio.out\n' });
        expect(opts.remembered_).toEqual([choice.meta!.id]);
        expect(metas.size).toBe(1);
        // Left as it began, it goes by itself.
        expect(await isUntouched(storage, choice.meta!, new Recipe())).toBe(true);
    });

    it('opens the remembered project from its log and steps, the others listed', async () => {
        const { storage, logs, steps } = memory();
        const a = await storage.create('A');
        const b = await storage.create('B');
        logs.set(a.id, 'p 1@x node out audio.out\nl 2@x node out place x=1 y=1\np 3@x set ou');
        steps.set(a.id, '{"k":"base"}\n');
        const choice = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(choice.meta?.id).toBe(a.id);
        expect(choice.start.log).toEqual({ patch: ['1@x node out audio.out'], layout: ['2@x node out place x=1 y=1'] });
        expect(choice.steps).toBe('{"k":"base"}\n');
        expect(choice.recent.map((p) => p.id)).toEqual([b.id]);
    });

    it('makes the versions kept before there were steps the first ones, once', async () => {
        const { storage, logs, steps, versions } = memory();
        const a = await storage.create('A');
        logs.set(a.id, 'p 1@x node out audio.out\n');
        const version = (id: string, summary: string, patch: string) => ({ id, time: 1, why: 'edit', summary, more: 0, patch, layout: '', at: 0 });
        versions.set(a.id, JSON.stringify({ v: 1, versions: [version('a', 'New', ''), version('b', 'Add Out', 'node out audio.out\n')] }));
        const choice = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(choice.steps).toContain('"says":"Add Out"');
        expect(steps.get(a.id)).toBe(choice.steps);
        const again = await chooseProject(options(storage, { remembered: () => a.id }));
        expect(again.steps).toBe(choice.steps);
    });

    it('opens a project whose steps cannot be read or kept, without them', async () => {
        const { storage, logs, versions } = memory();
        const a = await storage.create('A');
        logs.set(a.id, 'p 1@x node out audio.out\n');
        versions.set(a.id, JSON.stringify({ v: 1, versions: [{ id: 'a', time: 1, summary: 'New', patch: '', layout: '' }] }));
        const full = { ...storage, appendSteps: async () => { throw new Error('no room'); } };
        const choice = await chooseProject(options(full, { remembered: () => a.id }));
        expect([choice.meta?.id, choice.steps, choice.start.log?.patch]).toEqual([a.id, null, ['1@x node out audio.out']]);
        // The next time there is room the versions are its first steps after all.
        expect((await chooseProject(options(storage, { remembered: () => a.id }))).steps).toContain('"k":"base"');
    });

    it('drops a torn last line, then writes what a tab that went left unwritten', async () => {
        const { storage, logs } = memory();
        const a = await storage.create('A');
        logs.set(a.id, 'p 1@x node out audio.out\np 2@x set ou');
        const unspilled: string[] = [];
        const choice = await chooseProject(options(storage, { spilled: (id) => (id === a.id ? 'p 3@x set out.level 1\n' : null), unspill: (id) => unspilled.push(id) }));
        expect(logs.get(a.id)).toBe('p 1@x node out audio.out\np 3@x set out.level 1\n');
        expect(choice.start.log?.patch).toEqual(['1@x node out audio.out', '3@x set out.level 1']);
        expect(unspilled).toEqual([a.id]);
    });

    it('goes on a line of its own after a step cut short', async () => {
        const { storage, logs, steps } = memory();
        const a = await storage.create('A');
        logs.set(a.id, 'p 1@x node out audio.out\n');
        steps.set(a.id, '{"k":"base"}\n{"k":"st');
        const choice = await chooseProject(options(storage, { spilled: (id) => (id === stepsOf(a.id) ? '{"k":"at"}\n' : null) }));
        expect(choice.steps).toBe('{"k":"base"}\n{"k":"st\n{"k":"at"}\n');
        expect(steps.get(a.id)).toBe(choice.steps);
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

describe('the save state of a project', () => {
    it('stays unsaved while a part whose write failed is not written, whatever the other parts do', () => {
        const said: Array<[SaveState, string | undefined]> = [];
        const saving = new ProjectSaving((state, why) => said.push([state, why]));
        saving.set('blobs', 'unsaved', 'the disk is full');
        saving.set('log', 'saving');
        saving.set('log', 'saved');
        saving.set('steps', 'saved');
        expect(said).toEqual([
            ['unsaved', 'the disk is full'],
            ['unsaved', 'the disk is full'],
            ['unsaved', 'the disk is full'],
            ['unsaved', 'the disk is full'],
        ]);
        saving.set('log', 'saving');
        saving.set('blobs', 'saved');
        expect(said[said.length - 1]).toEqual(['saving', undefined]);
        saving.set('log', 'saved');
        expect(said[said.length - 1]).toEqual(['saved', undefined]);
        saving.set('steps', 'unsaved', 'no room for steps');
        saving.set('log', 'saved');
        expect(said[said.length - 1]).toEqual(['unsaved', 'no room for steps']);
    });
});

describe('a project that was thrown away', () => {
    it('is not opened, also when it was the last one open', async () => {
        const { storage } = memory();
        const [a, b] = [await storage.create('A'), await storage.create('B')];
        await storage.throwAway(b.id);
        const choice = await chooseProject({ storage: async () => storage, example: { name: 'New', patch: '' }, remembered: () => b.id, remember: () => {}, lock: async () => true });
        expect([choice.meta?.id, choice.recent]).toEqual([a.id, []]);
    });

    it('is erased a month later, not before', async () => {
        const { storage } = memory();
        const { id } = await storage.create('A');
        await storage.throwAway(id);
        const { thrown } = (await storage.thrown())[0]!;
        await forgetThrown(storage, thrown! + KEPT_THROWN_MS);
        expect(await storage.thrown()).toHaveLength(1);
        await forgetThrown(storage, thrown! + KEPT_THROWN_MS + 1);
        expect(await storage.thrown()).toEqual([]);
    });
});

describe('a project that is not open', () => {
    const hash = 'a'.repeat(64);
    const patch = `node s audio.sample sample=blob:${hash}:kick.wav`;
    const start = { patch, layout: 'node s place x=1 y=2' };
    const step = (id: number, line: string, more: { quiet?: true } = {}): Note => ({ k: 'step', id, t: id, says: 'Move Kick', lines: [line], ...more });
    const by = (...notes: Note[]) => {
        const recipe = new Recipe();
        for (const note of notes) recipe.add(note);
        return recipe;
    };

    it('is untouched as long as it is as it was made of an example', async () => {
        const { storage } = memory();
        const meta = await storage.create('Beat', (id) => storage.writeBlob(id, hash, new Uint8Array(1)));
        // One that was brought in is a person's own.
        await storage.writeNote(meta.id, 'start.json', startText(start));
        expect(await isUntouched(storage, meta, by())).toBe(false);
        await storage.writeNote(meta.id, 'start.json', startText({ ...start, example: true }));
        expect(await isUntouched(storage, meta, by())).toBe(true);
        const base: Note = { k: 'base', t: 1, lines: [patch] };
        expect(await isUntouched(storage, meta, by(base, step(1, 'layout set s.x 3', { quiet: true })))).toBe(true);
        expect(await isUntouched(storage, meta, by(base, step(1, 'layout set s.x 3')))).toBe(false);
        expect(await isUntouched(storage, meta, by(base, { k: 'name', id: 0, name: 'the good one' }))).toBe(false);
        expect(await isUntouched(storage, await storage.rename(meta, 'Beat'), by())).toBe(false);
        // What a looper recorded is a sound of the project, in no line of it.
        await storage.writeBlob(meta.id, 'b'.repeat(64), new Uint8Array(1));
        expect(await isUntouched(storage, meta, by())).toBe(false);
    });

    it('is drawn as it was left: from its steps, else from what it was made of', async () => {
        const { storage } = memory();
        const meta = await storage.create('Beat');
        const x = async () => (await lookAtProject(storage, meta.id))?.layout.nodes.get('s')?.sets.get('x');
        expect(await lookAtProject(storage, meta.id)).toBeNull();
        await storage.writeNote(meta.id, 'start.json', startText(start));
        expect(await x()).toBe('1');
        const notes: Note[] = [{ k: 'base', t: 1, lines: [patch, 'layout node s place x=1 y=2'] }, step(1, 'layout set s.x 3'), step(2, 'layout set s.x 9'), { k: 'off', ids: [2] }];
        await storage.appendSteps(meta.id, `${writeNotes(notes, 1).join('\n')}\n`);
        expect(await x()).toBe('3');
    });
});
