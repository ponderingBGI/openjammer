/**
 * The flows that bring photos and takes in (`corePhotos.ts`), on a fake
 * binding: a reference is sent, added unrecorded, read, then wired in ONE
 * recorded step with the add (`prior`); a file the engine cannot read is
 * taken away and nothing is wired, also when the engine said so before the
 * edit's answer; a slot taken away and a take gone back to are each one edit
 * sent at once; a take is kept before it becomes a photo; a page's engine
 * makes no photo and says why once.
 */

import type { JobNews } from '../coreJobs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Whether the page runs its own engine; `null` asks the real switch, as a page loaded at an address does. */
const web = vi.hoisted(() => ({ on: false as boolean | null }));
const toasts = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock('../coreSwitch', async (original) => {
    const real = await original<typeof import('../coreSwitch')>();
    return { ...real, inWebCore: () => web.on ?? real.inWebCore() };
});
vi.mock('sonner', () => ({ toast: toasts }));

import { _resetCoreModeForTests } from '../coreSwitch';
import { _forgetToldForTests, fedFromOutside, addReference, dropPhotosOnCanvas, dropTakeOnCanvas, fetchTakes, goBackToTake, judgeTakes, keepTake, outsideSources, photoRead, removeReference, replacePhoto, takeThumb } from '../corePhotos';
import { useHistoryStore } from '../../store/historyStore';
import { PHOTO_CARD } from '../projection';
import type { CoreGraphBinding, CoreNotice } from '../coreGraph';
import type { CoreAnswer } from '../CoreSession';
import { generatorOf } from '../corePictures';
import type { CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Kind } from '../protocol';
import { parseTake } from '../pictureRefs';
import shipped from './fixtures/kinds.json';
import older from './fixtures/olderGenerators.json';

/** The shipped kinds, and `my.paint`, a generator of the older shape with one picture input. */
const KINDS = new Map([...(shipped as Kind[]), ...(older as Kind[])].map((kind) => [kind.id, kind]));
const codex = generatorOf(KINDS.get('picture.codex'))!;
const ok = (lines: Array<{ head: string; rest: string }> = []): CoreAnswer => ({ ok: true, lines, reasons: [] });
const PIXELS = ok([{ head: 'pixels', rest: `gen_ref.picture 2x1 ${btoa('\x01\x02\x03\xff\x04\x05\x06\xff')}` }]);
const EMPTY = ok([{ head: 'pixels', rest: 'gen_ref.picture 0x0' }]);

interface Asked { lines: string[]; label: string; options?: Parameters<CoreGraphBinding['applyEdit']>[2] }
/** What the fake's `applyEdit` answers, as the binding's does. */
interface Answered { ok: boolean; undo: string[]; reasons: string[]; lines: string[]; noted?: Map<string, string>; gone?: boolean; unsent?: boolean; unknown?: boolean; took?: string[] }

/** A binding whose edits are kept as asked, with a patch (and layout) the test sets. */
function fakeBinding(patch: string[], answer: (line: string) => CoreAnswer = () => PIXELS, layoutLines: string[] = []) {
    const notices = new Set<(notice: CoreNotice) => void>();
    const heard = new Map<string, Set<(...args: never[]) => void>>();
    const asked: Asked[] = [];
    const requests: string[] = [];
    const doc = docFromLines(patch);
    const layout = docFromLines(layoutLines);
    const session = {
        kinds: KINDS,
        patch: doc,
        layout,
        request: vi.fn(async (line: string) => {
            requests.push(line);
            return answer(line);
        }),
        keepBlob: vi.fn(async () => ok()),
        blobs: vi.fn(async () => []),
        on: (event: string, listener: (...args: never[]) => void) => {
            if (!heard.has(event)) heard.set(event, new Set());
            heard.get(event)!.add(listener);
            return () => heard.get(event)!.delete(listener);
        },
    };
    const say = (event: string, ...args: unknown[]) => heard.get(event)?.forEach((listener) => (listener as (...a: unknown[]) => void)(...args));
    const binding = {
        session,
        model: (): CoreModel => ({ kinds: KINDS, patch: doc, layout }),
        onNotice: (listener: (notice: CoreNotice) => void) => {
            notices.add(listener);
            return () => notices.delete(listener);
        },
        applyEdit: vi.fn(async (build: (model: CoreModel, claimed: ReadonlySet<string>) => string[] | null, label: string, options?: Asked['options']): Promise<Answered> => {
            const lines = build(binding.model(), new Set()) ?? [];
            asked.push({ lines, label, options });
            for (const line of lines) {
                const op = /^(layout |undo )/.test(line) ? null : parseOp(line);
                if (op) applyOp(doc, op);
            }
            if (lines.length) options?.landed?.();
            return { ok: true, undo: lines.map((line) => `undo ${line}`), reasons: [], lines, ...(options?.record === false ? { noted: NOTED } : {}) };
        }),
        takeBackStep: vi.fn(async (_entry: unknown) => true),
        setInput: vi.fn(async (..._args: unknown[]) => true),
        addKind: vi.fn(async () => 'photo'),
    };
    return {
        binding: binding as unknown as CoreGraphBinding,
        raw: binding,
        asked,
        requests,
        say,
        notice: (notice: CoreNotice) => notices.forEach((listener) => listener(notice)),
        kept: (blob: string, from: string) => say('kept', blob, from),
    };
}

/** What an unrecorded edit of the fake left, as `applyEdit` notes it. */
const NOTED = new Map([['what', 'it left']]);

const photo = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'boat.png', { type: 'image/png' });

beforeEach(() => {
    web.on = false;
    _forgetToldForTests();
    toasts.warning.mockClear();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
    _resetCoreModeForTests();
});

