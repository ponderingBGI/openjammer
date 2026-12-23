/**
 * The workflows of the person's ComfyUI on the canvas. The kinds in the
 * fixture are as an engine lists them for a real ComfyUI: "Snow fox" and
 * "Louder" are saved there, "Portrait" asks for a model it lacks, and
 * "Sharpen" and "Video Stitch" are blueprints that come with it.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ComfyInside from '../../components/ComfyInside/ComfyInside';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { nodeKeys } from '../../components/Nodes/selectedNodeKeys';
import { Breadcrumbs } from '../../components/Toolbar/Breadcrumbs';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { generatorKinds, generatorOf } from '../corePictures';
import { newGeneratorKind } from '../studio';
import { _forgetJobsForTests, parseJobNews } from '../coreJobs';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { kindActions } from '../kindActions';
import { heldFile, mediaType } from '../madeFiles';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import workflows from './fixtures/comfyKinds.json';
import shipped from './fixtures/kinds.json';

const KINDS = new Map([...(shipped as Kind[]), ...(workflows as unknown as Kind[])].map((kind) => [kind.id, kind]));
const kindOf = (id: string) => KINDS.get(id)!;

const heard = new Map<string, Set<(...args: unknown[]) => void>>();
const session = {
    values: new Map<string, string>(),
    patch: docFromLines([]),
    kinds: KINDS,
    on: (event: string, listener: (...args: unknown[]) => void) => {
        if (!heard.has(event)) heard.set(event, new Set());
        heard.get(event)!.add(listener);
        return () => heard.get(event)?.delete(listener);
    },
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    request: vi.fn(async (line: string) => {
        const [head, what] = line.split(' ');
        if (head === 'jobs') return { ok: true, lines: [], reasons: [] };
        if (head === 'hash') return { ok: true, lines: [{ head: 'hash', rest: `${what} -` }], reasons: [] };
        return { ok: true, lines: [{ head: 'pixels', rest: `${what} 0x0` }], reasons: [] };
    }),
};

async function card(line: string) {
    const model: CoreModel = { kinds: KINDS, patch: docFromLines([line]), layout: docFromLines([]) };
    const node = projectGraph(model, emptyOverlay()).nodes.get('gen')!;
    const kind = { ...kindOf(model.patch.nodes.get('gen')!.kind), allowed: true };
    session.patch = model.patch;
    render(<CorePictureCard node={node} kind={kind} generator={generatorOf(kind)!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} />);
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

beforeEach(() => {
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    useCoreRuntime.setState({ hub, binding: { session, onNotice: () => () => {}, press: (node: string) => session.request(`make ${node}`) } as never, status: 'live' });
});

afterEach(() => {
    cleanup();
    session.request.mockClear();
    heard.clear();
    _forgetJobsForTests(session);
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('a workflow as a generator', () => {
    it('shows what it makes: a picture, a sound or a video', () => {
        expect(generatorOf(kindOf('comfy.snow-fox'))).toMatchObject({ holds: 'picture', prompt: { name: 'prompt' }, made: { name: 'picture' } });
        expect(generatorOf(kindOf('comfy.louder'))).toMatchObject({ holds: 'sound', made: { name: 'sound' }, files: [{ name: 'sound' }] });
        expect(generatorOf(kindOf('comfy.louder'))!.prompt).toBeUndefined();
        expect(generatorOf(kindOf('comfy.video-stitch'))).toMatchObject({ holds: 'video', files: [{ name: 'before_video' }, { name: 'after_video' }] });
    });

    it('can stand in for another generator when the person saved it and it takes words', () => {
        const swaps = generatorKinds(KINDS.values()).map((kind) => kind.id);
        expect(swaps).toEqual(expect.arrayContaining(['comfy.snow-fox', 'comfy.portrait', 'picture.codex']));
        for (const id of ['comfy.louder', 'comfy.video-stitch', 'comfy.sharpen']) expect(swaps).not.toContain(id);
        // The person's own ComfyUI is offered before any other service, and is what a new picture is made with.
        expect(swaps.slice(swaps.findIndex((id) => id.startsWith('picture.'))).filter((id) => id.startsWith('comfy.'))).toEqual([]);
        expect(newGeneratorKind(KINDS.values())?.kind.id).toMatch(/^comfy\./);
    });

    it('is found by its own name, and "comfy" finds what the person saved, not what came with ComfyUI', () => {
        const actions = kindActions(KINDS.values(), () => {});
        const of = (id: string) => actions.find((action) => action.id.endsWith(id))!;
        expect(of('comfy.snow-fox')).toMatchObject({ title: 'Add Snow fox', group: 'ComfyUI' });
        expect(of('comfy.snow-fox').keywords).toContain('comfyui');
        expect(of('comfy.sharpen').title).toBe('Add Sharpen');
        expect(of('comfy.sharpen').keywords!.some((word) => word.startsWith('comfy'))).toBe(false);
    });
});

describe('the card of a workflow', () => {
    it('has a row for each file it takes and no field for words it does not take', async () => {
        await card('node gen comfy.video-stitch');
        expect(screen.getByText('Before video')).toBeTruthy();
        expect(screen.getByText('After video')).toBeTruthy();
        expect(document.querySelector('[data-core-blob-input="gen.before_video"]')?.getAttribute('accept')).toBe('video/*');
        expect(document.querySelector('[data-picture-wired]')).toBeNull();
        expect(session.request).toHaveBeenCalledWith('hash gen.video');
    });

    it('offers ComfyUI\'s own words for a choice, and a switch for a yes or no', async () => {
        const update = vi.spyOn(useGraphStore.getState(), 'updateNodeData').mockImplementation(() => {});
        await card('node gen comfy.video-stitch');
        act(() => screen.getByRole('button', { name: 'More settings' }).click());
        const direction = screen.getByRole<HTMLSelectElement>('combobox', { name: 'gen direction' });
        expect([...direction.options].map((option) => option.value)).toEqual(expect.arrayContaining(['right', 'left', 'up', 'down']));
        const fits = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Match image size' });
        expect(fits.checked).toBe(true);
        act(() => fits.click());
        expect(update).toHaveBeenCalledWith('gen', { match_image_size: 0 });
        update.mockRestore();
    });

    it('says what ComfyUI lacks for it, and nothing when it has all', async () => {
        await card('node gen comfy.portrait');
        expect(document.querySelector('[data-picture-missing]')?.textContent).toBe('Missing in ComfyUI');
        cleanup();
        await card('node gen comfy.snow-fox');
        expect(document.querySelector('[data-picture-missing]')).toBeNull();
    });

    it('shows the picture on its way while the job runs', async () => {
        await card('node gen comfy.snow-fox');
        const hash = 'a'.repeat(64);
        for (const line of ['gen started', `gen preview 64x64 ${hash}`]) {
            const read = parseJobNews(line)!;
            await act(async () => {
                heard.get('job')?.forEach((listener) => listener(read.node, read.news));
                await Promise.resolve();
            });
        }
        expect(session.request.mock.calls.some(([line]) => line.startsWith(`pixels ${hash} `))).toBe(true);
    });
});

describe('inside a workflow', () => {
    const PAGE = 'http://127.0.0.1:4999/word/';
    let answer: { ok: boolean; lines: { head: string; rest: string }[]; reasons: string[] };

    /** What ComfyUI's page says, from its own window unless told otherwise. */
    const say = (data: object, from: { source?: unknown; origin?: string } = {}) => act(() => {
        const frame = document.querySelector('iframe')!;
        window.dispatchEvent(new MessageEvent('message', { data: { openjammer: true, ...data }, source: frame.contentWindow, origin: new URL(PAGE).origin, ...from } as MessageEventInit));
    });

    async function inside(line: string) {
        const model: CoreModel = { kinds: KINDS, patch: docFromLines([line]), layout: docFromLines([]) };
        useGraphStore.setState({ nodes: projectGraph(model, emptyOverlay()).nodes });
        const plain = session.request.getMockImplementation()!;
        session.request.mockImplementation(async (asked: string) => (asked === 'comfyui page' ? answer as never : plain(asked)));
        useUiViewStore.getState().openComfy('gen');
        render(<><Breadcrumbs /><ComfyInside /></>);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        session.request.mockImplementation(plain);
    }

    beforeEach(() => {
        answer = { ok: true, lines: [{ head: 'comfyui-page', rest: PAGE }], reasons: [] };
    });

    afterEach(() => {
        act(() => useUiViewStore.setState({ surface: 'canvas', comfyNodeId: null }));
        useGraphStore.setState({ nodes: new Map() });
    });

    it('is entered from the card, by its button and by the key for going inside', async () => {
        await card('node gen comfy.snow-fox');
        act(() => screen.getByRole('button', { name: 'Open in ComfyUI' }).click());
        expect(useUiViewStore.getState()).toMatchObject({ surface: 'comfyui', comfyNodeId: 'gen' });
        act(() => useUiViewStore.getState().setSurface('canvas'));
        act(() => void nodeKeys('gen')?.inside?.());
        expect(useUiViewStore.getState().surface).toBe('comfyui');
    });

    it('shows the page on the workflow of the node, and a blueprint by its kind', async () => {
        await inside('node gen comfy.snow-fox');
        const frame = document.querySelector('iframe')!;
        expect(frame.getAttribute('src')).toBe(PAGE);
        const told = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
        say({ ready: true });
        expect(told).toHaveBeenLastCalledWith({ openjammer: true, open: { path: kindOf('comfy.snow-fox').comfyui!.file } }, new URL(PAGE).origin);
        cleanup();
        await inside('node gen comfy.sharpen');
        const again = vi.spyOn(document.querySelector('iframe')!.contentWindow!, 'postMessage').mockImplementation(() => {});
        say({ ready: true });
        expect(again).toHaveBeenLastCalledWith({ openjammer: true, open: { kind: 'comfy.sharpen', title: 'Sharpen' } }, new URL(PAGE).origin);
    });

    it('offers Save while the workflow has changes, and hears only ComfyUI\'s page', async () => {
        await inside('node gen comfy.snow-fox');
        const told = vi.spyOn(document.querySelector('iframe')!.contentWindow!, 'postMessage').mockImplementation(() => {});
        say({ changed: true }, { source: window });
        say({ changed: true }, { origin: 'https://elsewhere.example' });
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
        say({ changed: true });
        act(() => screen.getByRole('button', { name: 'Save' }).click());
        expect(told).toHaveBeenLastCalledWith({ openjammer: true, save: true }, new URL(PAGE).origin);
        say({ changed: false });
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });

    it('is left through the path above, and its page is kept', async () => {
        await inside('node gen comfy.snow-fox');
        const frame = document.querySelector('iframe')!;
        act(() => screen.getByRole('button', { name: 'main' }).click());
        expect(useUiViewStore.getState().surface).toBe('canvas');
        expect(document.querySelector('iframe')).toBe(frame);
        expect(document.querySelector<HTMLElement>('.comfy-inside')!.hidden).toBe(true);
    });

    it('says so when ComfyUI is not open', async () => {
        answer = { ok: false, lines: [], reasons: ['ComfyUI is not open'] };
        await inside('node gen comfy.snow-fox');
        expect(screen.getByRole('status').textContent).toBe('ComfyUI is not open');
        expect(document.querySelector('iframe')).toBeNull();
    });
});

describe('a made file', () => {
    it('is the bytes an output holds now, or none', async () => {
        const hash = 'b'.repeat(64);
        const said = (rest: string) => ({ request: async () => ({ ok: true, lines: [{ head: 'hash', rest }], reasons: [] }) });
        expect(await heldFile(said(`gen.video ${hash}`), 'gen.video')).toBe(hash);
        expect(await heldFile(said('gen.video -'), 'gen.video')).toBeNull();
    });

    it('is known by its first bytes', () => {
        const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
        expect(mediaType(bytes('\0\0\0 ftypisom'))).toBe('video/mp4');
        expect(mediaType(bytes('\x1a\x45\xdf\xa3'))).toBe('video/webm');
        expect(mediaType(bytes('RIFF\0\0\0\0WEBP'))).toBe('image/webp');
        expect(mediaType(bytes('what'))).toBe('application/octet-stream');
    });
});
