/**
 * Files dropped on the canvas. Each becomes a node of the kind that opens it,
 * where it was let go. When the add-on with that kind is not on, the file waits
 * there as the node it is about to become and asks (`AddonAsks`), unless the
 * person said always: then the add-on is added and the node is just there.
 *
 * One way in for every file: its bytes are kept beside the patch (a sound as a
 * WAV the kinds read, a ComfyUI workflow taken in by the engine), and the node's
 * input names them. Files dropped together are one step of undo per add-on.
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import type { Position } from '../engine/types';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { addAddon, openerOf, setAlways, type Opener } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import { BLOB_MAX, blobName, sha256Hex } from './coreLive';
import { askPromptFocus } from './corePictures';
import { useCoreRuntime } from './coreRuntime';
import { asWav, WAV_KINDS } from './coreSamples';
import { inWebCore } from './coreSwitch';
import { importWorkflow, WORKFLOW_KIND } from './coreWorkflows';
import { scanPlugins } from './corePlugins';
import { addNodeLines } from './projection';
import { quoteText, splitRef } from './protocol';
import { PHOTO_KIND } from './pictureRefs';

/** Files waiting on the canvas for an answer, or saying why they were not taken. */
export interface AddonAsk {
    id: string;
    at: Position;
    holder: string | null;
    files: File[];
    /** The add-on that opens them; none when nothing does. */
    opener: Opener | null;
    /** `asking` waits for the person, `adding` for the engine; the others only say something and leave. */
    state: 'asking' | 'adding' | 'desktop' | 'unknown' | 'failed';
    why?: string;
}

export const useAddonAsks = create<{ asks: readonly AddonAsk[] }>(() => ({ asks: [] }));

let count = 0;

function put(ask: Omit<AddonAsk, 'id'>): AddonAsk {
    const made = { ...ask, id: `ask-${++count}` };
    useAddonAsks.setState(({ asks }) => ({ asks: [...asks, made] }));
    return made;
}

const change = (id: string, now: Partial<AddonAsk>) =>
    useAddonAsks.setState(({ asks }) => ({ asks: asks.map((ask) => (ask.id === id ? { ...ask, ...now } : ask)) }));

/** Take an ask off the canvas; its files are let go. */
export const dismissAsk = (id: string) => useAddonAsks.setState(({ asks }) => ({ asks: asks.filter((ask) => ask.id !== id) }));

/** How far apart nodes made by one drop stand, top to top. */
const STEP = 280;

/** A page's engine reads no photo and runs nothing of the computer. */
const needsDesktop = ({ addon, opens }: Opener) => inWebCore() && (addon.desktop || splitRef(opens.into)[0] === PHOTO_KIND);

/** What a file's input is set to once its bytes are kept, or why they are not. */
async function constantOf(binding: CoreGraphBinding, file: File, kind: string): Promise<{ constant: string } | { why: string }> {
    if (kind === WORKFLOW_KIND) {
        const taken = await importWorkflow(binding.session, file);
        return taken.ok ? { constant: quoteText(taken.name) } : { why: taken.why };
    }
    if (file.size > BLOB_MAX) return { why: 'larger than 256 MiB' };
    const raw = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!raw) return { why: 'the file could not be read' };
    const made = WAV_KINDS.has(kind) ? await asWav(raw, file.name) : { bytes: raw, name: blobName(file.name) };
    if (typeof made === 'string') return { why: made };
    const hash = await sha256Hex(made.bytes);
    const kept = await binding.session.keepBlob(hash, made.bytes);
    return kept.ok ? { constant: `blob:${hash}:${made.name}` } : { why: kept.reasons[0] ?? 'the engine did not keep it' };
}