describe('a reference', () => {
    it('is sent, added unrecorded, read, then wired as one step with the add', async () => {
        const fake = fakeBinding(['node gen picture.codex']);
        const outcome = await addReference(fake.binding, 'gen', codex, photo());
        expect(outcome).toEqual({ ok: true, node: 'gen_ref' });
        expect(fake.raw.session.keepBlob).toHaveBeenCalledTimes(1);
        expect(fake.asked).toHaveLength(2);
        const [add, wire] = fake.asked as [Asked, Asked];
        expect(add.options).toMatchObject({ record: false });
        expect(add.lines[0]).toMatch(/^node gen_ref picture\.file file=blob:[0-9a-f]{64}:boat\.png$/);
        expect(add.lines[1]).toMatch(/^layout node gen_ref place x=-?\d+ y=-?\d+$/);
        // The wire is recorded with the add before it: ONE step of undo for both.
        expect(wire.lines).toEqual(['wire gen_ref.picture -> gen.image']);
        // What the add left, as it was answered, goes with it: another page's edit of the photo meanwhile is not undone.
        expect(wire.options).toMatchObject({ together: true, prior: { lines: add.lines, undo: add.lines.map((line) => `undo ${line}`), noted: NOTED } });
        expect(wire.options?.record).not.toBe(false);
        expect(fake.requests).toContain('pixels gen_ref.picture 8');
    });

    it('waits while the photo is read', async () => {
        let reads = 0;
        const fake = fakeBinding(['node gen picture.codex'], (line) => (line.startsWith('pixels') && ++reads < 3 ? EMPTY : PIXELS));
        expect((await addReference(fake.binding, 'gen', codex, photo())).ok).toBe(true);
        expect(reads).toBe(3);
        expect(fake.asked).toHaveLength(2);
    });

    it('a file the engine cannot read: taken away again, nothing wired, the engine\'s one line kept', async () => {
        const fake = fakeBinding(['node gen picture.codex'], () => EMPTY);
        const going = addReference(fake.binding, 'gen', codex, photo());
        await vi.waitFor(() => expect(fake.asked).toHaveLength(1));
        fake.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: the PNG file is cut short", node: 'gen_ref' });
        expect(await going).toEqual({ ok: false, why: 'the PNG file is cut short' });
        expect(fake.asked).toHaveLength(2);
        const [add, back] = fake.asked as [Asked, Asked];
        expect(back.lines).toEqual(add.lines.map((line) => `undo ${line}`));
        expect(back.options).toMatchObject({ record: false });
        expect(fake.asked.some((edit) => edit.lines.some((line) => line.startsWith('wire')))).toBe(false);
    });

    it('also when the engine said so before the edit was answered (a small file is read as it lands)', async () => {
        const fake = fakeBinding(['node gen picture.codex'], () => EMPTY);
        fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
            const lines = build(fake.raw.model(), new Set()) ?? [];
            fake.asked.push({ lines, label, options });
            applyOp(fake.raw.model().patch, parseOp(lines[0]!)!);
            fake.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: not a PNG or a JPEG", node: 'gen_ref' });
            return { ok: true, undo: ['del gen_ref'], reasons: [], lines };
        });
        expect(await addReference(fake.binding, 'gen', codex, photo())).toEqual({ ok: false, why: 'not a PNG or a JPEG' });
        expect(fake.asked[1]!.lines).toEqual(['del gen_ref']);
    });

    it('with no free picture input left, sends nothing and adds nothing', async () => {
        const paint = generatorOf(KINDS.get('my.paint'))!;
        const fake = fakeBinding(['node gen my.paint', 'node p picture.fill', 'wire p.picture -> gen.image']);
        expect(await addReference(fake.binding, 'gen', paint, photo())).toEqual({ ok: false, why: 'every reference is in use' });
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(fake.asked).toHaveLength(0);
    });

    it('a photo deleted while it was read (another page): not wired, not a success, and no step of undo asked for', async () => {
        let deleted = false;
        const fake = fakeBinding(['node gen picture.codex'], () => PIXELS);
        fake.raw.session.request.mockImplementation(async (line: string) => {
            if (!deleted) {
                deleted = true;
                fake.raw.model().patch.nodes.delete('gen_ref');
            }
            return line.startsWith('pixels') ? PIXELS : ok();
        });
        const outcome = await addReference(fake.binding, 'gen', codex, photo());
        expect(outcome.ok).toBe(false);
        const wire = fake.asked[1]!;
        expect(wire.lines).toEqual([]);
        // Taken back unrecorded, as a file that could not be read is.
        expect(fake.asked[2]!.options).toMatchObject({ record: false });
    });

    it('inside a group: an input a port of the group feeds is not free, and what feeds it is read one level up', () => {
        const group: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.box', in: [{ name: 'image', flow: 'value', type: 'picture', inside: ['gen.image'] }], out: [] };
        const session = {
            kinds: new Map([...KINDS, ['group.box', group]]),
            patch: docFromLines(['node photo picture.file', 'node g group.box', 'wire photo.picture -> g.image']),
            layout: docFromLines([]),
            insides: new Map([['group.box', { patch: docFromLines(['node gen picture.codex']), layout: docFromLines([]) }]]),
        };
        expect(fedFromOutside(session, 'g', 'gen', codex)).toEqual(new Map([['image', 'photo.picture']]));
        expect(fedFromOutside(session, null, 'gen', codex)).toEqual(new Map());
        // A port wired to nothing outside: fed still, by nothing.
        session.patch = docFromLines(['node g group.box']);
        expect(fedFromOutside(session, 'g', 'gen', codex)).toEqual(new Map([['image', null]]));
    });

    it('refuses a file larger than a blob may be, sending nothing', async () => {
        const fake = fakeBinding(['node gen picture.codex']);
        const big = photo();
        Object.defineProperty(big, 'size', { value: 257 * 1024 * 1024 });
        expect((await addReference(fake.binding, 'gen', codex, big)).ok).toBe(false);
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(fake.asked).toHaveLength(0);
    });

    it('is taken away with its photo as one edit sent at once', async () => {
        const column = 600 - PHOTO_CARD.width - 60;
        const fake = fakeBinding(['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image'], undefined, ['node gen place x=600 y=100', `node gen_ref place x=${column} y=100`]);
        expect(await removeReference(fake.binding, 'gen', 'image')).toBe(true);
        expect(fake.asked).toEqual([{ lines: ['del gen_ref', 'layout del gen_ref'], label: 'Remove reference', options: { holder: null, together: true } }]);
    });

    it('inside a group, a photo an output of the group leads from is only unwired: the output still reads it', async () => {
        const group: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.box', in: [], out: [{ name: 'shown', flow: 'value', type: 'picture', inside: ['gen_ref.picture'] }] };
        const kinds = new Map([...KINDS, ['group.box', group]]);
        const column = 600 - PHOTO_CARD.width - 60;
        const inside = { patch: docFromLines(['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image']), layout: docFromLines(['node gen place x=600 y=100', `node gen_ref place x=${column} y=100`]) };
        const fake = fakeBinding(['node g group.box']);
        Object.assign(fake.raw.session, { kinds, insides: new Map([['group.box', inside]]) });
        fake.raw.model = () => ({ kinds, patch: fake.raw.session.patch, layout: fake.raw.session.layout });
        fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
            const lines = build({ kinds, patch: inside.patch, layout: inside.layout }, new Set()) ?? [];
            fake.asked.push({ lines, label, options });
            return { ok: true, undo: [], reasons: [], lines };
        });
        expect(await removeReference(fake.binding, 'g/gen', 'image')).toBe(true);
        expect(fake.asked[0]!.lines).toEqual(['unwire gen.image']);
    });
});

