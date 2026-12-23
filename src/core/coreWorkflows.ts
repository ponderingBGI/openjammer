/**
 * Taking in a ComfyUI workflow file: it becomes a kind beside the patch, a node
 * like the workflows the person saved in ComfyUI. A picture ComfyUI made holds
 * the workflow that made it, and is taken in the same way: its node has that
 * picture from the start.
 *
 * The file's bytes are kept beside the patch as a photo's are (`keep` + `blob`
 * lines), and the engine is asked `workflow add <hash> <name>`: it reads the
 * workflow with what the person's ComfyUI has, so ComfyUI has to be open, and
 * answers `workflow <kind>`, or with one line why not. Nothing is saved in
 * ComfyUI and nothing runs before Make is pressed.
 *
 * Only the person at this computer imports: `workflow add` is a request the
 * link between two computers never passes (`coreRemoteRelay.ts`).
 */

import type { CoreSession } from './CoreSession';
import { sha256Hex } from './coreLive';

/** What an add-on's `opens` says for such a file: it is a node of its own, not the input of one. */
export const OPENS_WORKFLOW = 'workflow';

/** The largest workflow file taken, as the engine has it. */
export const WORKFLOW_MAX = 32 << 20;

/** What became of one workflow file: the kind it is now. */
type WorkflowOutcome = { kind: string } | { why: string };

/** Send one workflow file beside the patch and have the engine make it a kind. */
export async function importWorkflow(session: Pick<CoreSession, 'keepBlob' | 'request' | 'loadKinds'>, file: File): Promise<WorkflowOutcome> {
    if (file.size > WORKFLOW_MAX) return { why: 'too large for a ComfyUI workflow' };
    const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!bytes) return { why: 'the file could not be read' };
    const hash = await sha256Hex(bytes);
    const kept = await session.keepBlob(hash, bytes);
    if (!kept.ok) return { why: kept.reasons[0] || 'the file could not be sent' };
    const answer = await session.request(`workflow add ${hash} ${file.name.replace(/\s+/g, ' ')}`);
    const kind = answer.lines.find((line) => line.head === 'workflow')?.rest.trim();
    if (!answer.ok || !kind) return { why: answer.reasons[0] || 'the engine did not take it' };
    // Its node is made next: the kind has to be known here by then.
    await session.loadKinds();
    return { kind };
}
