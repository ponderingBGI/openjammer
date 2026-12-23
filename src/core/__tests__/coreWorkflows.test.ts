/**
 * A ComfyUI workflow file taken in (`coreWorkflows.ts`): its bytes are kept
 * beside the patch and the engine is asked `workflow add <hash> <name>`. What a
 * drop makes of it is in `dropFiles.test.ts`.
 */

import { describe, expect, it, vi } from 'vitest';
import type { CoreAnswer } from '../CoreSession';
import { sha256Hex } from '../coreLive';
import { importWorkflow, WORKFLOW_MAX } from '../coreWorkflows';

const ok = (lines: CoreAnswer['lines'] = []): CoreAnswer => ({ ok: true, lines, reasons: [] });

const fakeSession = (answer: CoreAnswer = ok([{ head: 'workflow', rest: 'comfy.my-flux-v2' }])) => ({
    request: vi.fn(async (_line: string) => answer),
    keepBlob: vi.fn(async (_hash: string, _bytes: Uint8Array) => ok()),
    loadKinds: vi.fn(async () => null),
});

const workflow = (name = 'My Flux (v2).json') => new File(['{"3": {"class_type": "KSampler", "inputs": {}}}'], name);

describe('a workflow sent', () => {
    it('goes as a kept blob, is asked for by its hash and name, and is known as a kind after', async () => {
        const session = fakeSession();
        const file = workflow();
        const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
        expect(await importWorkflow(session, file)).toEqual({ kind: 'comfy.my-flux-v2' });
        expect(session.keepBlob).toHaveBeenCalledWith(hash, expect.any(Uint8Array));
        expect(session.request).toHaveBeenCalledWith(`workflow add ${hash} My Flux (v2).json`);
        expect(session.loadKinds).toHaveBeenCalledTimes(1);
    });

    it('stays one line, whatever the file is called', async () => {
        const session = fakeSession();
        await importWorkflow(session, workflow('a\nstop.json'));
        expect(session.request.mock.calls[0]![0]).toMatch(/^workflow add [0-9a-f]{64} a stop\.json$/);
    });

    it('that the engine does not take says the engine\'s own words', async () => {
        const why = 'ComfyUI is not running at 127.0.0.1:8188 or 127.0.0.1:8000';
        const session = fakeSession({ ok: false, lines: [], reasons: [why] });
        expect(await importWorkflow(session, workflow())).toEqual({ why });
        expect(session.loadKinds).not.toHaveBeenCalled();
    });

    it('too large is not sent at all', async () => {
        const session = fakeSession();
        const big = workflow();
        Object.defineProperty(big, 'size', { value: WORKFLOW_MAX + 1 });
        expect(await importWorkflow(session, big)).toEqual({ why: 'too large for a ComfyUI workflow' });
        expect(session.keepBlob).not.toHaveBeenCalled();
        expect(session.request).not.toHaveBeenCalled();
    });
});
