/**
 * A ComfyUI workflow dropped on the canvas becomes a ComfyUI card that runs it.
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
 * or with one line why not. Then one `picture.comfyui` node is added where
 * the file was let go, with `workflow="<name>"`, as one step of undo. Nothing
 * is sent to a server and nothing runs: the copy beside the patch is a kind
 * of its own, allowed once on the card as any worker kind is, and the card
 * makes a picture only when Make is pressed.
 *
 * The engine in a page runs no worker kind: there the drop is refused with
 * one line. Only the person at this computer imports: `workflow add` is a
 * request the link between two computers never passes (`coreRemoteRelay.ts`).
 */

import { toast } from 'sonner';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreAnswer, CoreSession } from './CoreSession';
import { inWebCore } from './coreSwitch';
import { sha256Hex } from './coreLive';
import { askPromptFocus } from './corePictures';
import { addNodeLines } from './projection';
import { unquoteText } from './protocol';
import { HINTS } from '../hints';
import type { Position } from '../engine/types';

/** The kind a dropped workflow runs on. */
export const WORKFLOW_KIND = 'picture.comfyui';

/** The largest workflow file sent to the engine: a workflow is a few kilobytes of JSON, so a file this large is no workflow. */
export const WORKFLOW_MAX = 4 << 20;

/** A workflow's name as the engine makes it: small letters, digits and dashes. */
const NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** What became of one workflow file. */
export type WorkflowOutcome = { ok: true; name: string; bound: string[]; notes: string[] } | { ok: false; why: string };

/** Of dropped files, the ones that are JSON: by their type, or by their name when the system gives no type. */
export function workflowFiles(files: Iterable<File> | ArrayLike<File> | null | undefined): File[] {
    if (!files) return [];
    return Array.from(files as ArrayLike<File>).filter((file) => file.type === 'application/json' || /\.json$/i.test(file.name ?? ''));
}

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

/** What workflows dropped on the canvas came to: the nodes made (store ids), and each file not taken with why. */
export interface DroppedWorkflows {
    ids: string[];
    failed: Array<{ name: string; why: string }>;
}

/** Whether the page was told once that its engine runs no workflow. */
let toldWeb = false;

/** Say which dropped workflows were not taken, in the engine's one line: the canvas has no card to hint on. */
function tellNotTaken(failed: DroppedWorkflows['failed']): void {
    if (!failed.length) return;
    const description = failed.map((one) => (failed.length === 1 ? one.why : `${one.name}: ${one.why}`)).join('\n');
    toast.warning(failed.length === 1 ? HINTS.workflowNotTaken.hint : `${failed.length} workflows were not taken`, { id: 'core-workflow-not-taken', description, duration: 6000 });
}

const storeIdOf = (holder: string | null, local: string) => (holder ? `${holder}/${local}` : local);

/**
 * Workflow files dropped on the canvas: a ComfyUI card each where they were
 * let go, stacked, at the level the drop was made at, as one step of undo.
 * The first card made takes the keys in its prompt field.
 */
export async function dropWorkflowsOnCanvas(binding: CoreGraphBinding, files: Iterable<File> | ArrayLike<File>, at: Position, holder: string | null = null): Promise<DroppedWorkflows> {
    const workflows = workflowFiles(files);
    if (!workflows.length) return { ids: [], failed: [] };
    if (inWebCore()) {
        if (!toldWeb) {
            toldWeb = true;
            toast.warning(HINTS.workflowWeb.hint, { id: 'core-workflow-web', description: HINTS.workflowWeb.explain, duration: 6000 });
        }
        return { ids: [], failed: [] };
    }
    const taken: string[] = [];
    const failed: DroppedWorkflows['failed'] = [];
    for (const file of workflows) {
        const one = await importWorkflow(binding.session, file).catch((): WorkflowOutcome => ({ ok: false, why: 'the file could not be sent' }));
        if (one.ok) taken.push(one.name);
        else failed.push({ name: file.name || 'workflow.json', why: one.why });
    }
    if (!taken.length) {
        tellNotTaken(failed);
        return { ids: [], failed };
    }
    // One gesture, one edit and one step of undo.
    const ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        ids.length = 0;
        return taken.flatMap((name, n) => {
            const { id, lines } = addNodeLines(model, WORKFLOW_KIND, { x: at.x, y: at.y + n * 320 }, new Map(), reserved, new Map([['workflow', name]]));
            reserved.add(id);
            ids.push(id);
            return lines;
        });
    }, 'Add ComfyUI workflow', { holder });
    if (!result.ok) {
        failed.push(...taken.map((name) => ({ name, why: result.reasons[0] || 'the engine refused the card' })));
        tellNotTaken(failed);
        return { ids: [], failed };
    }
    tellNotTaken(failed);
    const made = ids.map((id) => storeIdOf(holder, id));
    if (made[0]) askPromptFocus(made[0]);
    return { ids: made, failed };
}

/** Forget that the page was told (tests). */
export function _forgetToldForTests(): void {
    toldWeb = false;
}
