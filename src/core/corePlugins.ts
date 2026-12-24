/**
 * Hosted plugins on the core, as the interface uses them: a plugin node's own
 * editor, learning a control, its parameters beyond its ports ("more"), a
 * restart after a crash, and scanning for plugins. What a plugin holds of its
 * own (a preset, its samples) the engine keeps by itself.
 *
 * The engine is the truth (`core/docs/plugins.md`, "Plugins"): every action here is
 * one request of the served patch, and what the page shows follows what the
 * engine then says to every client (`editor`, `learned`, `unlearned`,
 * `exposed`, `hidden`, `stopped`, `scanned`). The store keeps only what the
 * engine does not say back on its own: which nodes this page is learning for,
 * the parameters last listed, the last scan, and the ports put on or taken
 * off a face by hand.
 *
 * Imports no session at run time (types only), so the always-loaded app (the
 * Bench, the ring of a card) can use it without the core's chunk.
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import type { CoreParam, CoreScan, CoreSession } from './CoreSession';
import { addAddon, useAddons, type AddonsState } from './addons';
import { useCoreLive } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';
import { inWebCore } from './coreSwitch';
import { isSwitch } from './passes';
import type { Kind, KindPort } from './protocol';

interface CorePluginsState {
    /** Nodes whose next touched control in the editor gets a port (`learn`). */
    learning: Readonly<Record<string, boolean>>;
    /** The parameters of each plugin node, as `params` last listed them. */
    params: Readonly<Record<string, readonly CoreParam[]>>;
    /** A scan running, and what the last one found. */
    scan: { running: boolean; result: CoreScan | null };
    /**
     * Ports put on a node's face by hand on this page: exposed, learned, or
     * chosen from More. Not kept: once its dial is moved the patch sets it,
     * and a port the patch sets stays on the face.
     */
    pinned: Readonly<Record<string, readonly string[]>>;
    /**
     * Ports taken off a node's face by hand on this page, the first ones it
     * shows on its own included. Kept as `pinned` is: not kept, and a port
     * the patch sets or wires stays on the face all the same.
     */
    dropped: Readonly<Record<string, readonly string[]>>;
}

const EMPTY: CorePluginsState = { learning: {}, params: {}, scan: { running: false, result: null }, pinned: {}, dropped: {} };

export const useCorePlugins = create<CorePluginsState>(() => EMPTY);

const sessionNow = (): CoreSession | null => useCoreRuntime.getState().binding?.session ?? null;

/** Counts each attach and detach: an answer read for an earlier one is not kept. */
let attachment = 0;

/** A look for plugins asked for while another runs, which began without it: it runs after that one. */
let lookAgain: { retry?: string } | null = null;

/** The files somebody waits for (`readPlugins`): the next look reads them before the others, whoever begins it. */
const waitedFor = new Set<string>();

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
    if (!(key in record)) return record;
    const next = { ...record };
    delete next[key];
    return next;
}

/** Whether a node of the served patch is of a plugin kind. */
export function isPluginNode(session: CoreSession | null, node: string): boolean {
    const kind = session?.patch.nodes.get(node)?.kind;
    return Boolean(kind && session?.kinds.get(kind)?.plugin);
}

/**
 * Follow one session. Returns the function that stops following and clears
 * what was shown.
 */
export function attachCorePlugins(session: CoreSession): () => void {
    attachment++;
    lookAgain = null;
    const set = (patch: Partial<CorePluginsState>) => useCorePlugins.setState(patch);
    const relist = () => {
        for (const node of Object.keys(useCorePlugins.getState().params)) void readParams(node, session);
    };
    /** The add-ons with a plugin format that were on when last looked. */
    let formats: readonly string[] = [];
    const look = ({ addons }: AddonsState) => {
        const on = addons.filter((addon) => addon.on && addon.plugins.length > 0).map((addon) => addon.id);
        // In the background, for a format that is on when the engine is there or comes on later: its plugins are there by the time one is wanted.
        const comes = on.some((id) => !formats.includes(id));
        formats = on;
        if (comes && !inWebCore()) void scanPlugins(undefined, session);
    };
    const offs = [
        useAddons.subscribe(look),
        session.on('op', (op) => {
            if (op.op === 'del') {
                const state = useCorePlugins.getState();
                set({ learning: without(state.learning, op.id), params: without(state.params, op.id), pinned: without(state.pinned, op.id), dropped: without(state.dropped, op.id) });
            }
        }),
        session.on('ports', (what, ref) => {
            const node = ref.slice(0, ref.lastIndexOf('.'));
            const port = ref.slice(ref.lastIndexOf('.') + 1);
            if (what === 'learned') set({ learning: without(useCorePlugins.getState().learning, node) });
            if (what === 'hidden') unpinParam(node, port);
            else pinParam(node, port);
        }),
        // A learn taken back here or by another client.
        session.on('unlearned', (node) => set({ learning: without(useCorePlugins.getState().learning, node) })),
        // Every node of a kind shares its ports: a port exposed on one is on all.
        session.on('loaded', relist),
        session.on('scanned', (result) => {
            const next = lookAgain;
            lookAgain = null;
            set({ scan: { running: next !== null, result } });
            if (next) void scanPlugins(next.retry, session);
        }),
        session.on('status', (status) => {
            if (status === 'live') return;
            lookAgain = null;
            set({ learning: {}, scan: { ...useCorePlugins.getState().scan, running: false } });
        }),
    ];
    return () => {
        for (const off of offs) off();
        attachment++;
        useCorePlugins.setState(EMPTY);
    };
}

