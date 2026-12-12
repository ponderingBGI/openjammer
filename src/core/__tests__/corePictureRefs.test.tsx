/**
 * The Picture card's reference slots and takes strip, and a Photo's face:
 * the slots a kind with four, one or no picture input shows; the three ways
 * a photo comes in (drop, paste, the plus by click or keyboard) ending in one
 * flow; a slot being read and one that failed; removing by the control and
 * by Delete; the strip from the second take, the ring, a dimmed take that
 * does nothing, going back by click and by the arrows and Enter, the words
 * the field then shows; a Photo empty, with its words on hover, and failed.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flows = vi.hoisted(() => ({
    addReference: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as { ok: true } | { ok: false; why: string }),
    removeReference: vi.fn(async (..._args: unknown[]) => true),
    goBackToTake: vi.fn(async (..._args: unknown[]) => 'changed' as string),
    takeToReference: vi.fn(async (..._args: unknown[]) => true),
    wireReference: vi.fn(async (..._args: unknown[]) => true),
    replacePhoto: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as { ok: true } | { ok: false; why: string; stale?: true }),
    // Each take judged free unless a test says otherwise (`corePhotos.test.ts` judges for real).
    judgeTakes: vi.fn(async (..._args: unknown[]) => new Map<string, 'photo' | 'changed' | null>()),
}));
vi.mock('../corePhotos', async (original) => ({ ...(await original<typeof import('../corePhotos')>()), ...flows }));

import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { CorePhotoCard } from '../../components/Nodes/CorePhotoCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import type { CoreNotice } from '../coreGraph';
import { generatorOf } from '../corePictures';
import { _forgetPicturesForTests } from '../corePictureFeed';
import { _forgetJobsForTests, type JobNews } from '../coreJobs';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import { SLOT_DRAG_TYPE, TAKE_DRAG_TYPE } from '../corePhotos';
import shipped from './fixtures/kinds.json';
import older from './fixtures/olderGenerators.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
/** With generators of the older shape: `my.paint` takes one picture, `my.sized` none. */
const WITH_OLDER = new Map([...KINDS, ...(older as Kind[]).map((kind) => [kind.id, kind] as const)]);
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const pics = ['1', '2', '3', '4'].map((d) => d.repeat(64));

const heard = new Map<string, Set<(...args: unknown[]) => void>>();
let results: string[] = [];
let blobs: Array<{ hash: string; size: number; where: string; name: string; readers: string[] }> = [];
const session = {
    values: new Map<string, string>(),
    watched: new Set<string>(),
    patch: docFromLines([]),
    layout: docFromLines([]),
    kinds: KINDS,
    on: (event: string, listener: (...args: unknown[]) => void) => {
        if (!heard.has(event)) heard.set(event, new Set());
        heard.get(event)!.add(listener);
        return () => heard.get(event)?.delete(listener);
    },
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    blobs: vi.fn(async () => blobs),
    request: vi.fn(async (line: string) => {
        if (line === 'jobs') return { ok: true, lines: [], reasons: [] };
        if (line.startsWith('results ')) return { ok: true, lines: results.map((rest) => ({ head: 'result', rest })), reasons: [] };
        const [, ref] = line.split(' ');
        return { ok: true, lines: [{ head: 'pixels', rest: `${ref} 0x0` }], reasons: [] };
    }),
};
const notices = new Set<(notice: CoreNotice) => void>();

function cardOf(lines: string[], id = 'gen') {
    const model: CoreModel = { kinds: WITH_OLDER, patch: docFromLines(lines), layout: docFromLines([]) };
    session.patch = model.patch;
    const node = projectGraph(model, emptyOverlay()).nodes.get(id)!;
    const kind = WITH_OLDER.get(model.patch.nodes.get(id)!.kind)!;
    const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
    return { node, kind, manifest };
}

const socket = vi.fn((port: string) => ({ 'data-node-id': 'gen', 'data-port-id': port, onMouseUp: vi.fn() }));

async function card(lines: string[]) {
    const { node, kind, manifest } = cardOf(lines);
    const shown = render(<CorePictureCard node={node} kind={kind} generator={generatorOf(kind)!} manifest={manifest} socket={socket} />);
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return shown;
}

/** The words a person reads: without what only a screen reader hears. */
function visible(element: HTMLElement): string {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[hidden], .sr-only').forEach((hidden) => hidden.remove());
    return (copy.textContent ?? '').trim();
}

const slot = (port: string) => document.querySelector<HTMLElement>(`[data-picture-slot="${port}"]`);
const photo = (name = 'boat.png') => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });

