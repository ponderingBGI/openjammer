/**
 * The flows that bring photos and takes in (`corePhotos.ts`), on a fake
 * binding: a reference is sent, added unrecorded, read, then wired in ONE
 * recorded step with the add (`prior`); a file the engine cannot read is
 * taken away and nothing is wired, also when the engine said so before the
 * edit's answer; a slot taken away and a take gone back to are each one edit
 * sent at once; a take is kept before it becomes a photo; a page's engine
 * makes no photo and says why once.
 */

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
import { _forgetToldForTests, fedFromOutside, addReference, dropPhotosOnCanvas, dropTakeOnCanvas, fetchTakes, goBackToTake, keepTake, removeReference, takeThumb } from '../corePhotos';
import type { CoreGraphBinding, CoreNotice } from '../coreGraph';
import type { CoreAnswer } from '../CoreSession';
import { generatorOf } from '../corePictures';
import type { CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Kind } from '../protocol';
import { parseTake } from '../pictureRefs';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const codex = generatorOf(KINDS.get('picture.codex'))!;
const ok = (lines: Array<{ head: string; rest: string }> = []): CoreAnswer => ({ ok: true, lines, reasons: [] });
const PIXELS = ok([{ head: 'pixels', rest: `gen_ref.picture 2x1 ${btoa('\x01\x02\x03\xff\x04\x05\x06\xff')}` }]);
const EMPTY = ok([{ head: 'pixels', rest: 'gen_ref.picture 0x0' }]);

interface Asked { lines: string[]; label: string; options?: Parameters<CoreGraphBinding['applyEdit']>[2] }