/** Ask the engine one plugin request; a refusal is said in a toast. */
async function ask(line: string, session = sessionNow()): Promise<boolean> {
    if (!session) return false;
    const answer = await session.request(line);
    if (!answer.ok && !answer.gone) toast.error(answer.reasons.join('; ') || `The engine refused: ${line}`, { id: `core-plugin:${line}` });
    return answer.ok;
}

/** Whether a plugin node's editor is open, as the engine last said. */
function editorOpen(node: string): boolean {
    return useCoreLive.getState().plugins[node]?.editor === true;
}

/** Open a plugin node's editor, or close it when it is open: the ↗ on its header. */
export function toggleEditor(node: string): Promise<boolean> {
    return ask(`${editorOpen(node) ? 'editor-close' : 'editor-open'} ${node}`);
}

/** Open a plugin node's editor, or bring it forward when it is open: a double-click on the node. */
export function focusEditor(node: string): Promise<boolean> {
    return ask(`editor-open ${node}`);
}

/**
 * Learn: the next control touched in the node's editor that has no port gets
 * one. The editor is where the control is touched, so it opens with it.
 */
export async function learnControl(node: string): Promise<boolean> {
    const session = sessionNow();
    if (!session) return false;
    if (!(await ask(`learn ${node}`, session))) return false;
    useCorePlugins.setState({ learning: { ...useCorePlugins.getState().learning, [node]: true } });
    if (!editorOpen(node)) await ask(`editor-open ${node}`, session);
    return true;
}

/**
 * Take a `learn` back (`unlearn`): the next control touched with no port goes
 * into `more` again. The node stops showing as learning once the engine has
 * answered, or when the node or the engine is gone; a refusal for a node that
 * is still there is said, and it still shows as learning.
 */
export async function stopLearning(node: string): Promise<boolean> {
    const session = sessionNow();
    const forget = () => useCorePlugins.setState({ learning: without(useCorePlugins.getState().learning, node) });
    if (!session) {
        forget();
        return false;
    }
    const answer = await session.request(`unlearn ${node}`);
    if (answer.ok || answer.gone || !session.patch.nodes.has(node)) forget();
    else toast.error(answer.reasons.join('; ') || `The engine refused: unlearn ${node}`, { id: `core-plugin:unlearn ${node}` });
    return answer.ok;
}

/** Start a stopped plugin's host anew (`restart`); it is given its state and values again. */
export function restartPlugin(node: string): Promise<boolean> {
    return ask(`restart ${node}`);
}

/** How long a save waits for each plugin's answer before it says that plugin was not saved. */
const SAVE_PATIENCE_MS = 15_000;

/** What a save of the plugins' states did: each node saved, each one not, and whether the engine was there at all. */
interface PluginSaveResult {
    saved: string[];
    failed: Array<{ node: string; why: string }>;
    /** No engine to ask (none bound, or not connected): nothing was saved, and nothing can be said of the plugins. */
    unreachable?: true;
}

/**
 * Save the state of every plugin node that runs, before the project is
 * exported: a copy made now holds what they hold now. A plugin that is stopped or missing has nothing to
 * give, and keeps the state it has. Resolves to what was saved and what
 * was not: a refusal, an answer that did not come in time, and every node
 * left when the connection ended are said as failed, so a save cut short
 * never reads as a whole one.
 */
