/**
 * A ComfyUI workflow dropped on the canvas (`coreWorkflows.ts`), on a fake
 * binding: its bytes are kept beside the patch, the engine is asked
 * `workflow add <hash>`, and one `picture.comfyui` node naming the workflow
 * is added where it was let go, as ONE step; a refused file says the
 * engine's one line quietly and adds nothing; a page's engine adds nothing
 * and says why once; photos dropped with it are left to the photo drop.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const web = vi.hoisted(() => ({ on: false }));
const toasts = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock('../coreSwitch', async (original) => {
    const real = await original<typeof import('../coreSwitch')>();
    return { ...real, inWebCore: () => web.on };
});
vi.mock('sonner', () => ({ toast: toasts }));

import type { CoreGraphBinding } from '../coreGraph';
import type { CoreAnswer } from '../CoreSession';
import { sha256Hex } from '../coreLive';
import { takePromptFocus } from '../corePictures';
import { dropPhotosOnCanvas, _forgetToldForTests as forgetPhotos } from '../corePhotos';
import type { CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Kind } from '../protocol';
import { _forgetToldForTests, dropWorkflowsOnCanvas, importWorkflow, readWorkflowAnswer, workflowFiles, workflowStem, WORKFLOW_MAX } from '../coreWorkflows';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const line = (head: string, rest: string) => ({ head, rest });
const ok = (lines: Array<{ head: string; rest: string }> = []): CoreAnswer => ({ ok: true, lines, reasons: [] });
const refused = (why: string): CoreAnswer => ({ ok: false, lines: [], reasons: [why] });
const TAKEN = ok([line('workflow', 'flux-1a2b3c4d'), line('workflow', 'binds height prompt seed steps width'), line('workflow', 'note "the checkpoint is kept as the workflow has it"')]);
const UI_FORMAT = "this is a workflow saved the ordinary way: use Export (API) in ComfyUI's workflow menu";

interface Asked { lines: string[]; label: string; options?: Parameters<CoreGraphBinding['applyEdit']>[2] }

/** A binding whose edits are kept as asked, and an engine that answers `workflow add` with `answer`. */
function fakeBinding(answer: (line: string) => CoreAnswer = () => TAKEN, edit: 'ok' | 'refused' = 'ok') {
    const asked: Asked[] = [];
    const doc = docFromLines([]);
    const layout = docFromLines([]);
    const session = {
        kinds: KINDS,
        patch: doc,
        layout,
        request: vi.fn(async (said: string) => (said.startsWith('workflow ') ? answer(said) : ok())),
        keepBlob: vi.fn(async (_hash: string, _bytes: Uint8Array) => ok()),
    };
    const binding = {
        session,
        model: (): CoreModel => ({ kinds: KINDS, patch: doc, layout }),
        applyEdit: vi.fn(async (build: (model: CoreModel, claimed: ReadonlySet<string>) => string[] | null, label: string, options?: Asked['options']) => {
            const lines = build(binding.model(), new Set()) ?? [];
            asked.push({ lines, label, options });
            if (edit === 'refused') return { ok: false, undo: [], reasons: ['unknown kind'], lines };
            for (const one of lines) {
                const op = one.startsWith('layout ') ? null : parseOp(one);
                if (op) applyOp(doc, op);
            }
            return { ok: true, undo: lines.map((one) => `undo ${one}`), reasons: [], lines };
        }),
    };
    return { binding: binding as unknown as CoreGraphBinding, raw: binding, asked };
}

const workflow = (name = 'flux.json', text = '{"3": {"class_type": "KSampler", "inputs": {}}}', type = 'application/json') => new File([text], name, { type });
const photo = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'boat.png', { type: 'image/png' });

beforeEach(() => {
    web.on = false;
    _forgetToldForTests();
    forgetPhotos();
    toasts.warning.mockClear();
});
afterEach(() => {
    takePromptFocus('comfyui');
    takePromptFocus('g/comfyui');
});

