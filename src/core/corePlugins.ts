/**
 * Hosted plugins on the core, as the interface uses them: a plugin node's own
 * editor, learning a control, its parameters beyond its ports ("more"), its
 * state saved, a restart after a crash, and scanning for plugins.
 *
 * The engine is the truth (`core/README.md`, "Plugins"): every action here is
 * one request of the served patch, and what the page shows follows what the
 * engine then says to every client (`editor`, `learned`, `exposed`, `hidden`,
 * `stopped`, `scanned`). The store keeps only what the engine does not say
 * back on its own: which nodes this page is learning for, which may hold
 * settings that were not saved, the parameters last listed, and the last scan.
 *
 * Imports no session at run time (types only), so the always-loaded app (the
 * Bench, the context menu, Ctrl+S) can use it without the core's chunk.
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import type { CoreParam, CoreScan, CoreSession } from './CoreSession';
import { useCoreLive } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';
import { splitRef } from './protocol';

export interface CorePluginsState {
    /** Nodes whose next touched control in the editor gets a port (`learn`). */
    learning: Readonly<Record<string, boolean>>;
    /**
     * Nodes whose plugin may hold settings that are not saved: its editor was
     * opened, or a control turned in it, since its state was last set. Only
     * the plugin knows what its editor changed, so this errs on the side of
     * saving.
     */
    unsaved: Readonly<Record<string, boolean>>;
    /** The parameters of each plugin node, as `params` last listed them. */
    params: Readonly<Record<string, readonly CoreParam[]>>;
    /** A scan running, and what the last one found. */
    scan: { running: boolean; result: CoreScan | null };
}

const EMPTY: CorePluginsState = { learning: {}, unsaved: {}, params: {}, scan: { running: false, result: null } };

export const useCorePlugins = create<CorePluginsState>(() => EMPTY);

const sessionNow = (): CoreSession | null => useCoreRuntime.getState().binding?.session ?? null;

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

/** The plugin a node hosts, as `kinds` says it. */
export function pluginOf(session: CoreSession | null, node: string) {
    const kind = session?.patch.nodes.get(node)?.kind;
    return kind ? session?.kinds.get(kind)?.plugin : undefined;
}

/**
 * Follow one session. Returns the function that stops following and clears
 * what was shown.
 */
export function attachCorePlugins(session: CoreSession): () => void {
    const set = (patch: Partial<CorePluginsState>) => useCorePlugins.setState(patch);
    const relist = () => {
        for (const node of Object.keys(useCorePlugins.getState().params)) void readParams(node, session);
    };
    const offs = [
        session.on('editor', (node, open) => {
            if (open) set({ unsaved: { ...useCorePlugins.getState().unsaved, [node]: true } });
        }),
        session.on('edited', (node) => set({ unsaved: { ...useCorePlugins.getState().unsaved, [node]: true } })),
        session.on('op', (op) => {
            const state = useCorePlugins.getState();
            if (op.op === 'set' || op.op === 'unset') {
                const [node, port] = splitRef(op.ref);
                if (port === 'state') set({ unsaved: without(state.unsaved, node) });
            } else if (op.op === 'del') {
                set({ unsaved: without(state.unsaved, op.id), learning: without(state.learning, op.id), params: without(state.params, op.id) });
            }
        }),
        session.on('ports', (what, ref) => {
            const node = ref.slice(0, ref.lastIndexOf('.'));
            if (what === 'learned') set({ learning: without(useCorePlugins.getState().learning, node) });
        }),
        // Every node of a kind shares its ports: a port exposed on one is on all.
        session.on('loaded', relist),
        session.on('scanned', (result) => set({ scan: { running: false, result } })),
        session.on('status', (status) => {
            if (status !== 'live') set({ learning: {}, scan: { ...useCorePlugins.getState().scan, running: false } });
        }),
    ];
    return () => {
        for (const off of offs) off();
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
export function editorOpen(node: string): boolean {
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
 * Stop showing a node as learning. The engine has no request to take a
 * `learn` back: the next control touched with no port still gets one.
 */
export function forgetLearning(node: string): void {
    useCorePlugins.setState({ learning: without(useCorePlugins.getState().learning, node) });
}

/** Start a stopped plugin's host anew (`restart`); it is given its state and values again. */
export function restartPlugin(node: string): Promise<boolean> {
    return ask(`restart ${node}`);
}

/** Keep what a plugin holds now as its state, beside the patch (`save`). */
export async function savePluginState(node: string): Promise<boolean> {
    const ok = await ask(`save ${node}`);
    if (ok) useCorePlugins.setState({ unsaved: without(useCorePlugins.getState().unsaved, node) });
    return ok;
}

/**
 * Save the state of every plugin node that runs, before a project save:
 * Ctrl+S on the core. A plugin that is stopped or missing has nothing to
 * give, and keeps the state it has. Resolves to what was saved and what
 * was refused.
 */
export async function savePluginStates(): Promise<{ saved: string[]; failed: Array<{ node: string; why: string }> }> {
    const session = sessionNow();
    const saved: string[] = [];
    const failed: Array<{ node: string; why: string }> = [];
    if (!session || session.status !== 'live') return { saved, failed };
    const running = useCoreLive.getState().plugins;
    for (const node of session.patch.nodes.keys()) {
        if (!isPluginNode(session, node)) continue;
        const state = running[node]?.state;
        if (state && state !== 'running') continue;
        const answer = await session.request(`save ${node}`);
        if (answer.ok) {
            saved.push(node);
            useCorePlugins.setState({ unsaved: without(useCorePlugins.getState().unsaved, node) });
        } else if (!answer.gone) failed.push({ node, why: answer.reasons.join('; ') || 'the engine refused' });
    }
    return { saved, failed };
}

/** List a plugin node's parameters again (`params`): its ports and those in `more`. */
export async function readParams(node: string, session = sessionNow()): Promise<readonly CoreParam[] | null> {
    if (!session) return null;
    const params = await session.params(node);
    if (params) useCorePlugins.setState({ params: { ...useCorePlugins.getState().params, [node]: params } });
    return params;
}

/** Make a parameter a port of the node's kind (`expose`), then list them again. */
export async function exposeParam(node: string, param: string | number): Promise<boolean> {
    const ok = await ask(`expose ${node} ${param}`);
    await readParams(node);
    return ok;
}

/** Give a port back to `more` (`hide`), then list them again. */
export async function hideParam(node: string, port: string): Promise<boolean> {
    const ok = await ask(`hide ${node} ${port}`);
    await readParams(node);
    return ok;
}

/**
 * Look for plugins on the engine's computer, probing again a file that was
 * left out (`retry` its path, or `'all'`). The result arrives in the store's
 * `scan` once the engine says `scanned`.
 */
export async function scanPlugins(retry?: string): Promise<boolean> {
    const session = sessionNow();
    if (!session) return false;
    const before = useCorePlugins.getState().scan;
    useCorePlugins.setState({ scan: { ...before, running: true } });
    const answer = await session.scan(retry);
    if (!answer.ok) {
        const failed = answer.reasons.join('; ') || 'the engine did not scan';
        // A scan someone else started is running: its `scanned` line ends this one too.
        if (!/a scan is running/.test(failed)) {
            useCorePlugins.setState({ scan: { running: false, result: { ok: false, kinds: 0, probed: 0, known: 0, leftOut: before.result?.leftOut ?? [], failed } } });
        }
        return false;
    }
    return true;
}

/** A parameter's name as a person reads it: `cutoff_freq` -> `Cutoff freq`. */
export function paramLabel(name: string): string {
    const spaced = name.replace(/_/g, ' ').trim();
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