/** A binding whose edits are kept as asked, with a patch the test sets. */
function fakeBinding(patch: string[], answer: (line: string) => CoreAnswer = () => PIXELS) {
    const notices = new Set<(notice: CoreNotice) => void>();
    const kept = new Set<(blob: string, from?: string) => void>();
    const asked: Asked[] = [];
    const requests: string[] = [];
    const doc = docFromLines(patch);
    const session = {
        kinds: KINDS,
        request: vi.fn(async (line: string) => {
            requests.push(line);
            return answer(line);
        }),
        keepBlob: vi.fn(async () => ok()),
        blobs: vi.fn(async () => []),
        on: (event: string, listener: (blob: string, from?: string) => void) => {
            if (event !== 'kept') return () => {};
            kept.add(listener);
            return () => kept.delete(listener);
        },
    };
    const binding = {
        session,
        model: (): CoreModel => ({ kinds: KINDS, patch: doc, layout: docFromLines([]) }),
        onNotice: (listener: (notice: CoreNotice) => void) => {
            notices.add(listener);
            return () => notices.delete(listener);
        },
        applyEdit: vi.fn(async (build: (model: CoreModel, claimed: ReadonlySet<string>) => string[] | null, label: string, options?: Asked['options']) => {
            const lines = build(binding.model(), new Set()) ?? [];
            asked.push({ lines, label, options });
            for (const line of lines) {
                const op = /^(layout |undo )/.test(line) ? null : parseOp(line);
                if (op) applyOp(doc, op);
            }
            return { ok: true, undo: lines.map((line) => `undo ${line}`), reasons: [], lines };
        }),
        setInput: vi.fn(async () => true),
        addKind: vi.fn(async () => 'photo'),
    };
    return {
        binding: binding as unknown as CoreGraphBinding,
        raw: binding,
        asked,
        requests,
        notice: (notice: CoreNotice) => notices.forEach((listener) => listener(notice)),
        kept: (blob: string, from: string) => kept.forEach((listener) => listener(blob, from)),
    };
}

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
        expect(wire.options).toMatchObject({ together: true, prior: { lines: add.lines, undo: add.lines.map((line) => `undo ${line}`) } });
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
            fake.notice({ level: 'failed', text: "node 'gen_ref' cannot read its file: not a PNG or a JPEG", node: 'gen_ref' });
            return { ok: true, undo: ['del gen_ref'], reasons: [], lines };
        });
        expect(await addReference(fake.binding, 'gen', codex, photo())).toEqual({ ok: false, why: 'not a PNG or a JPEG' });
        expect(fake.asked[1]!.lines).toEqual(['del gen_ref']);
    });

    it('with no free picture input left, sends nothing and adds nothing', async () => {
        const comfy = generatorOf(KINDS.get('picture.comfyui'))!;
        const fake = fakeBinding(['node gen picture.comfyui', 'node p picture.fill', 'wire p.picture -> gen.image']);
        expect(await addReference(fake.binding, 'gen', comfy, photo())).toEqual({ ok: false, why: 'every reference is in use' });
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
        const fake = fakeBinding(['node gen picture.codex', 'node gen_ref picture.file', 'wire gen_ref.picture -> gen.image']);
        expect(await removeReference(fake.binding, 'gen', 'image')).toBe(true);
        expect(fake.asked).toEqual([{ lines: ['del gen_ref'], label: 'Remove reference', options: { holder: null, together: true } }]);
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
        expect(fake.asked).toEqual([{ lines: ['set gen.prompt "a boat"', `set gen_ref.file blob:${H}:boat.png`], label: 'Back to a take', options: { holder: null, together: true } }]);
    });

    it('a picture input it cannot set back (another generator\'s picture) must hold the same picture now, or nothing is asked: no paid job', async () => {
        const SAME = btoa('\x01\x02\x03\xff');
        const OTHER = btoa('\x09\x09\x09\xff');
        const take = parseTake(`gen k at=1 kind=picture.codex in.prompt="a boat" in.image=picture:${H}:9x9 out.picture=picture:${PIC}:9x9`)!;
        const patch = ['node gen picture.codex prompt="a ship"', 'node up picture.codex', 'wire up.picture -> gen.image'];
        const pixels = (now: string) => (line: string) => ok([{ head: 'pixels', rest: `x 1x1 ${line.startsWith(`pixels ${H}`) ? SAME : now}` }]);
        const same = fakeBinding(patch, pixels(SAME));
        expect(await goBackToTake(same.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('changed');
        expect(same.requests).toEqual([`pixels ${H} 32`, 'pixels up.picture 32']);
        expect(same.asked[0]!.lines).toEqual(['set gen.prompt "a boat"']);
        const changed = fakeBinding(patch, pixels(OTHER));
        expect(await goBackToTake(changed.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(changed.asked).toEqual([]);
        // Nothing wired there now: it cannot come back either.
        const unwired = fakeBinding(['node gen picture.codex prompt="a ship"'], pixels(SAME));
        expect(await goBackToTake(unwired.binding, 'gen', KINDS.get('picture.codex'), take, new Map())).toBe('gone');
        expect(unwired.asked).toEqual([]);
    });

    it('is kept beside the patch before it becomes a photo on the canvas', async () => {
        const fake = fakeBinding([], (line) => ok(line.startsWith('results keep') ? [{ head: 'keeping', rest: PIC }] : []));
        const dropping = dropTakeOnCanvas(fake.binding, PIC, { x: 10, y: 20 });
        await vi.waitFor(() => expect(fake.requests).toContain(`results keep ${PIC}`));
        expect(fake.raw.addKind).not.toHaveBeenCalled();
        // Another picture's `kept` is not this one.
        fake.kept(H, 'f'.repeat(64));
        fake.kept(H, PIC);
        expect(await dropping).toBe('photo');
        expect(fake.raw.addKind).toHaveBeenCalledWith('picture.file', { x: 10, y: 20 }, new Map(), new Map([['file', `blob:${H}:take.png`]]));
    });

    it('a take the engine will not keep makes nothing', async () => {
        const fake = fakeBinding([], () => ({ ok: false, lines: [], reasons: ['no result names it'] }));
        expect(await keepTake(fake.binding.session, PIC)).toBeNull();
        expect(await dropTakeOnCanvas(fake.binding, PIC, { x: 0, y: 0 })).toBeNull();
        expect(fake.raw.addKind).not.toHaveBeenCalled();
    });
});

describe('photos dropped on the canvas', () => {
    it('make a Photo node each where they were let go, stacked, as ONE edit and one step; other files are left out', async () => {
        const fake = fakeBinding([]);
        const ids = await dropPhotosOnCanvas(fake.binding, [photo(), new File(['x'], 'a.wav', { type: 'audio/wav' }), photo()], { x: 100, y: 50 });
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

    it('in a page, make nothing and say why once', async () => {
        web.on = true;
        const fake = fakeBinding([]);
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual([]);
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual([]);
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
        expect(await dropPhotosOnCanvas(fake.binding, [photo(), photo()], { x: 0, y: 0 })).toEqual([]);
        expect(await dropPhotosOnCanvas(fake.binding, [photo()], { x: 0, y: 0 })).toEqual([]);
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