beforeEach(() => {
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    const binding = {
        session,
        setInput: vi.fn(async () => true),
        swapKind: vi.fn(),
        onNotice: (listener: (notice: CoreNotice) => void) => {
            notices.add(listener);
            return () => notices.delete(listener);
        },
    };
    useCoreRuntime.setState({ hub, binding: binding as never, status: 'live' });
});

afterEach(() => {
    cleanup();
    Object.values(flows).forEach((flow) => flow.mockClear());
    flows.addReference.mockImplementation(async () => ({ ok: true }));
    flows.judgeTakes.mockImplementation(async () => new Map());
    flows.goBackToTake.mockImplementation(async () => 'changed');
    flows.replacePhoto.mockImplementation(async () => ({ ok: true }));
    socket.mockClear();
    session.request.mockClear();
    session.values.clear();
    _forgetPicturesForTests(session);
    _forgetJobsForTests(session);
    heard.clear();
    notices.clear();
    results = [];
    blobs = [];
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('reference slots', () => {
    it('a kind with four picture inputs: the wired ones, then one plus; no labels', async () => {
        await card(['node gen picture.codex', 'node p picture.fill', 'wire p.picture -> gen.image']);
        const row = screen.getByRole('group', { name: 'References' });
        expect([...row.querySelectorAll<HTMLElement>('[data-picture-slot]')].map((el) => `${el.dataset.pictureSlot}:${el.dataset.slotState}`)).toEqual(['image:filled', 'image2:empty']);
        expect(visible(row)).toBe('');
        // Each slot is its input's socket: wires land on it.
        expect(slot('image')!.dataset.portId).toBe('image');
        expect(slot('image2')!.dataset.portId).toBe('image2');
    });

    it('a wire into a reference ends at the card\'s left edge, on the slot row: the end comes first for the canvas', async () => {
        await card(['node gen picture.codex', 'node p picture.fill', 'node q picture.fill', 'wire p.picture -> gen.image', 'wire q.picture -> gen.image2']);
        const row = screen.getByRole('group', { name: 'References' });
        for (const port of ['image', 'image2']) {
            // The canvas measures a wire's end from the first element that names the port.
            const first = document.querySelector<HTMLElement>(`[data-node-id="gen"][data-port-id="${port}"]`)!;
            expect(first.hasAttribute('data-picture-slot-end')).toBe(true);
            expect(first.parentElement).toBe(row);
            expect(first.getAttribute('aria-hidden')).toBe('true');
        }
        // The free slot has no wire, and no end.
        expect(document.querySelectorAll('[data-picture-slot-end]')).toHaveLength(2);
    });

    it('a kind with one picture input gets one slot, and none once it is used; a kind with none no row', async () => {
        await card(['node gen my.paint']);
        expect(document.querySelectorAll('[data-picture-slot]')).toHaveLength(1);
        cleanup();
        await card(['node gen my.paint', 'node p picture.fill', 'wire p.picture -> gen.image']);
        expect(slot('image')!.dataset.slotState).toBe('filled');
        expect(screen.queryByRole('button', { name: 'Add a reference' })).toBeNull();
        cleanup();
        await card(['node gen my.sized']);
        expect(screen.queryByRole('group', { name: 'References' })).toBeNull();
        // ComfyUI and the images API take four, as every generator on the contract.
        for (const id of ['picture.comfyui', 'picture.openai']) {
            cleanup();
            await card([`node gen ${id}`]);
            expect(document.querySelectorAll('[data-picture-slot]'), id).toHaveLength(1);
            expect(screen.getByRole('button', { name: 'Add a reference' })).toBeTruthy();
        }
    });

    it('a wire let go over the row lands on the free slot', async () => {
        await card(['node gen picture.codex', 'node p picture.fill', 'wire p.picture -> gen.image']);
        fireEvent.mouseUp(screen.getByRole('group', { name: 'References' }));
        expect(socket).toHaveBeenCalledWith('image2');
        const landed = socket.mock.results.filter((_r, i) => socket.mock.calls[i]![0] === 'image2').map((r) => r.value.onMouseUp as ReturnType<typeof vi.fn>);
        expect(landed.some((up) => up.mock.calls.length === 1)).toBe(true);
    });

    it('a photo dropped anywhere on the card, pasted, or chosen with the plus: one flow each time', async () => {
        await card(['node gen picture.codex']);
        const root = document.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        // Dropped on the picture, not on a slot.
        fireEvent.dragOver(root, { dataTransfer: { types: ['Files'], files: [] } });
        expect(root.classList.contains('is-drop-target')).toBe(true);
        fireEvent.drop(root.querySelector('.core-picture-card__frame')!, { dataTransfer: { types: ['Files'], files: [photo(), new File(['x'], 'a.wav', { type: 'audio/wav' })], getData: () => '' } });
        await vi.waitFor(() => expect(flows.addReference).toHaveBeenCalledTimes(1));
        expect(flows.addReference.mock.calls[0]![1]).toBe('gen');
        expect((flows.addReference.mock.calls[0]![3] as File).name).toBe('boat.png');
        expect(root.classList.contains('is-drop-target')).toBe(false);
        // Pasted while the field has focus.
        fireEvent.paste(screen.getByRole('textbox', { name: 'gen prompt' }), { clipboardData: { files: [photo('image.png')] } });
        await vi.waitFor(() => expect(flows.addReference).toHaveBeenCalledTimes(2));
        // Text pasted is the field's.
        fireEvent.paste(screen.getByRole('textbox', { name: 'gen prompt' }), { clipboardData: { files: [] } });
        expect(flows.addReference).toHaveBeenCalledTimes(2);
        // The plus opens the picker; what is chosen goes the same way.
        const picker = document.querySelector<HTMLInputElement>('[data-picture-picker="gen"]')!;
        const click = vi.spyOn(picker, 'click').mockImplementation(() => {});
        fireEvent.click(await screen.findByRole('button', { name: 'Add a reference' }));
        expect(click).toHaveBeenCalledTimes(1);
        fireEvent.change(picker, { target: { files: [photo('c.jpg')] } });
        await vi.waitFor(() => expect(flows.addReference).toHaveBeenCalledTimes(3));
    });

    it('takes as many photos as there are free slots, and no drop when none is free', async () => {
        await card(['node gen my.paint']);
        fireEvent.drop(document.querySelector('[data-picture-card="gen"]')!, { dataTransfer: { types: ['Files'], files: [photo('a.png'), photo('b.png')], getData: () => '' } });
        await vi.waitFor(() => expect(flows.addReference).toHaveBeenCalledTimes(1));
        await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(flows.addReference).toHaveBeenCalledTimes(1);
        cleanup();
        flows.addReference.mockClear();
        await card(['node gen my.paint', 'node p picture.fill', 'wire p.picture -> gen.image']);
        const root = document.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        const over = fireEvent.dragOver(root, { dataTransfer: { types: ['Files'], files: [] } });
        // Not taken: the canvas under it may have it (a Photo node).
        expect(over).toBe(true);
        expect(root.classList.contains('is-drop-target')).toBe(false);
        fireEvent.paste(screen.getByRole('textbox', { name: 'gen prompt' }), { clipboardData: { files: [photo()], getData: () => '' } });
        expect(flows.addReference).not.toHaveBeenCalled();
    });

    it('a flow that throws (no hashing on the page, the engine gone) leaves the slot failed, not reading for ever', async () => {
        flows.addReference.mockImplementation(async () => {
            throw new Error('crypto.subtle is undefined');
        });
        await card(['node gen picture.codex']);
        fireEvent.drop(document.querySelector('[data-picture-card="gen"]')!, { dataTransfer: { types: ['Files'], files: [photo()], getData: () => '' } });
        await vi.waitFor(() => expect(slot('image')!.dataset.slotState).toBe('failed'));
    });

    it('a paste that carries words and a picture (a copy from an office program) is the field\'s words', async () => {
        await card(['node gen picture.codex']);
        const field = screen.getByRole('textbox', { name: 'gen prompt' });
        const pasted = fireEvent.paste(field, { clipboardData: { files: [photo()], types: ['text/plain', 'Files'], getData: (type: string) => (type === 'text/plain' ? 'a red boat' : '') } });
        expect(pasted).toBe(true);
        expect(flows.addReference).not.toHaveBeenCalled();
        // On the card, not in the field, the picture is the reference.
        fireEvent.paste(document.querySelector('[data-picture-card="gen"]')!, { clipboardData: { files: [photo()], types: ['text/plain', 'Files'], getData: (type: string) => (type === 'text/plain' ? 'a red boat' : '') } });
        await vi.waitFor(() => expect(flows.addReference).toHaveBeenCalledTimes(1));
    });

    it('the plus by keyboard: Enter and Space press it, and reach no canvas shortcut', async () => {
        await card(['node gen picture.codex']);
        const plus = screen.getByRole('button', { name: 'Add a reference' });
        const outside = vi.fn();
        document.addEventListener('keydown', outside);
        fireEvent.keyDown(plus, { key: 'Enter' });
        fireEvent.keyDown(plus, { key: ' ' });
        document.removeEventListener('keydown', outside);
        expect(outside).not.toHaveBeenCalled();
        // A button: Enter and Space click it, as the browser does.
        const picker = document.querySelector<HTMLInputElement>('[data-picture-picker="gen"]')!;
        const click = vi.spyOn(picker, 'click').mockImplementation(() => {});
        plus.click();
        expect(click).toHaveBeenCalledTimes(1);
    });

    it('a photo being read: the free slot washed, busy; a file that failed: tinted, the engine\'s line its hint', async () => {
        let finish: (outcome: { ok: false; why: string }) => void = () => {};
        flows.addReference.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
        await card(['node gen picture.codex']);
        fireEvent.drop(document.querySelector('[data-picture-card="gen"]')!, { dataTransfer: { types: ['Files'], files: [photo()], getData: () => '' } });
        await vi.waitFor(() => expect(slot('image')!.dataset.slotState).toBe('reading'));
        expect(slot('image')!.getAttribute('aria-busy')).toBe('true');
        expect(slot('image')!.querySelector('.core-picture-slot__wash')).not.toBeNull();
        await act(async () => finish({ ok: false, why: 'the PNG file is cut short' }));
        expect(slot('image')!.dataset.slotState).toBe('failed');
        expect(slot('image')!.getAttribute('aria-label')).toBe('Add a reference: the PNG file is cut short');
        // Nothing on the card says it in words: the hint does.
        expect(document.querySelector('[data-picture-card="gen"]')!.textContent).not.toContain('cut short');
    });

    it('a filled slot: the remove control, and Delete or Backspace on the focused slot', async () => {
        await card(['node gen picture.codex', 'node p picture.fill', 'node q picture.fill', 'wire p.picture -> gen.image', 'wire q.picture -> gen.image2']);
        fireEvent.click(screen.getByRole('button', { name: 'Remove reference image2' }));
        expect(flows.removeReference).toHaveBeenLastCalledWith(expect.anything(), 'gen', 'image2');
        const face = screen.getByRole('img', { name: 'Reference image' });
        fireEvent.keyDown(face, { key: 'Delete' });
        expect(flows.removeReference).toHaveBeenLastCalledWith(expect.anything(), 'gen', 'image');
        fireEvent.keyDown(face, { key: 'Backspace' });
        expect(flows.removeReference).toHaveBeenCalledTimes(3);
        expect(face.tabIndex).toBe(0);
    });

    it('a slot of another Picture, or a take, dropped on the row: wired here', async () => {
        await card(['node gen picture.codex']);
        const root = document.querySelector('[data-picture-card="gen"]')!;
        const carrying = (type: string, data: string) => ({ dataTransfer: { types: [type], files: [], getData: (asked: string) => (asked === type ? data : '') } });
        fireEvent.drop(root, carrying(SLOT_DRAG_TYPE, JSON.stringify({ from: 'other_ref.picture', node: 'other' })));
        expect(flows.wireReference).toHaveBeenCalledWith(expect.anything(), 'gen', expect.anything(), 'other_ref.picture');
        // Its own slot dropped back: nothing.
        fireEvent.drop(root, carrying(SLOT_DRAG_TYPE, JSON.stringify({ from: 'gen_ref.picture', node: 'gen' })));
        expect(flows.wireReference).toHaveBeenCalledTimes(1);
        fireEvent.drop(root, carrying(TAKE_DRAG_TYPE, JSON.stringify({ node: 'other', picture: pics[0] })));
        expect(flows.takeToReference).toHaveBeenCalledWith(expect.anything(), 'gen', expect.anything(), pics[0]);
    });

    it('a filled slot drags as a reference', async () => {
        await card(['node gen picture.codex', 'node p picture.fill', 'wire p.picture -> gen.image']);
        const set = vi.fn();
        fireEvent.dragStart(slot('image')!, { dataTransfer: { setData: set, effectAllowed: '' } });
        expect(set).toHaveBeenCalledWith(SLOT_DRAG_TYPE, JSON.stringify({ from: 'p.picture', node: 'gen' }));
    });
});

const result = (n: number, prompt: string, extra = '') => `gen k${n} at=${n} seconds=1 kind=picture.codex in.prompt="${prompt}" in.image=picture:- in.shape="square" in.take=1 out.picture=picture:${pics[n]}:9x9 ${extra}`.trim();

describe('the takes strip', () => {
    const GEN = 'node gen picture.codex prompt="a kite" shape="square" take=1';

    it('is shown from the second take on', async () => {
        results = [result(0, 'a kite')];
        await card([GEN]);
        expect(screen.queryByRole('listbox', { name: 'Takes' })).toBeNull();
        cleanup();
        results = [result(1, 'a kite'), result(0, 'a boat')];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    });

    it('rings the take the node holds now, newest first; reads again when a job is done', async () => {
        results = [result(1, 'a kite'), result(0, 'a boat')];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
        expect(screen.getAllByRole('option').map((o) => o.dataset.takeState)).toEqual(['shown', 'take']);
        expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('true');
        results = [result(3, 'a cloud'), result(2, 'a sea'), result(1, 'a kite'), result(0, 'a boat')];
        vi.useFakeTimers();
        try {
            act(() => heard.get('job')?.forEach((listener) => listener('gen', { what: 'done', kept: false, seconds: 1 } satisfies JobNews)));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1300);
            });
        } finally {
            vi.useRealTimers();
        }
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(4));
        expect(screen.getAllByRole('option').map((o) => o.dataset.takeState)).toEqual(['take', 'take', 'shown', 'take']);
    });

    it('goes back by click, and by the arrows and Enter; the field shows that take\'s words', async () => {
        results = [result(2, 'a cloud'), result(1, 'a kite'), result(0, 'a boat')];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
        const field = screen.getByRole('textbox', { name: 'gen prompt' }) as HTMLTextAreaElement;
        fireEvent.change(field, { target: { value: 'something typed' } });
        fireEvent.click(screen.getAllByRole('option')[2]!);
        expect(flows.goBackToTake).toHaveBeenCalledTimes(1);
        expect((flows.goBackToTake.mock.calls[0]![3] as { key: string }).key).toBe('k0');
        await vi.waitFor(() => expect(field.value).toBe('a boat'));
        // The keyboard: the ringed take holds the tab stop; arrows move, Enter goes back.
        const options = screen.getAllByRole('option');
        expect(options.map((o) => o.tabIndex)).toEqual([-1, 0, -1]);
        options[1]!.focus();
        fireEvent.keyDown(options[1]!, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(options[0]);
        fireEvent.keyDown(options[0]!, { key: 'Enter' });
        expect((flows.goBackToTake.mock.calls[1]![3] as { key: string }).key).toBe('k2');
        await vi.waitFor(() => expect(field.value).toBe('a cloud'));
        // The shown take is not asked for again.
        fireEvent.click(options[1]!);
        expect(flows.goBackToTake).toHaveBeenCalledTimes(2);
    });

    it('keeps the words typed when going back is refused (the relay: the generator is the host\'s), and dims a take found gone', async () => {
        results = [result(2, 'a cloud'), result(1, 'a kite'), result(0, 'a boat')];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
        const field = screen.getByRole('textbox', { name: 'gen prompt' }) as HTMLTextAreaElement;
        fireEvent.change(field, { target: { value: 'something typed' } });
        flows.goBackToTake.mockImplementationOnce(async () => 'refused');
        await act(async () => fireEvent.click(screen.getAllByRole('option')[2]!));
        expect(field.value).toBe('something typed');
        // Found not free on the way back: the words stay.
        flows.goBackToTake.mockImplementationOnce(async () => 'gone');
        await act(async () => fireEvent.click(screen.getAllByRole('option')[0]!));
        expect(field.value).toBe('something typed');
    });

    it('dims a take judged changed (what is wired in holds something else now), and judges again on news: it comes back', async () => {
        results = [result(2, 'a cloud'), result(1, 'a kite'), result(0, 'a boat')];
        flows.judgeTakes.mockImplementation(async () => new Map([['k2', 'changed']]));
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')[0]!.dataset.takeState).toBe('gone'));
        const gone = screen.getAllByRole('option')[0]!;
        fireEvent.click(gone);
        expect(flows.goBackToTake).not.toHaveBeenCalled();
        const described = document.getElementById(gone.getAttribute('aria-describedby')!.split(' ').pop()!);
        expect(described?.textContent).toContain('holds something else now');
        // The picture wired in is back to what the take was made from: an upstream job done, judged again, free.
        flows.judgeTakes.mockImplementation(async () => new Map([['k2', null]]));
        act(() => heard.get('job')?.forEach((listener) => listener('up', { what: 'done', kept: false, seconds: 1 })));
        await vi.waitFor(() => expect(screen.getAllByRole('option')[0]!.dataset.takeState).toBe('take'));
        await act(async () => fireEvent.click(screen.getAllByRole('option')[0]!));
        expect(flows.goBackToTake).toHaveBeenCalledTimes(1);
    });

    it('judges again when a wired value the page watches moves with no edit or job, not on the answer to its own read', async () => {
        results = [result(2, 'a cloud'), result(1, 'a kite'), result(0, 'a boat')];
        session.watched.add('knob.value');
        try {
            // Judged with the knob at 7: changed.
            flows.judgeTakes.mockImplementation(async (...args: unknown[]) => {
                (args[5] as { read?: (now: Map<string, string | null>) => void } | undefined)?.read?.(new Map([['value:knob.value', '7'], ['hash:up.picture', H1]]));
                return new Map([['k2', 'changed']]);
            });
            await card([GEN]);
            await vi.waitFor(() => expect(screen.getAllByRole('option')[0]!.dataset.takeState).toBe('gone'));
            const judged = flows.judgeTakes.mock.calls.length;
            const say = (ref: string, value: string) => act(() => heard.get('value')?.forEach((listener) => listener(ref, value)));
            // What it was judged with, said again (the answer to its own read), and a value it was not judged by: nothing.
            say('knob.value', '7');
            say('other.value', '3');
            await new Promise((resolve) => setTimeout(resolve, 400));
            expect(flows.judgeTakes.mock.calls.length).toBe(judged);
            // Back to 2, the take's: judged again, free.
            flows.judgeTakes.mockImplementation(async () => new Map([['k2', null]]));
            say('knob.value', '2');
            await vi.waitFor(() => expect(screen.getAllByRole('option')[0]!.dataset.takeState).toBe('take'));
            expect(flows.judgeTakes.mock.calls.length).toBe(judged + 1);
        } finally {
            session.watched.clear();
        }
    });

    it('dims a take whose going back started a job after all (the backstop said so), and keeps it dimmed', async () => {
        results = [result(2, 'a cloud'), result(1, 'a kite'), result(0, 'a boat')];
        flows.goBackToTake.mockImplementationOnce(async (...args: unknown[]) => {
            (args[5] as () => void)();
            return 'changed';
        });
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
        await act(async () => fireEvent.click(screen.getAllByRole('option')[2]!));
        await vi.waitFor(() => expect(screen.getAllByRole('option')[2]!.dataset.takeState).toBe('gone'));
        fireEvent.click(screen.getAllByRole('option')[2]!);
        expect(flows.goBackToTake).toHaveBeenCalledTimes(1);
    });

    it('a card inside a group reads its own level: the photo\'s words on its slot, and the ring', async () => {
        const inside = { kinds: KINDS, patch: docFromLines([GEN, `node gen_ref picture.file file=blob:${H1}:a.png`, 'wire gen_ref.picture -> gen.image']), layout: docFromLines([]) };
        (session as unknown as { insides: Map<string, unknown> }).insides = new Map([['group.box', { patch: inside.patch, layout: inside.layout }]]);
        session.patch = docFromLines(['node g group.box']);
        session.values.set('g/gen_ref.said', '"PNG 9x9"');
        // Made from the photo inside the group, which the engine names from the top (`g/gen_ref`).
        const fromPhoto = (n: number, prompt: string) => result(n, prompt, `via.image=g/gen_ref.file:blob:${H1}`).replace('in.image=picture:-', `in.image=picture:${H2}:9x9`);
        results = [fromPhoto(1, 'a kite'), fromPhoto(0, 'a boat')];
        blobs = [{ hash: H1, size: 9, where: 'here', name: 'a.png', readers: ['g/gen_ref.file'] }];
        const local = projectGraph(inside, emptyOverlay()).nodes.get('gen')!;
        const kind = KINDS.get('picture.codex')!;
        const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
        try {
            render(<CorePictureCard node={{ ...local, id: 'g/gen' }} kind={kind} generator={generatorOf(kind)!} manifest={manifest} socket={socket} />);
            await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
            expect(screen.getAllByRole('option').map((o) => o.dataset.takeState)).toEqual(['shown', 'take']);
            await vi.waitFor(() => expect(screen.getByRole('img', { name: 'Reference image: PNG 9x9' })).toBeTruthy());
        } finally {
            delete (session as unknown as { insides?: unknown }).insides;
        }
    });

    it('inside a group, an input the group\'s port feeds is a filled slot from outside: no remove, no drag, not free', async () => {
        const group = { ...KINDS.get('picture.fill')!, id: 'group.box', in: [{ name: 'image', flow: 'value', type: 'picture', inside: ['gen.image'] }], out: [] } as Kind;
        KINDS.set('group.box', group);
        const inside = { kinds: KINDS, patch: docFromLines([GEN]), layout: docFromLines([]) };
        (session as unknown as { insides: Map<string, unknown> }).insides = new Map([['group.box', { patch: inside.patch, layout: inside.layout }]]);
        session.patch = docFromLines(['node photo picture.file', 'node g group.box', 'wire photo.picture -> g.image']);
        session.values.set('photo.said', '"PNG 9x9"');
        const local = projectGraph(inside, emptyOverlay()).nodes.get('gen')!;
        const kind = KINDS.get('picture.codex')!;
        const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
        try {
            render(<CorePictureCard node={{ ...local, id: 'g/gen' }} kind={kind} generator={generatorOf(kind)!} manifest={manifest} socket={socket} />);
            const filled = slot('image')!;
            expect(filled.dataset.slotState).toBe('filled');
            expect(filled.dataset.slotOutside).toBe('true');
            expect(filled.getAttribute('draggable')).toBeNull();
            expect(filled.querySelector('[data-slot-remove]')).toBeNull();
            // Its words are read where the photo is, one level up.
            await vi.waitFor(() => expect(screen.getByRole('img', { name: 'Reference image: PNG 9x9' })).toBeTruthy());
            expect(slot('image2')!.dataset.slotState).toBe('empty');
            // Delete on it does nothing: its wire is outside.
            fireEvent.keyDown(filled.querySelector('.core-picture-slot__face')!, { key: 'Delete' });
            expect(flows.removeReference).not.toHaveBeenCalled();
        } finally {
            delete (session as unknown as { insides?: unknown }).insides;
            KINDS.delete('group.box');
        }
    });

    it('dims a take whose photo is gone: its hint says so, and a click does nothing', async () => {
        results = [result(1, 'a kite', `via.image=gen_ref.file:blob:${H1}`), result(0, 'a boat', `via.image=gen_ref.file:blob:${H2}`)];
        blobs = [{ hash: H1, size: 9, where: 'here', name: 'a.png', readers: [] }, { hash: H2, size: 0, where: 'missing', name: 'b.png', readers: [] }];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
        const gone = screen.getAllByRole('option')[1]!;
        expect(gone.dataset.takeState).toBe('gone');
        expect(gone.getAttribute('aria-disabled')).toBe('true');
        expect(gone.getAttribute('draggable')).toBeNull();
        fireEvent.click(gone);
        fireEvent.keyDown(gone, { key: 'Enter' });
        expect(flows.goBackToTake).not.toHaveBeenCalled();
        const described = document.getElementById(gone.getAttribute('aria-describedby')!.split(' ').pop()!);
        expect(described?.textContent).toContain('no longer beside the patch');
    });

    it('a take drags out with its picture', async () => {
        results = [result(1, 'a kite'), result(0, 'a boat')];
        await card([GEN]);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
        const set = vi.fn();
        fireEvent.dragStart(screen.getAllByRole('option')[1]!, { dataTransfer: { setData: set, effectAllowed: '' } });
        expect(set).toHaveBeenCalledWith(TAKE_DRAG_TYPE, JSON.stringify({ node: 'gen', picture: pics[0] }));
    });
});

