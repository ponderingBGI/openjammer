/**
 * Taking in a ComfyUI workflow file, for the ComfyUI card that runs it.
 *
 * The file's bytes go beside the patch as a kept blob, as a photo's do
 * (`keep` + `blob` lines), and the engine is asked `workflow add <hash>`: it
 * reads the workflow from those bytes (never a path from the page), puts its
 * `$` places in, and writes it into the copy of `picture.comfyui` beside the
 * patch. It answers with the workflow's name, the names it binds and notes:
 *
 *     workflow <name>
 *     workflow binds <name> ...
 *     workflow note "<text>"
 *     ok
 *
 * or with one line why not. `dropFiles.ts` then adds the node that names it.
 * Nothing is sent to a server and nothing runs: the copy beside the patch is a
 * kind of its own, allowed once on the card as any worker kind is, and the card
 * makes a picture only when Make is pressed.
 *
 * Only the person at this computer imports: `workflow add` is a request the
 * link between two computers never passes (`coreRemoteRelay.ts`).
 */

import type { CoreAnswer, CoreSession } from './CoreSession';
import { sha256Hex } from './coreLive';
import { unquoteText } from './protocol';

/** The kind a dropped workflow runs on. */
export const WORKFLOW_KIND = 'picture.comfyui';

/** The largest workflow file sent to the engine: a workflow is a few kilobytes of JSON, so a file this large is no workflow. */
export const WORKFLOW_MAX = 4 << 20;

/** A workflow's name as the engine makes it: small letters, digits and dashes. */
const NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** What became of one workflow file. */
export type WorkflowOutcome = { ok: true; name: string; bound: string[]; notes: string[] } | { ok: false; why: string };

/** Read the engine's answer to `workflow add`. */
export function readWorkflowAnswer(answer: CoreAnswer): WorkflowOutcome {
    if (!answer.ok) return { ok: false, why: answer.reasons[0] || 'the engine did not take it' };
    let name = '';
    let bound: string[] = [];
    const notes: string[] = [];
    for (const line of answer.lines) {
        if (line.head !== 'workflow') continue;
        // Every line of the answer is a `workflow` line: `bound` and `note` are other things the engine tells.
        const [word = '', ...more] = line.rest.trim().split(' ');
        if (word === 'binds') bound = more.filter(Boolean);
        else if (word === 'note') notes.push(unquoteText(more.join(' ')));
        else name = word + (more.length ? ' ' + more.join(' ') : '');
    }
    if (!NAME.test(name)) return { ok: false, why: 'the engine named no workflow' };
    return { ok: true, name, bound, notes };
}

/** A readable word from a file's name, for the start of the workflow's name (the engine cleans it again). */
export function workflowStem(fileName: string): string {
    const word = fileName.replace(/\.json$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    return word.replace(/-+$/, '') || 'workflow';
}

/** Send one workflow file beside the patch and have the engine take it in. */
export async function importWorkflow(session: Pick<CoreSession, 'keepBlob' | 'request'>, file: File): Promise<WorkflowOutcome> {
    if (file.size > WORKFLOW_MAX) return { ok: false, why: 'too large for a ComfyUI workflow' };
    const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!bytes) return { ok: false, why: 'the file could not be read' };
    const hash = await sha256Hex(bytes);
    const kept = await session.keepBlob(hash, bytes);
    if (!kept.ok) return { ok: false, why: kept.reasons[0] || 'the file could not be sent' };
    return readWorkflowAnswer(await session.request(`workflow add ${hash} ${workflowStem(file.name)}`));
}