/** Make a node for each file, as one step of undo, and choose them. Returns the files not taken, with why. */
async function place(binding: CoreGraphBinding, files: readonly File[], opener: Opener, at: Position, holder: string | null): Promise<Array<{ file: File; why: string }>> {
    // A plugin file is not a node's bytes: with its format on, the engine looks for what is installed.
    if (opener.opens.into === 'plugin') {
        await scanPlugins();
        return [];
    }
    const [kind, port] = splitRef(opener.opens.into);
    const failed: Array<{ file: File; why: string }> = [];
    const taken: Array<{ file: File; constant: string }> = [];
    for (const file of files) {
        const one = await constantOf(binding, file, kind);
        if ('constant' in one) taken.push({ file, constant: one.constant });
        else failed.push({ file, why: one.why });
    }
    if (!taken.length) return failed;
    let ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        ids = [];
        return taken.flatMap(({ constant }, n) => {
            const { id, lines } = addNodeLines(model, kind, { x: at.x, y: at.y + n * STEP }, new Map(), reserved);
            lines[0] += ` ${port}=${constant}`;
            reserved.add(id);
            ids.push(holder ? `${holder}/${id}` : id);
            return lines;
        });
    }, taken.length === 1 ? `Add ${taken[0]!.file.name}` : `Add ${taken.length} files`, { holder });
    if (!result.ok) return [...failed, ...taken.map(({ file }) => ({ file, why: result.reasons[0] ?? 'the engine refused it' }))];
    // The canvas may show another level by now: what is made elsewhere is not chosen here.
    if (useCanvasNavigationStore.getState().currentViewNodeId === holder) useGraphStore.setState({ selectedNodeIds: new Set(ids), selectedConnectionIds: new Set() });
    if (kind === WORKFLOW_KIND) askPromptFocus(ids[0]!);
    return failed;
}

/** Say on the canvas, where they were let go, which files were not taken. */
const sayFailed = (failed: ReadonlyArray<{ file: File; why: string }>, opener: Opener | null, at: Position, holder: string | null) =>
    failed.forEach(({ file, why }, n) => put({ files: [file], opener, at: { x: at.x, y: at.y + n * STEP }, holder, state: 'failed', why }));

/** Files let go on the canvas at a place, at the level it showed then. */
export async function dropFiles(files: Iterable<File> | ArrayLike<File>, at: Position, holder: string | null): Promise<void> {
    const binding = useCoreRuntime.getState().binding;
    if (!binding) return;
    // The state as the engine has it now, not as a page last heard it.
    const said = await binding.session.addons().catch((error: Error) => error);
    if (said instanceof Error) return sayFailed(Array.from(files as ArrayLike<File>, (file) => ({ file, why: said.message })), null, at, holder);
    const groups = new Map<string, { opener: Opener | null; files: File[] }>();
    for (const file of Array.from(files as ArrayLike<File>)) {
        const opener = await openerOf(file, said.addons);
        const key = opener?.opens.into ?? '';
        const group = groups.get(key);
        if (group) group.files.push(file);
        else groups.set(key, { opener, files: [file] });
    }
    let row = 0;
    for (const { opener, files: together } of groups.values()) {
        const here = { x: at.x, y: at.y + row * STEP };
        const ask = { files: together, opener, at: here, holder };
        if (!opener) put({ ...ask, state: 'unknown' });
        else if (needsDesktop(opener)) put({ ...ask, state: 'desktop' });
        else if (!opener.addon.on && !said.always) {
            put({ ...ask, state: 'asking' });
            // The room its nodes will need, once the person says yes.
            row += together.length;
            continue;
        }
        else {
            const added = opener.addon.on ? null : await addAddon(opener.addon.id);
            if (added && !added.ok) put({ ...ask, state: 'failed', why: added.reasons[0] });
            else {
                sayFailed(await place(binding, together, opener, here, holder), opener, here, holder);
                row += together.length;
                continue;
            }
        }
        row++;
    }
}

/** The person said yes, or always, to files that wait: their add-on is added and they become their nodes. */
export async function acceptAsk(id: string, always = false): Promise<void> {
    const ask = useAddonAsks.getState().asks.find((one) => one.id === id);
    const binding = useCoreRuntime.getState().binding;
    if (ask?.state !== 'asking' || !ask.opener || !binding) return;
    change(id, { state: 'adding' });
    const added = await addAddon(ask.opener.addon.id);
    if (!added.ok) return change(id, { state: 'failed', why: added.reasons[0] });
    if (always) {
        const kept = await setAlways(true);
        if (!kept.ok) toast.error(kept.reasons[0] ?? 'Always was not kept');
    }
    const failed = await place(binding, ask.files, ask.opener, ask.at, ask.holder);
    dismissAsk(id);
    sayFailed(failed, ask.opener, ask.at, ask.holder);
}