describe('takes', () => {
    const H = 'd'.repeat(64);
    const PIC = 'e'.repeat(64);

    it('are asked newest first, a count at a time, and their thumbnails once each', async () => {
        const fake = fakeBinding([], (line) => (line.startsWith('results')
            ? ok([{ head: 'result', rest: `gen k1 at=2 in.prompt="b" out.picture=picture:${PIC}:9x9` }, { head: 'result', rest: `gen k0 at=1 in.prompt="a" out.picture=picture:${H}:9x9` }])
            : ok([{ head: 'pixels', rest: `${PIC} 1x1 ${btoa('\x01\x02\x03\xff')}` }])));
        expect((await fetchTakes(fake.raw.session, 'gen', 200))!.map((take) => take.key)).toEqual(['k1', 'k0']);
        expect(fake.requests).toEqual(['results gen 64']);
        const [a, b] = await Promise.all([takeThumb(fake.raw.session, PIC), takeThumb(fake.raw.session, PIC)]);
        expect(a).toBe(b);
        expect(fake.requests.filter((line) => line.startsWith('pixels'))).toEqual([`pixels ${PIC} 96`]);
    });

    it('go back as ONE edit sent at once', async () => {
        const fake = fakeBinding(['node gen picture.codex prompt="a ship"', `node gen_ref picture.file file=blob:${'a'.repeat(64)}`, 'wire gen_ref.picture -> gen.image']);
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9 via.image=gen_ref.file:blob:${H}`)!;
        expect(await goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map([[H, 'boat.png']]))).toBe('changed');
        expect(fake.asked).toEqual([{ lines: ['set gen.prompt "a boat"', `set gen_ref.file blob:${H}:boat.png`], label: 'Back to a take', options: { holder: null, together: true, landed: expect.any(Function) } }]);
    });

    /** An engine that says the hash of what each output holds (`hash <ref>`), and its value (`watch <ref>`). */
    const engine = (hashes: Record<string, string>, values: Record<string, string> = {}) => (line: string): CoreAnswer => {
        const [what, ref] = line.split(' ') as [string, string];
        if (what === 'hash') return ref in hashes ? ok([{ head: 'hash', rest: `${ref} ${hashes[ref]}` }]) : { ok: false, lines: [], reasons: ['no such output'] };
        if (what === 'watch') return ref in values ? ok([{ head: 'value', rest: `${ref} ${values[ref]}` }]) : { ok: false, lines: [], reasons: ['no such output'] };
        return ok();
    };

    it('a picture input it cannot set back (another generator\'s picture) must hold exactly that picture now, by its hash, or nothing is asked: no paid job', async () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const patch = ['node gen picture.codex prompt="a ship"', 'node up picture.codex', 'wire up.picture -> gen.image'];
        const same = fakeBinding(patch, engine({ 'up.picture': H }));
        expect(await goBackToTake(same.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('changed');
        expect(same.requests).toEqual(['hash up.picture']);
        expect(same.asked[0]!.lines).toEqual(['set gen.prompt "a boat"']);
        // Another picture: even one whose small thumbnail is the same (a picture that differs in one pixel), its hash is not.
        const changed = fakeBinding(patch, engine({ 'up.picture': 'f'.repeat(64) }));
        expect(await goBackToTake(changed.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(changed.asked).toEqual([]);
        expect(changed.requests.some((line) => line.startsWith('pixels'))).toBe(false);
        // An engine that cannot say (an older one, a page's): not known, so not asked either.
        const older = fakeBinding(patch, engine({}));
        expect(await goBackToTake(older.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(older.asked).toEqual([]);
        // Nothing wired there now: it cannot come back either, and nothing need be read.
        const unwired = fakeBinding(['node gen picture.codex prompt="a ship"'], engine({}));
        expect(await goBackToTake(unwired.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(unwired.asked).toEqual([]);
        expect(unwired.requests).toEqual([]);
    });

    it('a wired text or number must hold what the take was made from: a take number from a control is read, and a newer one refuses', async () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.take=2 in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const patch = ['node gen picture.codex prompt="a ship"', 'node knob ctl.lfo', 'wire knob.value -> gen.take'];
        const newer = fakeBinding(patch, engine({}, { 'knob.value': '7' }));
        expect(await goBackToTake(newer.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(newer.asked).toEqual([]);
        // Read once, and let go again: the page does not watch it.
        expect(newer.requests).toEqual(['watch knob.value', 'unwatch knob.value']);
        const same = fakeBinding(patch, engine({}, { 'knob.value': '2' }));
        expect(await goBackToTake(same.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('changed');
        expect(same.asked[0]!.lines).toEqual(['set gen.prompt "a boat"']);
        // A wired prompt: its words must be the take's.
        const words = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const wiredWords = ['node gen picture.codex', 'node said picture.file', 'wire said.said -> gen.prompt'];
        expect(await goBackToTake(fakeBinding(wiredWords, engine({}, { 'said.said': '"a ship"' })).binding, 'gen', KINDS.get('picture.codex'), words, new Map())).toBe('gone');
        expect(await goBackToTake(fakeBinding(wiredWords, engine({}, { 'said.said': '"a boat"' })).binding, 'gen', KINDS.get('picture.codex'), words, new Map())).toBe('same');
    });

    it('a take of a node that is of another kind now is not brought back: its key cannot be had again', async () => {
        const take = parseTake(`gen k at=1 kind=picture.banana in.prompt="a boat" out.picture=picture:${PIC}:9x9`)!;
        const fake = fakeBinding(['node gen picture.codex prompt="a ship"'], engine({}));
        expect(await goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(fake.asked).toEqual([]);
    });

    it('stops a job that starts after going back after all, and takes its own step back for good; a job answered from what was kept is left', async () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const mine = { verbs: [], inverse: [], label: 'Back to a take', scope: 'graph' };
        // [what is heard once the edit landed, whether it is stopped, whether the step is taken back and the take dimmed]
        const cases: ReadonlyArray<readonly [readonly JobNews[], boolean, boolean]> = [
            [[{ what: 'started' }], true, true],
            [[{ what: 'waiting', waits: 'worker' }], true, true],
            [[{ what: 'done', kept: true, seconds: 0 }], false, false],
            [[{ what: 'waiting', waits: 'missing' }], false, false],
            // Every worker's kind starts nothing: it waits for a press. Nothing to stop; the step is taken back all the same.
            [[{ what: 'waiting', waits: 'press' }], false, true],
            // A job pressed for before going back runs to its end; its progress and its end are not this edit's, only what comes after it answers.
            [[{ what: 'progress', amount: 0.5, word: 'making' }], false, false],
            [[{ what: 'progress', amount: 0.5, word: 'making' }, { what: 'done', kept: false, seconds: 3 }, { what: 'waiting', waits: 'press' }], false, true],
            [[{ what: 'progress', amount: 0.5, word: 'making' }, { what: 'done', kept: false, seconds: 3 }, { what: 'done', kept: true, seconds: 0 }], false, false],
        ];
        for (const [heard, stopped, takenBack] of cases) {
            useHistoryStore.setState({ entries: [], cursor: 0 });
            const fake = fakeBinding(['node gen picture.codex prompt="a ship"'], () => ok());
            fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
                const lines = build(fake.raw.model(), new Set()) ?? [];
                fake.asked.push({ lines, label, options });
                // Said while the edit waited its turn: another page's job, or an earlier one. Not this edit's.
                fake.say('job', 'gen', { what: 'started' });
                fake.say('job', 'gen', { what: 'done', kept: true, seconds: 0 });
                useHistoryStore.setState({ entries: [mine as never], cursor: 1 });
                options?.landed?.();
                return { ok: true, undo: ['set gen.prompt "a ship"'], reasons: [], lines };
            });
            const costly = vi.fn();
            expect(await goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map(), costly)).toBe('changed');
            fake.say('job', 'other', { what: 'started' });
            // The job the edit stopped as it landed says so: nothing is settled by it.
            fake.say('job', 'gen', { what: 'stopped' });
            for (const news of heard) fake.say('job', 'gen', news);
            await new Promise((resolve) => setTimeout(resolve, 0));
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(fake.requests.includes('cancel gen'), JSON.stringify(heard)).toBe(stopped);
            expect(fake.raw.takeBackStep.mock.calls, JSON.stringify(heard)).toEqual(takenBack ? [[mine]] : []);
            expect(costly, JSON.stringify(heard)).toHaveBeenCalledTimes(takenBack ? 1 : 0);
        }
        useHistoryStore.getState().clear();
    });

    it('acts on no job after an edit of the patch heard once it landed: whose job comes next can no longer be told', async () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        for (const event of ['op', 'inside'] as const) {
            const fake = fakeBinding(['node gen picture.codex prompt="a ship"'], () => ok());
            const costly = vi.fn();
            expect(await goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map(), costly)).toBe('changed');
            // A node inside a group moved first: where it is drawn starts no job, and the watch goes on.
            fake.say('inside', 'group.box', 'layout node gen place x=1 y=2');
            if (event === 'op') fake.say('op', parseOp('set gen.prompt "a ship on fire"'), 'set gen.prompt "a ship on fire"');
            else fake.say('inside', 'group.box', 'set gen.prompt "a ship on fire"');
            fake.say('job', 'gen', { what: 'started' });
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(fake.requests).not.toContain('cancel gen');
            expect(fake.raw.takeBackStep).not.toHaveBeenCalled();
            expect(costly).not.toHaveBeenCalled();
        }
        // Only a node drawn elsewhere: the job after it is still this edit's, and is stopped.
        const moved = fakeBinding(['node gen picture.codex prompt="a ship"'], () => ok());
        expect(await goBackToTake(moved.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('changed');
        moved.say('inside', 'group.box', 'layout node gen place x=1 y=2');
        moved.say('job', 'gen', { what: 'started' });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(moved.requests).toContain('cancel gen');
    });

    it('watches from when the edit lands, however long it waited its turn behind other edits', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const fake = fakeBinding(['node gen picture.codex prompt="a ship"'], () => ok());
        const real = fake.raw.applyEdit.getMockImplementation()!;
        let turn: () => void = () => {};
        fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
            await new Promise<void>((resolve) => {
                turn = resolve;
            });
            return real(build, label, options);
        });
        const costly = vi.fn();
        const going = goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map(), costly);
        await vi.waitFor(() => expect(fake.raw.applyEdit).toHaveBeenCalled());
        // Thirty seconds behind an edit asked before it.
        await vi.advanceTimersByTimeAsync(30_000);
        turn();
        expect(await going).toBe('changed');
        await vi.advanceTimersByTimeAsync(1_000);
        fake.say('job', 'gen', { what: 'started' });
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.requests).toContain('cancel gen');
        await vi.waitFor(() => expect(costly).toHaveBeenCalledTimes(1));
    });

    it('reads a wired value afresh just before going back, also one the page watches (whose last word may be old), and keeps the page\'s watch', async () => {
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.take=2 in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const fake = fakeBinding(['node gen picture.codex prompt="a ship"', 'node knob ctl.lfo', 'wire knob.value -> gen.take'], engine({}, { 'knob.value': '7' }));
        // The page watches it, and the last it heard was 2.
        Object.assign(fake.raw.session, { watched: new Set(['knob.value']), values: new Map([['knob.value', '2']]) });
        // The strip judges by what the page heard last, asking nothing.
        expect(await judgeTakes(fake.binding, 'gen', KINDS.get('picture.codex'), [take], new Set())).toEqual(new Map([['k', null]]));
        expect(fake.requests).toEqual([]);
        // Going back asks: 7 now.
        expect(await goBackToTake(fake.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(fake.asked).toEqual([]);
        expect(fake.requests).toEqual(['watch knob.value']);
    });

    it('judges every take at once, reading each output once: a take whose input changed, one whose photo is gone, and a free one', async () => {
        const free = parseTake(`gen k1 at=2 kind=picture.codex in.prompt="a" in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const other = parseTake(`gen k2 at=1 kind=picture.codex in.prompt="b" in.image=picture:${'1'.repeat(64)}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const photoGone = parseTake(`gen k3 at=0 kind=picture.codex in.prompt="c" in.image2=picture:${'2'.repeat(64)}:9x9 in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9 via.image2=p.file:blob:${'3'.repeat(64)}`)!;
        const fake = fakeBinding(['node gen picture.codex', 'node up picture.codex', 'wire up.picture -> gen.image'], engine({ 'up.picture': H }));
        const judged = await judgeTakes(fake.binding, 'gen', KINDS.get('picture.codex'), [free, other, photoGone], new Set());
        expect(judged).toEqual(new Map([['k1', null], ['k2', 'changed'], ['k3', 'photo']]));
        expect(fake.requests).toEqual(['hash up.picture']);
    });

    it('is kept beside the patch before it becomes a photo on the canvas, at the level it was let go at', async () => {
        const fake = fakeBinding([], (line) => ok(line.startsWith('results keep') ? [{ head: 'keeping', rest: PIC }] : []));
        const dropping = dropTakeOnCanvas(fake.binding, PIC, { x: 10, y: 20 }, 'g');
        await vi.waitFor(() => expect(fake.requests).toContain(`results keep ${PIC}`));
        expect(fake.asked).toEqual([]);
        // Another picture's `kept` is not this one.
        fake.kept(H, 'f'.repeat(64));
        fake.kept(H, PIC);
        // Made where it was let go (inside `g`), whatever the canvas shows by now.
        expect(await dropping).toBe('g/file');
        expect(fake.asked).toEqual([{ lines: [`node file picture.file file=blob:${H}:take.png`, 'layout node file place x=10 y=20'], label: 'Add picture.file', options: { holder: 'g' } }]);
    });

    it('a take the engine will not keep makes nothing', async () => {
        const fake = fakeBinding([], () => ({ ok: false, lines: [], reasons: ['no result names it'] }));
        expect(await keepTake(fake.binding.session, PIC)).toBeNull();
        expect(await dropTakeOnCanvas(fake.binding, PIC, { x: 0, y: 0 })).toBeNull();
        expect(fake.asked).toEqual([]);
    });
});

describe('inside groups', () => {
    const H = 'd'.repeat(64);
    const PIC = 'e'.repeat(64);
    /** `outer` holds `inner`, which holds `gen`; each passes a picture port down, `inner` a prompt too. */
    const nested = (rootLines: string[], outerLines: string[] = ['node inner group.inner']) => {
        const inner: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.inner', in: [{ name: 'pic', flow: 'value', type: 'picture', inside: ['gen.image'] }, { name: 'words', flow: 'value', type: 'text', inside: ['gen.prompt'] }], out: [] };
        const outer: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.outer', in: [{ name: 'pic', flow: 'value', type: 'picture', inside: ['inner.pic'] }, { name: 'words', flow: 'value', type: 'text', inside: ['inner.words'] }], out: [] };
        const kinds = new Map([...KINDS, [inner.id, inner], [outer.id, outer]]);
        return {
            kinds,
            patch: docFromLines(rootLines),
            layout: docFromLines([]),
            insides: new Map([
                ['group.outer', { patch: docFromLines(outerLines), layout: docFromLines([]) }],
                ['group.inner', { patch: docFromLines(['node gen picture.codex prompt="inside"']), layout: docFromLines([]) }],
            ]),
        };
    };

    it('follows a port\'s lead up through every group it passes, to the wire or the value that feeds it', () => {
        const wired = nested(['node photo picture.file', 'node outer group.outer words="a boat"', 'wire photo.picture -> outer.pic']);
        expect(outsideSources(wired, 'outer/inner', 'gen', ['image', 'prompt', 'take'])).toEqual(new Map([
            ['image', { wire: 'photo.picture' }],
            ['prompt', { value: '"a boat"' }],
        ]));
        expect(fedFromOutside(wired, 'outer/inner', 'gen', codex)).toEqual(new Map([['image', 'photo.picture']]));
        // Nothing fed at the top: the picture is empty, the words the node's own.
        const bare = nested(['node outer group.outer']);
        expect(outsideSources(bare, 'outer/inner', 'gen', ['image', 'prompt'])).toEqual(new Map([['image', { none: true }], ['prompt', { none: true }]]));
        // A value set on the inner group, none on the outer: the inner's.
        const innerSet = nested(['node outer group.outer'], ['node inner group.inner words="a kite"']);
        expect(outsideSources(innerSet, 'outer/inner', 'gen', ['prompt']).get('prompt')).toEqual({ value: '"a kite"' });
    });

    it('a take made with no picture, where a group\'s port now feeds one, is not free: the input is not empty now', async () => {
        const take = parseTake(`outer/inner/gen k at=1 kind=picture.codex in.prompt="inside" in.image=picture:- out.picture=picture:${PIC}:9x9`)!;
        const fake = fakeBinding([]);
        const world = nested(['node photo picture.file', 'node outer group.outer', 'wire photo.picture -> outer.pic']);
        Object.assign(fake.raw.session, world);
        fake.raw.model = () => ({ kinds: world.kinds, patch: world.patch, layout: world.layout });
        expect(await judgeTakes(fake.binding, 'outer/inner/gen', KINDS.get('picture.codex'), [take], new Set())).toEqual(new Map([['k', 'changed']]));
        // Fed by nothing: empty, as it was made.
        world.patch = docFromLines(['node outer group.outer']);
        Object.assign(fake.raw.session, { patch: world.patch });
        expect(await judgeTakes(fake.binding, 'outer/inner/gen', KINDS.get('picture.codex'), [take], new Set())).toEqual(new Map([['k', null]]));
    });

    it('a picture fed from two groups up is read where it comes from, by its hash', async () => {
        const take = parseTake(`outer/inner/gen k at=1 kind=picture.codex in.prompt="inside" in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const fake = fakeBinding([], (line) => (line === 'hash up.picture' ? ok([{ head: 'hash', rest: `up.picture ${H}` }]) : ok()));
        const world = nested(['node up picture.codex', 'node outer group.outer', 'wire up.picture -> outer.pic']);
        Object.assign(fake.raw.session, world);
        fake.raw.model = () => ({ kinds: world.kinds, patch: world.patch, layout: world.layout });
        expect(await judgeTakes(fake.binding, 'outer/inner/gen', KINDS.get('picture.codex'), [take], new Set())).toEqual(new Map([['k', null]]));
        expect(fake.requests).toEqual(['hash up.picture']);
    });

    it('goes back to a photo at the generator\'s own level inside a group: the engine names it from the top, and its file is set', async () => {
        const group: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.box', in: [], out: [] };
        const kinds = new Map([...KINDS, ['group.box', group]]);
        const inside = { patch: docFromLines(['node gen picture.codex prompt="a boat"', `node photo picture.file file=blob:${'a'.repeat(64)}:b.png`, 'wire photo.picture -> gen.image']), layout: docFromLines([]) };
        const take = parseTake(`g/gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${'1'.repeat(64)}:9x9 out.picture=picture:${PIC}:9x9 via.image=g/photo.file:blob:${H}`)!;
        const fake = fakeBinding(['node g group.box'], () => ok());
        Object.assign(fake.raw.session, { kinds, insides: new Map([['group.box', inside]]) });
        fake.raw.model = () => ({ kinds, patch: fake.raw.session.patch, layout: fake.raw.session.layout });
        fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
            const lines = build({ kinds, patch: inside.patch, layout: inside.layout }, new Set()) ?? [];
            fake.asked.push({ lines, label, options });
            return { ok: true, undo: [], reasons: [], lines };
        });
        // Its file is beside the patch: free, and set, not read as a picture from elsewhere.
        expect(await goBackToTake(fake.binding, 'g/gen', KINDS.get('picture.codex'), take, new Map([[H, 'boat.png']]))).toBe('changed');
        expect(fake.asked[0]!.lines).toEqual([`set photo.file blob:${H}:boat.png`]);
        expect(fake.requests.filter((line) => line.startsWith('hash') || line.startsWith('pixels'))).toEqual([]);
        // Its file not beside the patch: gone, for the same reason as at the top.
        expect(await judgeTakes(fake.binding, 'g/gen', KINDS.get('picture.codex'), [take], new Set())).toEqual(new Map([['k', 'photo']]));
    });
});