describe('picture.banana (Gemini) gets what picture.codex gets', () => {
    /** What a person sees and can do on a card of `kind`: its slots, its takes, and going back. */
    async function seen(kind: string, model: string) {
        // A take as the engine records it: every input, the kind's own model default too.
        const take = (n: number, prompt: string) =>
            `gen k${n} at=${n} seconds=1 kind=${kind} in.prompt="${prompt}" in.image=picture:${pics[3]} in.image2=picture:- in.image3=picture:- in.image4=picture:- in.shape="square" in.take=1 in.model="${model}" in.wait=300 via.image=blob:${H1}:p out.picture=picture:${pics[n]}:9x9`;
        results = [take(1, 'a kite'), take(0, 'a boat')];
        await card([`node gen ${kind} prompt="a kite" shape="square" take=1`, `node p picture.file file=blob:${H1}`, 'wire p.picture -> gen.image']);
        await vi.waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
        const slots = [...document.querySelectorAll<HTMLElement>('[data-picture-slot]')].map((el) => `${el.dataset.pictureSlot}:${el.dataset.slotState}`);
        const takes = screen.getAllByRole('option').map((o) => o.dataset.takeState);
        const plus = screen.queryByRole('button', { name: 'Add a reference' }) !== null;
        fireEvent.click(screen.getAllByRole('option')[1]!);
        const goneBack = (flows.goBackToTake.mock.calls.at(-1)?.[3] as { key: string } | undefined)?.key;
        await vi.waitFor(() => expect((screen.getByRole('textbox', { name: 'gen prompt' }) as HTMLTextAreaElement).value).toBe('a boat'));
        cleanup();
        return { slots, takes, plus, goneBack };
    }

    it('the same slots, the same takes with the ring on the one shown, and going back alike', async () => {
        const codex = await seen('picture.codex', '');
        expect(codex).toEqual({ slots: ['image:filled', 'image2:empty'], takes: ['shown', 'take'], plus: true, goneBack: 'k0' });
        // Its model has a default of its own; a take made with it is still the one shown.
        expect(await seen('picture.banana', 'gemini-4-neon-low')).toEqual(codex);
    });
});