export async function savePluginStates(patience = SAVE_PATIENCE_MS): Promise<PluginSaveResult> {
    const session = sessionNow();
    const saved: string[] = [];
    const failed: Array<{ node: string; why: string }> = [];
    if (!session || session.status !== 'live') return { saved, failed, unreachable: true };
    const running = useCoreLive.getState().plugins;
    const nodes = [...session.patch.nodes.keys()].filter((node) => {
        const state = running[node]?.state;
        return isPluginNode(session, node) && (!state || state === 'running');
    });
    for (const [at, node] of nodes.entries()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), patience);
        });
        const answer = await Promise.race([session.request(`save ${node}`), late]);
        clearTimeout(timer);
        if (!answer) {
            failed.push({ node, why: `the engine did not answer in ${Math.ceil(patience / 1000)} s` });
        } else if (answer.ok) {
            saved.push(node);
        } else if (answer.gone) {
            const why = 'the connection to the engine ended before it was saved';
            for (const left of nodes.slice(at)) failed.push({ node: left, why });
            break;
        } else failed.push({ node, why: answer.reasons.join('; ') || 'the engine refused' });
    }
    return { saved, failed };
}

/** List a plugin node's parameters again (`params`): its ports and those in `more`. */
export async function readParams(node: string, session = sessionNow()): Promise<readonly CoreParam[] | null> {
    if (!session) return null;
    const asked = attachment;
    const params = await session.params(node);
    // Read for a session since let go of: what it says is not this page's any more.
    if (asked !== attachment) return null;
    if (params) useCorePlugins.setState({ params: { ...useCorePlugins.getState().params, [node]: params } });
    return params;
}

/** Make a parameter a port of the node's kind (`expose`) and put it on the face, then list them again. */
export async function exposeParam(node: string, param: string | number): Promise<boolean> {
    const ok = await ask(`expose ${node} ${param}`);
    const params = await readParams(node);
    const name = typeof param === 'number' ? params?.find((p) => p.index === param)?.name : param;
    if (ok && name) pinParam(node, name);
    return ok;
}

/** Give a port back to `more` (`hide`), then list them again. */
export async function hideParam(node: string, port: string): Promise<boolean> {
    const ok = await ask(`hide ${node} ${port}`);
    if (ok) unpinParam(node, port);
    await readParams(node);
    return ok;
}

type Chosen = Readonly<Record<string, readonly string[]>>;

function adding(chosen: Chosen, node: string, port: string): Chosen {
    return chosen[node]?.includes(port) ? chosen : { ...chosen, [node]: [...(chosen[node] ?? []), port] };
}

function removing(chosen: Chosen, node: string, port: string): Chosen {
    if (!chosen[node]?.includes(port)) return chosen;
    const rest = chosen[node]!.filter((name) => name !== port);
    return rest.length ? { ...chosen, [node]: rest } : without(chosen, node);
}

/** Put a port of a plugin node on its face: a dial and a socket. Asks the engine nothing. */
export function pinParam(node: string, port: string): void {
    const { pinned, dropped } = useCorePlugins.getState();
    useCorePlugins.setState({ pinned: adding(pinned, node, port), dropped: removing(dropped, node, port) });
}

/** Forget that a port was put on a node's face by hand (it was hidden, say). Asks the engine nothing. */
export function unpinParam(node: string, port: string): void {
    useCorePlugins.setState({ pinned: removing(useCorePlugins.getState().pinned, node, port) });
}

/**
 * Take a port off a plugin node's face, one of the first ones it shows on its
 * own too; it stays a port, listed in More. A port the patch sets or wires
 * stays on the face all the same. Asks the engine nothing.
 */
export function dropParam(node: string, port: string): void {
    const { pinned, dropped } = useCorePlugins.getState();
    useCorePlugins.setState({ pinned: removing(pinned, node, port), dropped: adding(dropped, node, port) });
}

/** The inputs every plugin kind has that are the node's plumbing, not the plugin's parameters: where the song is, it hears by itself. */
export const PLUGIN_OWN: ReadonlySet<string> = new Set(['ramp', 'more', 'state', 'song_playing', 'song_position', 'song_bpm', 'song_bar', 'song_bar_start', 'song_per_bar', 'song_unit']);

/** What a keyboard brings to an instrument beside its notes: no dials of its own. */
export const HANDS: ReadonlySet<string> = new Set(['pedal', 'bend', 'wheel']);
/** The same on any card: a synthesizer on a MIDI cable calls its pedal `sustain`. */
export const PLAYED_ALONG: ReadonlySet<string> = new Set([...HANDS, 'sustain']);

/**
 * How many of a plugin's parameters its face shows before any is chosen: few
 * enough for a card, so a plugin first shows as something played.
 */
export const FACE_FIRST = 6;

/** Whether an input of a plugin kind is one of the plugin's parameters. */
export function isPluginParam(kind: Kind, port: KindPort): boolean {
    return !isSwitch(kind, port.name) && port.flow === 'value' && port.type === 'number' && !PLUGIN_OWN.has(port.name) && !isPluginHand(kind, port);
}

/** Whether an input of a plugin kind is moved by the hands that play it: a keyboard's pedal and wheels. */
export function isPluginHand(kind: Kind, port: KindPort): boolean {
    return kind.plugin !== undefined && HANDS.has(port.name) && kind.in.some(({ name, flow }) => name === 'notes' && flow === 'event');
}