describe('a photo an output of the group shows', () => {
    it('keeps its file when going back inside the group: a new photo is made for the take, as for one another wire reads', async () => {
        const H = 'd'.repeat(64);
        const PIC = 'e'.repeat(64);
        const group: Kind = { ...(KINDS.get('picture.fill') as Kind), id: 'group.box', in: [], out: [{ name: 'shown', flow: 'value', type: 'picture', inside: ['photo.picture'] }] };
        const kinds = new Map([...KINDS, ['group.box', group]]);
        const inside = { patch: docFromLines(['node gen picture.codex prompt="a boat"', `node photo picture.file file=blob:${'a'.repeat(64)}:b.png`, 'wire photo.picture -> gen.image']), layout: docFromLines([]) };
        const take = parseTake(`g/gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${'1'.repeat(64)}:9x9 out.picture=picture:${PIC}:9x9 via.image=g/photo.file:blob:${H}`)!;
        const fake = fakeBinding(['node g group.box'], () => ok());
        Object.assign(fake.raw.session, { kinds, insides: new Map([['group.box', inside]]) });
        fake.raw.model = () => ({ kinds, patch: fake.raw.session.patch, layout: fake.raw.session.layout });
        fake.raw.applyEdit.mockImplementationOnce(async (build, label, options) => {
            const lines = build({ kinds, patch: inside.patch, layout: inside.layout }, new Set()) ?? [];
            fake.asked.push({ lines, label, options });
            return { ok: true, undo: [], reasons: [], lines };
        });
        expect(await goBackToTake(fake.binding, 'g/gen', KINDS.get('picture.codex'), take, new Map([[H, 'boat.png']]))).toBe('changed');
        const lines = fake.asked[0]!.lines;
        expect(lines.some((line) => line.startsWith('set photo.file'))).toBe(false);
        expect(lines[0]).toBe(`node gen_ref picture.file file=blob:${H}:boat.png`);
        expect(lines.at(-1)).toBe('wire gen_ref.picture -> gen.image');
    });
});

