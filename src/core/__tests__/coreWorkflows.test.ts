/**
 * A ComfyUI workflow file taken in (`coreWorkflows.ts`): its bytes are kept
 * beside the patch and the engine is asked `workflow add <hash>`. What a drop
 * makes of it is in `dropFiles.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';
import type { CoreAnswer } from '../CoreSession';
import { sha256Hex } from '../coreLive';
import { importWorkflow, readWorkflowAnswer, workflowStem, WORKFLOW_MAX } from '../coreWorkflows';

const line = (head: string, rest: string) => ({ head, rest });
const ok = (lines: Array<{ head: string; rest: string }> = []): CoreAnswer => ({ ok: true, lines, reasons: [] });
const refused = (why: string): CoreAnswer => ({ ok: false, lines: [], reasons: [why] });
const TAKEN = ok([line('workflow', 'flux-1a2b3c4d'), line('workflow', 'binds height prompt seed steps width'), line('workflow', 'note "the checkpoint is kept as the workflow has it"')]);
const UI_FORMAT = "this is a workflow saved the ordinary way: use Export (API) in ComfyUI's workflow menu";

/** An engine that answers `workflow add`. */
const fakeSession = () => ({
    request: vi.fn(async (_line: string) => TAKEN),
    keepBlob: vi.fn(async (_hash: string, _bytes: Uint8Array) => ok()),
});

const workflow = (name = 'flux.json', text = '{"3": {"class_type": "KSampler", "inputs": {}}}', type = 'application/json') => new File([text], name, { type });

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
        const session = fakeSession();
        const file = workflow();
        const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
        expect(await importWorkflow(session as never, file)).toMatchObject({ ok: true, name: 'flux-1a2b3c4d' });
        expect(session.keepBlob).toHaveBeenCalledWith(hash, expect.any(Uint8Array));
        expect(session.request).toHaveBeenCalledWith(`workflow add ${hash} ${workflowStem(file.name)}`);
        expect(workflowStem('My Flux (v2).JSON')).toBe('my-flux-v2');
        expect(workflowStem('../../.json')).toBe('workflow');
    });

    it('too large is not sent at all', async () => {
        const session = fakeSession();
        const big = workflow();
        Object.defineProperty(big, 'size', { value: WORKFLOW_MAX + 1 });
        expect(await importWorkflow(session as never, big)).toEqual({ ok: false, why: 'too large for a ComfyUI workflow' });
        expect(session.keepBlob).not.toHaveBeenCalled();
        expect(session.request).not.toHaveBeenCalled();
    });
});