/**
 * The parameters a plugin node shows on its face, each as a dial and a
 * socket. A plugin can have hundreds of ports, and a node with a dial for each
 * is a wall no one plays. So the face shows the first few unless taken off
 * by hand (`dropped`), every one the patch sets or a wire drives (that is
 * where its sound comes from), and every one put there by hand. The rest are
 * in More, one press from the face.
 */
export function pluginFaceParams(kind: Kind, sets: Iterable<string>, driven: Readonly<Record<string, string>>, pinned: readonly string[] = [], dropped: readonly string[] = []): Set<string> {
    const params = kind.in.filter((port) => isPluginParam(kind, port)).map((port) => port.name);
    const known = new Set(params);
    const face = new Set(params.slice(0, FACE_FIRST).filter((name) => !dropped.includes(name)));
    for (const name of [...sets, ...Object.keys(driven), ...pinned]) if (known.has(name)) face.add(name);
    return face;
}

/**
 * Look for plugins on the engine's computer, probing again a file that was
 * left out (`retry` its path, or `'all'`). The result arrives in the store's
 * `scan` once the engine says `scanned`. While another scan runs, this one
 * waits for it: that one may not know of a format or a file that came since.
 */
export async function scanPlugins(retry?: string, session = sessionNow()): Promise<boolean> {
    if (!session) return false;
    const before = useCorePlugins.getState().scan;
    useCorePlugins.setState({ scan: { ...before, running: true } });
    const answer = await session.scan(retry, [...waitedFor]);
    if (!answer.ok) {
        const failed = answer.reasons.join('; ') || 'the engine did not scan';
        if (/a scan is running/.test(failed)) lookAgain = { retry: retry ?? lookAgain?.retry };
        else {
            useCorePlugins.setState({ scan: { running: false, result: { ok: false, kinds: 0, probed: 0, known: 0, leftOut: before.result?.leftOut ?? [], failed } } });
        }
        return false;
    }
    return true;
}

/** Look for plugins, and wait until the engine has: the kinds it found are there then. */
export async function findPlugins(retry?: string): Promise<void> {
    await scanPlugins(retry);
    if (!useCorePlugins.getState().scan.running) return;
    await new Promise<void>((done) => {
        const stop = useCorePlugins.subscribe(({ scan }) => {
            if (scan.running) return;
            stop();
            done();
        });
    });
}

/**
 * Add what plays plugins' formats (`addons`, by id) and have their files read
 * before all others: the kinds of each that loaded, or why the engine refused.
 */
export async function readPlugins(files: readonly string[], addons: readonly string[]): Promise<{ kinds: ReadonlyMap<string, readonly string[]>; refused?: string }> {
    const session = sessionNow();
    const kinds = new Map<string, readonly string[]>();
    if (!session) return { kinds, refused: 'the engine is not here' };
    // Before the add-ons: one that comes in may begin a look by itself.
    for (const file of files) waitedFor.add(file);
    let stop = () => {};
    let looks = false;
    const read = new Promise<void>((done) => {
        const offs = [
            session.on('found', (file, its) => {
                if (!files.includes(file)) return;
                kinds.set(file, its);
                if (files.every((one) => kinds.has(one))) done();
            }),
            // A look that ends without one: it did not load, or is gone.
            useCorePlugins.subscribe(({ scan }) => {
                if (looks && !scan.running) done();
            }),
        ];
        stop = () => offs.forEach((off) => off());
    });
    let refused: string | undefined;
    for (const addon of addons) {
        const added = await addAddon(addon);
        if (!added.ok) refused = added.reasons[0] ?? 'the engine refused its format';
    }
    if (!refused) {
        looks = true;
        void scanPlugins(undefined, session);
        await read;
    }
    stop();
    for (const file of files) waitedFor.delete(file);
    return { kinds, refused };
}

/** Look for plugins because the person asked, and say what came of it. */
export async function lookForPlugins(retry?: string): Promise<void> {
    await findPlugins(retry);
    const { result } = useCorePlugins.getState().scan;
    if (!result) return;
    if (!result.ok) toast.warning('Could not look for plugins', { description: result.failed });
    else {
        const names = result.leftOut.map(({ file }) => file.split(/[\\/]/).pop()).join(', ');
        toast.success(result.kinds === 1 ? '1 plugin' : `${result.kinds || 'No'} plugins`, { description: names ? `Left out, they crashed: ${names}` : undefined });
    }
}

/** A parameter's name as a person reads it: `cutoff_freq` -> `Cutoff freq`. */
export function paramLabel(name: string): string {
    const spaced = name.replace(/_/g, ' ').trim();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