describe('a photo read, and one not taken', () => {
    it('gives up at its deadline also while a pixels asked is not answered, and lets the late answer go', async () => {
        let answer: (value: CoreAnswer) => void = () => {};
        const fake = fakeBinding(['node gen picture.codex']);
        fake.raw.session.request.mockImplementation(() => new Promise<CoreAnswer>((resolve) => {
            answer = resolve;
        }));
        const read = await Promise.race([photoRead(fake.binding, 'gen_ref', 20), new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000))]);
        expect(read).toEqual({ ok: false, why: 'the photo took too long to read' });
        answer(PIXELS);
    });

    it('a photo that could not be taken back because the connection went: asked again once the patch is read again', async () => {
        const fake = fakeBinding(['node gen picture.codex'], () => EMPTY);
        let first = true;
        const real = fake.raw.applyEdit.getMockImplementation()!;
        fake.raw.applyEdit.mockImplementation(async (build, label, options) => {
            if (options?.record === false && fake.asked.length === 1 && first) {
                first = false;
                return { ok: false, undo: [], reasons: [], lines: [], gone: true, unsent: true };
            }
            return real(build, label, options);
        });
        const going = addReference(fake.binding, 'gen', codex, photo());
        await vi.waitFor(() => expect(fake.asked).toHaveLength(1));
        fake.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: this PNG is damaged", node: 'gen_ref' });
        await vi.waitFor(() => expect(first).toBe(false));
        fake.say('loaded', {});
        expect(await going).toEqual({ ok: false, why: 'this PNG is damaged' });
        expect(fake.asked[1]!.lines).toEqual(fake.asked[0]!.lines.map((line) => `undo ${line}`));
    });

    it('a photo that could not be taken back stays in sight, and says so; one taken up by another page meanwhile is left to it', async () => {
        const refused = fakeBinding(['node gen picture.codex'], () => EMPTY);
        const real = refused.raw.applyEdit.getMockImplementation()!;
        refused.raw.applyEdit.mockImplementation(async (build, label, options) => (refused.asked.length === 1 ? { ok: false, undo: [], reasons: ['refused'], lines: [] } : real(build, label, options)));
        const going = addReference(refused.binding, 'gen', codex, photo());
        await vi.waitFor(() => expect(refused.asked).toHaveLength(1));
        refused.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: this PNG is damaged", node: 'gen_ref' });
        expect(await going).toEqual({ ok: false, why: 'this PNG is damaged; the photo stays on the canvas' });

        const taken = fakeBinding(['node gen picture.codex', 'node show picture.out'], () => EMPTY);
        const adding = addReference(taken.binding, 'gen', codex, photo());
        await vi.waitFor(() => expect(taken.asked).toHaveLength(1));
        applyOp(taken.raw.model().patch, parseOp('wire gen_ref.picture -> show.picture')!);
        taken.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: this PNG is damaged", node: 'gen_ref' });
        expect(await adding).toEqual({ ok: false, why: 'this PNG is damaged' });
        // Asked for nothing: another page reads it now.
        expect(taken.asked[1]!.lines).toEqual([]);
    });

    it('a photo the engine took before the connection went, with no step of undo: taken back once the patch is read again, if it is still the one this page left', async () => {
        const fake = fakeBinding(['node gen picture.codex'], () => EMPTY);
        const real = fake.raw.applyEdit.getMockImplementation()!;
        let calls = 0;
        fake.raw.applyEdit.mockImplementation(async (build, label, options) => {
            calls += 1;
            // The node line was taken, then the connection went before the place line was answered.
            if (calls === 1) {
                const made = await real(build, label, options);
                return { ok: false, undo: made.undo.slice(0, 1), reasons: ['the connection to the engine went away while the edit was being asked for'], lines: made.lines, gone: true, unknown: true, took: made.lines.slice(0, 1) };
            }
            // Asked while the connection is still gone.
            if (calls === 2) return { ok: false, undo: [], reasons: [], lines: [], gone: true, unsent: true };
            return real(build, label, options);
        });
        const going = addReference(fake.binding, 'gen', codex, photo());
        await vi.waitFor(() => expect(calls).toBe(2));
        fake.say('loaded', {});
        expect(await going).toEqual({ ok: false, why: 'the connection to the engine went away while the edit was being asked for' });
        expect(fake.asked[1]!.lines).toEqual([`undo ${fake.asked[0]!.lines[0]}`]);
        expect(fake.asked[1]!.options).toMatchObject({ record: false });
    });

    it('a photo whose taking back is not answered (a read never answered holds the queue): the card hears in a few seconds that it may stay, and the taking back goes on', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const fake = fakeBinding(['node gen picture.codex'], () => EMPTY);
        const real = fake.raw.applyEdit.getMockImplementation()!;
        let hung = false;
        fake.raw.applyEdit.mockImplementation((build, label, options) => {
            if (!fake.asked.length) return real(build, label, options);
            hung = true;
            return new Promise<Answered>(() => {});
        });
        let said: unknown = 'waiting';
        const going = addReference(fake.binding, 'gen', codex, photo()).then((outcome) => (said = outcome));
        await vi.waitFor(() => expect(fake.asked).toHaveLength(1));
        fake.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: this PNG is damaged", node: 'gen_ref' });
        await vi.waitFor(() => expect(hung).toBe(true));
        await vi.advanceTimersByTimeAsync(4_000);
        expect(said).toBe('waiting');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await going).toEqual({ ok: false, why: 'this PNG is damaged; the photo may stay on the canvas' });
    });

    it('a replacement chosen later wins: an older one still being sent is never set after it', async () => {
        const fake = fakeBinding(['node p picture.file']);
        let release: () => void = () => {};
        const slow = new Promise<void>((resolve) => {
            release = resolve;
        });
        fake.raw.session.keepBlob.mockImplementationOnce(async () => {
            await slow;
            return ok();
        });
        const big = replacePhoto(fake.binding, 'p', new File([new Uint8Array([1])], 'big.png', { type: 'image/png' }));
        await vi.waitFor(() => expect(fake.raw.session.keepBlob).toHaveBeenCalledTimes(1));
        const small = await replacePhoto(fake.binding, 'p', new File([new Uint8Array([2])], 'small.png', { type: 'image/png' }));
        expect(small).toEqual({ ok: true, node: 'p' });
        release();
        expect(await big).toEqual({ ok: false, why: '', stale: true });
        expect(fake.raw.setInput).toHaveBeenCalledTimes(1);
        expect(String(fake.raw.setInput.mock.calls[0]![2])).toMatch(/:small\.png$/);
    });
});