describe('the files that are workflows', () => {
    it('are the JSON files, by type or by name', () => {
        const typed = workflow('a', '{}', 'application/json');
        const named = workflow('b.JSON', '{}', '');
        expect(workflowFiles([typed, named, photo(), new File(['x'], 'notes.txt', { type: 'text/plain' })])).toEqual([typed, named]);
        expect(workflowFiles(null)).toEqual([]);
    });
});

describe('the engine\'s answer to workflow add', () => {
    it('reads the name, what it binds and its notes', () => {
        expect(readWorkflowAnswer(TAKEN)).toEqual({ ok: true, name: 'flux-1a2b3c4d', bound: ['height', 'prompt', 'seed', 'steps', 'width'], notes: ['the checkpoint is kept as the workflow has it'] });
        expect(readWorkflowAnswer(ok([line('workflow', 'mine'), line('workflow', 'binds')]))).toEqual({ ok: true, name: 'mine', bound: [], notes: [] });
    });

    it('takes the engine\'s one line as why not', () => {
        expect(readWorkflowAnswer(refused(UI_FORMAT))).toEqual({ ok: false, why: UI_FORMAT });
    });

    it('takes no name that could be a path or a word of the patch', () => {
        for (const name of ['../x', 'a b', '"quoted"', 'A/B', '']) {
            expect(readWorkflowAnswer(ok([line('workflow', name)])).ok, name).toBe(false);
        }
    });
});

describe('a workflow sent', () => {
    it('goes as a kept blob, and the engine is asked by its hash, never by a path', async () => {
        const fake = fakeBinding();
        const file = workflow();
        const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
        expect(await importWorkflow(fake.raw.session as never, file)).toMatchObject({ ok: true, name: 'flux-1a2b3c4d' });
        expect(fake.raw.session.keepBlob).toHaveBeenCalledWith(hash, expect.any(Uint8Array));
        expect(fake.raw.session.request).toHaveBeenCalledWith(`workflow add ${hash} ${workflowStem(file.name)}`);
        expect(workflowStem('My Flux (v2).JSON')).toBe('my-flux-v2');
        expect(workflowStem('../../.json')).toBe('workflow');
    });

    it('too large is not sent at all', async () => {
        const fake = fakeBinding();
        const big = workflow();
        Object.defineProperty(big, 'size', { value: WORKFLOW_MAX + 1 });
        expect(await importWorkflow(fake.raw.session as never, big)).toEqual({ ok: false, why: 'too large for a ComfyUI workflow' });
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(fake.raw.session.request).not.toHaveBeenCalled();
    });
});