describe('a Photo', () => {
    async function photoCard(lines: string[], said?: string) {
        if (said !== undefined) session.values.set('p.said', said);
        const { node } = cardOf(lines, 'p');
        render(<CorePhotoCard node={node} />);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }

    it('empty: the picture glyph and nothing to read; a click chooses a file, which replaces it', async () => {
        await photoCard(['node p picture.file']);
        const card = document.querySelector<HTMLElement>('[data-photo-card="p"]')!;
        expect(card.dataset.photoState).toBe('empty');
        expect(card.querySelector('[data-photo-empty-glyph]')).not.toBeNull();
        expect(visible(card)).toBe('');
        const picker = document.querySelector<HTMLInputElement>('[data-photo-picker="p"]')!;
        const click = vi.spyOn(picker, 'click').mockImplementation(() => {});
        fireEvent.click(screen.getByRole('button', { name: 'p: choose a photo' }));
        expect(click).toHaveBeenCalled();
        fireEvent.change(picker, { target: { files: [photo()] } });
        await vi.waitFor(() => expect(flows.replacePhoto).toHaveBeenCalledWith(expect.anything(), 'p', expect.any(File)));
    });

    it('a photo dropped or pasted replaces the file', async () => {
        await photoCard(['node p picture.file']);
        const card = document.querySelector<HTMLElement>('[data-photo-card="p"]')!;
        fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [photo()] } });
        fireEvent.paste(card.querySelector('button')!, { clipboardData: { files: [photo('image.png')] } });
        await vi.waitFor(() => expect(flows.replacePhoto).toHaveBeenCalledTimes(2));
    });

    it('a replace that throws tints the frame, and is not read for ever', async () => {
        flows.replacePhoto.mockImplementationOnce(async () => {
            throw new Error('the engine went away');
        });
        await photoCard(['node p picture.file']);
        fireEvent.drop(document.querySelector('[data-photo-card="p"]')!, { dataTransfer: { types: ['Files'], files: [photo()] } });
        await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-photo-card="p"]')!.dataset.photoState).toBe('failed'));
    });

    it('a file not taken is said only while the photo holds what it held then: an undo that brings another file back clears it', async () => {
        flows.replacePhoto.mockImplementationOnce(async () => ({ ok: false, why: 'larger than a photo may be (256 MiB)' }));
        const before = cardOf([`node p picture.file file=blob:${H1}:a.png`], 'p').node;
        const shown = render(<CorePhotoCard node={before} />);
        fireEvent.drop(document.querySelector('[data-photo-card="p"]')!, { dataTransfer: { types: ['Files'], files: [photo()] } });
        await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[data-photo-card="p"]')!.dataset.photoState).toBe('failed'));
        // The same file still: the failure stays.
        shown.rerender(<CorePhotoCard node={{ ...before }} />);
        expect(document.querySelector<HTMLElement>('[data-photo-card="p"]')!.dataset.photoState).toBe('failed');
        // Another file now (an undo, another page): what was said of the attempt is not this photo's.
        shown.rerender(<CorePhotoCard node={cardOf([`node p picture.file file=blob:${H2}:b.png`], 'p').node} />);
        expect(document.querySelector<HTMLElement>('[data-photo-card="p"]')!.dataset.photoState).not.toBe('failed');
        expect(screen.getByRole('button').getAttribute('aria-label')).not.toContain('256 MiB');
    });

    it('only the newest file chosen says what came of it: an older one answered late changes nothing', async () => {
        let first: (outcome: { ok: false; why: string }) => void = () => {};
        flows.replacePhoto.mockImplementationOnce(() => new Promise((resolve) => {
            first = resolve;
        }));
        flows.replacePhoto.mockImplementationOnce(async () => ({ ok: true }));
        await photoCard([`node p picture.file file=blob:${H1}:a.png`]);
        const card = document.querySelector<HTMLElement>('[data-photo-card="p"]')!;
        fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [photo('big.png')] } });
        fireEvent.drop(card, { dataTransfer: { types: ['Files'], files: [photo('small.png')] } });
        await vi.waitFor(() => expect(flows.replacePhoto).toHaveBeenCalledTimes(2));
        await act(async () => first({ ok: false, why: 'the engine refused the photo' }));
        expect(card.dataset.photoState).not.toBe('failed');
    });

    it('says what the engine said of the file on hover only, and to a screen reader; a file it cannot read tints the frame', async () => {
        await photoCard([`node p picture.file file=blob:${H1}:boat.jpg`], '"JPEG 6000x4000, turned upright"');
        expect(screen.getByRole('button', { name: 'p: JPEG 6000x4000, turned upright' })).toBeTruthy();
        expect(visible(document.querySelector<HTMLElement>('[data-photo-card="p"]')!)).toBe('');
        cleanup();
        await photoCard([`node p picture.file file=blob:${H1}:boat.jpg`], '"cannot read it: the JPEG file is cut short"');
        expect(document.querySelector<HTMLElement>('[data-photo-card="p"]')!.dataset.photoState).toBe('failed');
        expect(document.querySelector('.core-photo-card__frame')!.hasAttribute('data-failed')).toBe(true);
        expect(screen.getByRole('button', { name: 'p: cannot read it: the JPEG file is cut short' })).toBeTruthy();
    });
});