describe('photos dropped on the canvas', () => {
    it('make a Photo node each where they were let go, stacked, as ONE edit and one step; other files are left out', async () => {
        const fake = fakeBinding([]);
        const { ids, failed } = await dropPhotosOnCanvas(fake.binding, [photo(), new File(['x'], 'a.wav', { type: 'audio/wav' }), photo()], { x: 100, y: 50 });
        expect(failed).toEqual([]);
        expect(fake.raw.session.keepBlob).toHaveBeenCalledTimes(2);
        expect(fake.asked).toHaveLength(1);
        const [edit] = fake.asked as [Asked];
        expect(edit.label).toBe('Add photos');
        expect(edit.options).toMatchObject({ holder: null });
        expect(edit.options?.record).not.toBe(false);
        expect(edit.lines).toEqual([
            expect.stringMatching(/^node file picture\.file file=blob:[0-9a-f]{64}:boat\.png$/),
            'layout node file place x=100 y=50',
            expect.stringMatching(/^node file2 picture\.file file=blob:[0-9a-f]{64}:boat\.png$/),
            'layout node file2 place x=100 y=306',
        ]);
        expect(ids).toEqual(['file', 'file2']);
    });

    it('are made at the level they were let go at, and a file not taken is said while the others are made', async () => {
        const fake = fakeBinding([]);
        const big = photo();
        Object.defineProperty(big, 'size', { value: 257 * 1024 * 1024 });
        const { ids, failed } = await dropPhotosOnCanvas(fake.binding, [photo(), big], { x: 0, y: 0 }, 'g');
        expect(ids).toEqual(['g/file']);
        expect(fake.asked[0]!.options).toMatchObject({ holder: 'g' });
        expect(failed).toEqual([{ name: 'boat.png', why: 'larger than a photo may be (256 MiB)' }]);
        expect(toasts.warning).toHaveBeenCalledWith('A photo was not taken', expect.objectContaining({ description: 'boat.png: larger than a photo may be (256 MiB)' }));
    });

    it('in a page, make nothing and say why once', async () => {
        web.on = true;
        const fake = fakeBinding([]);
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(toasts.warning).toHaveBeenCalledTimes(1);
        expect(toasts.warning.mock.calls[0]![0]).toBe('Photos need the desktop app');
    });

    it('in a browser page with no ?core=, which now runs the page\'s engine when the build holds it: the same', async () => {
        web.on = null;
        vi.stubGlobal('__OJ_CORE_WEB_STAGED__', true);
        window.history.replaceState(null, '', '/');
        _resetCoreModeForTests();
        const fake = fakeBinding([]);
        expect(await dropPhotosOnCanvas(fake.binding, [photo(), photo()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(fake.raw.applyEdit).not.toHaveBeenCalled();
        expect(toasts.warning).toHaveBeenCalledTimes(1);
        // `?core=old` there is the old engine: not a page's core, so it is not told.
        window.history.replaceState(null, '', '/?core=old');
        _resetCoreModeForTests();
        _forgetToldForTests();
        await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 });
        expect(toasts.warning).toHaveBeenCalledTimes(1);
    });
});