describe('a workflow dropped on the canvas', () => {
    it('makes one ComfyUI card naming it where it was let go, as ONE edit and one step, and its prompt takes the keys', async () => {
        const fake = fakeBinding();
        const { ids, failed } = await dropWorkflowsOnCanvas(fake.binding, [workflow()], { x: 100, y: 50 });
        expect(failed).toEqual([]);
        expect(fake.asked).toHaveLength(1);
        const [edit] = fake.asked as [Asked];
        expect(edit.label).toBe('Add ComfyUI workflow');
        expect(edit.options).toMatchObject({ holder: null });
        expect(edit.options?.record).not.toBe(false);
        expect(edit.lines).toEqual(['node comfyui picture.comfyui workflow="flux-1a2b3c4d"', 'layout node comfyui place x=100 y=50']);
        expect(ids).toEqual(['comfyui']);
        expect(takePromptFocus('comfyui')).toBe(true);
        // Nothing is pressed: the card makes a picture only when Make is.
        expect(fake.raw.session.request.mock.calls.map(([said]) => said)).toEqual([expect.stringMatching(/^workflow add [0-9a-f]{64} [a-z0-9-]+$/)]);
        expect(toasts.warning).not.toHaveBeenCalled();
    });

    it('at a group\'s level, is made there', async () => {
        const fake = fakeBinding();
        const { ids } = await dropWorkflowsOnCanvas(fake.binding, [workflow()], { x: 0, y: 0 }, 'g');
        expect(ids).toEqual(['g/comfyui']);
        expect(fake.asked[0]!.options).toMatchObject({ holder: 'g' });
    });

    it('refused, adds nothing and says the engine\'s one line, quietly', async () => {
        const fake = fakeBinding(() => refused(UI_FORMAT));
        const { ids, failed } = await dropWorkflowsOnCanvas(fake.binding, [workflow('ui.json')], { x: 0, y: 0 });
        expect(ids).toEqual([]);
        expect(failed).toEqual([{ name: 'ui.json', why: UI_FORMAT }]);
        expect(fake.raw.applyEdit).not.toHaveBeenCalled();
        expect(toasts.warning).toHaveBeenCalledTimes(1);
        expect(toasts.warning).toHaveBeenCalledWith('Workflow not taken', expect.objectContaining({ description: UI_FORMAT }));
    });

    it('two dropped, one refused: the other is made and the refused one is said by its name', async () => {
        const fake = fakeBinding((said) => (said.includes(` ${(fake as { bad?: string }).bad ?? '-'} `) ? refused('not JSON') : TAKEN));
        const bad = workflow('broken.json', 'not json');
        (fake as { bad?: string }).bad = await sha256Hex(new Uint8Array(await bad.arrayBuffer()));
        const { ids, failed } = await dropWorkflowsOnCanvas(fake.binding, [workflow(), bad], { x: 0, y: 0 });
        expect(ids).toEqual(['comfyui']);
        expect(failed).toEqual([{ name: 'broken.json', why: 'not JSON' }]);
        expect(toasts.warning).toHaveBeenCalledWith('Workflow not taken', expect.objectContaining({ description: 'not JSON' }));
    });

    it('a card the engine does not take is said, and nothing is selected', async () => {
        const fake = fakeBinding(undefined, 'refused');
        const { ids, failed } = await dropWorkflowsOnCanvas(fake.binding, [workflow()], { x: 0, y: 0 });
        expect(ids).toEqual([]);
        expect(failed).toEqual([{ name: 'flux-1a2b3c4d', why: 'unknown kind' }]);
        expect(takePromptFocus('comfyui')).toBe(false);
    });

    it('in a page, sends nothing, makes nothing and says why once', async () => {
        web.on = true;
        const fake = fakeBinding();
        expect(await dropWorkflowsOnCanvas(fake.binding, [workflow()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(await dropWorkflowsOnCanvas(fake.binding, [workflow()], { x: 0, y: 0 })).toEqual({ ids: [], failed: [] });
        expect(fake.raw.session.keepBlob).not.toHaveBeenCalled();
        expect(fake.raw.session.request).not.toHaveBeenCalled();
        expect(fake.raw.applyEdit).not.toHaveBeenCalled();
        expect(toasts.warning).toHaveBeenCalledTimes(1);
        expect(toasts.warning.mock.calls[0]![0]).toBe('Workflows need the desktop app');
    });

    it('with a photo: the workflow becomes a card, the photo a Photo node, each by its own drop', async () => {
        const fake = fakeBinding();
        const files = [workflow(), photo()];
        const flows = await dropWorkflowsOnCanvas(fake.binding, files, { x: 0, y: 0 });
        const photos = await dropPhotosOnCanvas(fake.binding, files, { x: 0, y: 320 });
        expect(flows.ids).toEqual(['comfyui']);
        expect(photos.ids).toEqual(['file']);
        expect(fake.asked.map((edit) => edit.lines[0]!.split(' ').slice(0, 3).join(' '))).toEqual(['node comfyui picture.comfyui', 'node file picture.file']);
        // The photo drop leaves the JSON alone, and the workflow drop the photo.
        expect(fake.raw.session.keepBlob).toHaveBeenCalledTimes(2);
        expect(fake.raw.session.request.mock.calls.filter(([said]) => said.startsWith('workflow add'))).toHaveLength(1);
    });
});
