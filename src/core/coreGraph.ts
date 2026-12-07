/**
 * The graph store on the new core: `graphStore` as a projection of patch plus
 * layout, its user-intent actions sent as core ops through a {@link CoreSession}.
 *
 * Attached only behind the switch (`?core=1`, see `coreSwitch.ts`). While
 * attached:
 * - the store's `nodes`, `connections` and `rootNodeIds` change only from what
 *   the engine said (`op`, `layout`, a fresh snapshot), projected by
 *   `projection.ts`. The one exception is what is under the hand: a node being
 *   dragged and a knob being turned show at once, and that overlay is dropped as
 *   soon as the engine has answered;
 * - add node, connect, move, set a value, delete, swap a face's type become op
 *   lines, asked for in order, one edit at a time;
 * - undo and redo stay where they were, in `historyStore`, as a `core` domain
 *   whose verbs are op lines: the inverse of an edit is exactly the `undo` lines
 *   the engine answered. A gesture (drag, turn) is one entry, one `Ctrl+Z`;
 * - the old store's own actions are put back when it detaches.
 *
 * Nothing here touches the old engine: the App does not start the executor on
 * this path (see `App.tsx`), so the patch is seen and edited, not heard yet.
 */

import { getNodeDefinition } from '../engine/registry';
import { registerDynamicPlugin } from '../engine/dynamicRegistry';
import { registerAll } from '../store/commandRegistry';
import type { NodeType, Position } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import { useAudioStore } from '../store/audioStore';
import { registerHistoryDriver, useHistoryStore, type EditVerb } from '../store/historyStore';
import { useUIFeedbackStore } from '../store/uiFeedbackStore';
import { logger } from '../utils/log';
import { CoreSession, type CoreStatus } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { attachCoreLive } from './coreLiveStore';
import { attachCorePlugins } from './corePlugins';
import { attachCoreTransport } from './coreTransport';
import { installCoreKeys, playedNode } from './coreKeys';
import { CoreValueHub } from './coreValues';
import type { CoreTarget } from './coreSwitch';
import { OLD_TYPES_WITHOUT_KIND } from './faces';
import { kindActions } from './kindActions';
import {
    addNodeLines,
    againLines,
    connectLines,
    corePortName,
    CORE_PLUGIN_PREFIX,
    dataLines,
    deleteLines,
    emptyOverlay,
    genericDefinition,
    keepUnchanged,
    kindForNewNode,
    moveLines,
    projectGraph,
    takeCopy,
    typeSwapLines,
    type CoreClip,
    type CoreModel,
    type CoreOverlay,
} from './projection';
import { parseOp, splitRef } from './protocol';

const log = logger('core');

/** The store actions this binding replaces while attached. */
const REPLACED = [
    'addNode', 'removeNode', 'updateNodePosition', 'moveNodes', 'updateNodeData', 'updateNodePorts', 'renamePort',
    'updateNodeType', 'setNodePluginId', 'updateInstrumentRow', 'updateKeyGain', 'updateSamplerRow', 'addConnection',
    'reconnectConnection', 'removeConnection', 'deleteSelected', 'clearGraph', 'loadGraph', 'copySelected',
    'pasteClipboard', 'duplicateSelected', 'beginGesture', 'endGesture',
] as const;

type GraphState = ReturnType<typeof useGraphStore.getState>;
type Replaced = Pick<GraphState, (typeof REPLACED)[number]>;

/** A gesture's edits, collected into one history entry. */
interface Batch {
    doLines: string[];
    undoLines: string[];
    pending: number;
    open: boolean;
}

interface Item {
    /**
     * The op lines, made when the item's turn comes, against the patch as the
     * engine has answered everything before it. Lines made when the hand moved
     * would be stale by then: a place written twice, an id taken twice.
     */
    build: () => string[];
    /** The lines that were asked for, once the item ran. */
    lines?: string[];
    /** Record in history (a player's edit), or not (an undo/redo being applied). */
    record: boolean;
    batch: Batch | null;
    /** Items with the same key queued back to back are merged: only the newest lines are asked for. */
    key?: string;
    /** Overlay entries this item shows ahead of the engine. */
    positions?: string[];
    sets?: string[];
    label: string;
    started?: boolean;
    /** Called once the engine has answered the item. */
    after?: (ok: boolean) => void;
    /**
     * Ask for each line on its own and keep every one the engine takes, still
     * as one step of undo; the lines it refused are put here with its reason.
     */
    each?: Array<{ line: string; why: string }>;
    /** With `each`: the lines the engine took, shared with whoever enqueued the item. */
    taken?: string[];
}

/** Something the engine or this binding said a person should know. */
export interface CoreNotice {
    level: 'refused' | 'failed' | 'problem' | 'print' | 'stopped' | 'note';
    text: string;
    node?: string;
}

export interface CoreGraphBinding {
    readonly session: CoreSession;
    /** The model the projection reads: what the engine said. */
    model(): CoreModel;
    /**
     * Add a node of any core kind, at a position or (without one) under
     * everything. Resolves to its id, or null when refused.
     */
    addKind(kind: string, position?: Position, sets?: ReadonlyMap<string, number>): Promise<string | null>;
    /**
     * Put a node of a kind on a sound wire (named by the input it leads to),
     * between its two nodes, as one edit and one undo step: the wire goes, the
     * node comes, and its sound input and output take the wire's two ends.
     * Resolves to its id, or null when refused.
     */
    insertKind(kind: string, wire: string, position?: Position): Promise<string | null>;
    /** Resolves once every asked edit has been answered and the store shows the result. */
    idle(): Promise<void>;
    /**
     * Set one input to a constant as written (`blob:<hash>:kick.wav`), as one
     * step of undo. Resolves to whether the engine took it.
     */
    setInput(nodeId: string, port: string, constant: string, label?: string): Promise<boolean>;
    /**
     * Ask for ops (patch lines, and layout lines prefixed `layout `) one at a
     * time, keeping each the engine takes, as ONE step of undo: an import.
     * Resolves to the lines it refused, with its reasons.
     */
    applyEach(lines: readonly string[], label: string): Promise<Array<{ line: string; why: string }>>;
    /** Listen to notices: refusals, failures, problems, prints, stopped plugins and their notes. */
    onNotice(listener: (notice: CoreNotice) => void): () => void;
    /** Live output values for faces. */
    readonly hub: CoreValueHub;
    /** How often and how long the store was projected again, for the cost to be measured. */
    readonly stats: { reprojects: number; reprojectMs: number; maxReprojectMs: number };
    /** Put the old store back. */
    detach(): void;
}

/**
 * Attach the graph store to a session. The session may be connected already or
 * later; the store follows its snapshots either way.
 */
export function attachCoreGraph(session: CoreSession): CoreGraphBinding {
    const store = useGraphStore;
    const model = (): CoreModel => ({ kinds: session.kinds, patch: session.patch, layout: session.layout });
    const overlay: CoreOverlay = emptyOverlay();
    const original = Object.fromEntries(REPLACED.map((key) => [key, store.getState()[key]])) as unknown as Replaced;
    const registered: Array<() => void> = [];
    const noticeListeners = new Set<(notice: CoreNotice) => void>();
    const queue: Item[] = [];
    const reserved = new Set<string>();
    let running = false;
    let batch: Batch | null = null;
    let depth = 0;
    let scheduled = false;
    let idleWaiters: Array<() => void> = [];
    /** Set by `detach`: work scheduled before it, or answered after it, stops before it touches the store or the history. */
    let detached = false;

    const notice = (n: CoreNotice) => {
        if (n.level === 'print') log.info(`print ${n.node ?? ''}: ${n.text}`);
        else log.warn(`${n.level}: ${n.text}`, n.node ? { node: n.node } : undefined);
        if (n.node && store.getState().nodes.has(n.node)) useUIFeedbackStore.getState().flashNode(n.node);
        for (const listener of noticeListeners) listener(n);
    };

    // ---- the projection -------------------------------------------------------

    const stats = { reprojects: 0, reprojectMs: 0, maxReprojectMs: 0 };
    const reproject = () => {
        scheduled = false;
        if (detached) return;
        const started = performance.now();
        const state = store.getState();
        const slice = keepUnchanged(state, projectGraph(model(), overlay));
        const changed = slice.nodes !== state.nodes || slice.connections !== state.connections || slice.rootNodeIds !== state.rootNodeIds;
        if (changed) {
            const keep = <T,>(set: Set<T>, has: (item: T) => boolean) => ([...set].every(has) ? set : new Set([...set].filter(has)));
            store.setState({
                ...slice,
                connectionsByNode: slice.connections === state.connections ? state.connectionsByNode : state._rebuildConnectionIndex(slice.connections),
                selectedNodeIds: keep(state.selectedNodeIds, (id) => slice.nodes.has(id)),
                selectedConnectionIds: keep(state.selectedConnectionIds, (id) => slice.connections.has(id)),
                version: state.version + 1,
            });
        }
        const took = performance.now() - started;
        stats.reprojects++;
        stats.reprojectMs += took;
        stats.maxReprojectMs = Math.max(stats.maxReprojectMs, took);
        if (!running && queue.length === 0) {
            const waiters = idleWaiters;
            idleWaiters = [];
            for (const done of waiters) done();
        }
    };
    const schedule = () => {
        if (scheduled || detached) return;
        scheduled = true;
        queueMicrotask(reproject);
    };

    const registerKinds = () => {
        for (const unregister of registered.splice(0)) unregister();
        for (const kind of session.kinds.values()) registered.push(registerDynamicPlugin(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)));
        // The add-node menu and the palette: one action per kind.
        registered.push(registerAll(kindActions(session.kinds.values(), (kind, ctx) => void addAndChoose(kind, ctx?.point))));
    };
    const addAndChoose = async (kind: string, position?: Position) => {
        const id = await binding.addKind(kind, position);
        // Chosen, like an add from the old menu: the visible answer to "which one is new".
        if (id && !detached) store.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
    };

    const offs = [
        attachCoreLive(session),
        attachCorePlugins(session),
        attachCoreTransport(session),
        installCoreKeys(
            session,
            () => playedNode(store.getState().selectedNodeIds, (id) => session.patch.nodes.get(id)?.kind),
            (listener) => store.subscribe((state, before) => {
                if (state.selectedNodeIds !== before.selectedNodeIds) listener();
            }),
            () => useAudioStore.getState().defaultVelocity,
        ),
        session.on('loaded', (snapshot) => {
            registerKinds();
            if (snapshot.layoutProblem) notice({ level: 'problem', text: `the layout cannot be read: ${snapshot.layoutProblem}` });
            schedule();
        }),
        session.on('op', schedule),
        session.on('layout', schedule),
        session.on('failed', (text) => notice({ level: 'failed', text, node: text.split(/[\s:']/).find((word) => session.patch.nodes.has(word)) })),
        session.on('problem', (text) => notice({ level: 'problem', text })),
        session.on('print', (node, text) => notice({ level: 'print', text, node })),
        session.on('stopped', (node, why) => notice({ level: 'stopped', text: why || 'its plugin host ended', node })),
        session.on('note', (text) => notice({ level: 'note', text })),
        session.on('status', (status: CoreStatus, detail?: string) => {
            useCoreRuntime.setState({ status, detail });
            // On screen as the status banner (CoreStatusHost); the log keeps the history.
            if (status === 'refused' || status === 'retrying') log.warn(`engine ${status}: ${detail ?? ''}`);
        }),
    ];

    // ---- edits, one at a time --------------------------------------------------

    const finishBatch = (b: Batch) => {
        if (b.open || b.pending > 0) return;
        if (batch === b) batch = null;
        if (!b.doLines.length) return;
        recordEntry(lastPerInput(b.doLines), lastPerInput(b.undoLines), 'Edit patch');
    };

    const recordEntry = (doLines: string[], undoLines: string[], label: string) => {
        const verbs: EditVerb[] = [{ domain: 'core', verb: { lines: doLines } }];
        const inverse: EditVerb[] = [{ domain: 'core', verb: { lines: undoLines } }];
        useHistoryStore.getState().record(verbs, inverse, label, 'graph');
    };

    const pump = async () => {
        if (running) return;
        running = true;
        try {
            while (queue.length) {
                const item = queue[0]!;
                item.started = true;
                const asked = item.build();
                item.lines = asked;
                const result = item.each ? await editEach(item, asked, item.each) : asked.length ? await session.edit(asked) : { ok: true, undo: [], reasons: [] };
                if (detached) return;
                // An import keeps the lines the engine took.
                const lines = item.lines ?? asked;
                queue.shift();
                for (const line of asked) {
                    const id = line.match(/^node (\S+)/)?.[1];
                    if (id) reserved.delete(id);
                }
                if (result.ok) {
                    if (item.record && item.batch) {
                        item.batch.doLines.push(...lines);
                        item.batch.undoLines = [...result.undo, ...item.batch.undoLines];
                    } else if (item.record && result.undo.length) {
                        recordEntry(lines, result.undo, item.label);
                    }
                } else {
                    const node = nodeOf(lines);
                    notice({ level: 'refused', text: result.reasons.join('; ') || 'the engine refused the edit', ...(node ? { node } : {}) });
                }
                item.after?.(result.ok);
                if (item.batch) {
                    item.batch.pending--;
                    finishBatch(item.batch);
                }
                // What was shown ahead of the engine is now either its answer or refused.
                for (const id of item.positions ?? []) if (!queue.some((q) => q.positions?.includes(id))) overlay.positions.delete(id);
                for (const ref of item.sets ?? []) if (!queue.some((q) => q.sets?.includes(ref))) overlay.sets.delete(ref);
                moveHistoryWhenRecorded();
                schedule();
            }
        } finally {
            running = false;
            schedule();
        }
    };

    /** One line at a time: what the engine takes is kept, what it refuses is said. */
    const editEach = async (item: Item, lines: string[], refused: NonNullable<Item['each']>) => {
        const applied: string[] = [];
        let undo: string[] = [];
        for (const [index, line] of lines.entries()) {
            const answer = await session.edit([line]);
            if (detached) break;
            if (answer.ok) {
                applied.push(line);
                undo = [...answer.undo, ...undo];
            } else if (answer.gone) {
                for (const rest of lines.slice(index)) refused.push({ line: rest, why: 'the connection to the engine went away' });
                break;
            } else {
                refused.push({ line, why: answer.reasons.join('; ') || 'the engine refused it' });
            }
        }
        item.lines = applied;
        item.taken?.push(...applied);
        return { ok: true, undo, reasons: [] as string[] };
    };

    const enqueue = (item: Omit<Item, 'batch'> & { batch?: Batch | null }) => {
        if (detached) {
            item.after?.(false);
            return;
        }
        const owner = item.record ? (item.batch !== undefined ? item.batch : batch) : null;
        const last = queue[queue.length - 1];
        if (item.key && last && !last.started && last.key === item.key && last.batch === owner && last.record === item.record) {
            last.build = item.build;
            last.positions = item.positions;
            last.sets = item.sets;
        } else {
            if (owner) owner.pending++;
            queue.push({ ...item, batch: owner });
        }
        schedule();
        void pump();
    };

    const refuse = (text: string, node?: string) => {
        notice({ level: 'refused', text, ...(node ? { node } : {}) });
    };

    // ---- history ---------------------------------------------------------------

    /*
     * Undo and redo wait for every edit still to be recorded. An edit is
     * recorded when the engine answers it, at the history's cursor then: an
     * undo that moved the cursor first would have that edit cut the entry it
     * undid out of the history, while its inverse still ran after the edit.
     */
    const historyActions = { undo: useHistoryStore.getState().undo, redo: useHistoryStore.getState().redo };
    const waitingMoves: Array<'undo' | 'redo'> = [];
    const recordPending = () => batch !== null || queue.some((item) => item.record);
    const moveHistoryWhenRecorded = () => {
        while (waitingMoves.length && !recordPending()) historyActions[waitingMoves.shift()!]();
    };
    const moveHistory = (move: 'undo' | 'redo') => {
        if (detached) return;
        waitingMoves.push(move);
        moveHistoryWhenRecorded();
    };
    useHistoryStore.setState({ undo: () => moveHistory('undo'), redo: () => moveHistory('redo') });

    const unregisterDriver = registerHistoryDriver((verbs) => {
        for (const item of verbs) {
            if (item.domain !== 'core') continue;
            const lines = item.verb.lines;
            enqueue({ build: () => lines, record: false, label: 'Undo' });
        }
    });

    // ---- the store's intents ---------------------------------------------------

    const showSets = (lines: string[], id: string) => {
        const refs: string[] = [];
        for (const line of lines) {
            const op = safeOp(line);
            if (op?.op === 'set' && splitRef(op.ref)[0] === id) {
                overlay.sets.set(op.ref, op.value);
                refs.push(op.ref);
            }
        }
        return refs;
    };

    // ---- copies -----------------------------------------------------------------

    let clip: CoreClip | null = null;
    let pastes = 0;
    /** Make a copy again, moved, as one edit and one undo step; the copies are chosen. */
    /**
     * Lines that place a node, preceded, when the layout holds no place yet for
     * some nodes, by a place for each of those where it is seen: the first place
     * written must not let the page lay the rest out again (`moveTo` in canvas.js).
     */
    const keepPlaces = (lines: string[]): string[] =>
        lines.some((line) => line.startsWith('layout node ')) ? [...moveLines(model(), overlay, new Map()), ...lines] : lines;

    const again = (from: CoreClip, dx: number, dy: number, label: string) => {
        let names = new Map<string, string>();
        enqueue({
            build: () => {
                const made = againLines(model(), from, dx, dy, reserved);
                names = made.names;
                return keepPlaces(made.lines);
            },
            record: true,
            label,
            after: (ok) => {
                if (ok) store.setState({ selectedNodeIds: new Set(names.values()), selectedConnectionIds: new Set() });
            },
        });
    };
    const STEP = 24;

    const moveNodes = (positions: Map<string, Position>) => {
        const wanted = new Map([...positions].map(([id, at]) => [id, { ...at }]));
        for (const [id, at] of wanted) overlay.positions.set(id, at);
        enqueue({ build: () => moveLines(model(), overlay, wanted), record: true, key: `move:${[...positions.keys()].sort().join(',')}`, positions: [...positions.keys()], label: 'Move' });
    };

    const replacement: Replaced = {
        addNode: (type: NodeType, position: Position, parentId: string | null = null, initialData: Record<string, unknown> = {}) => {
            if (parentId) {
                refuse('going inside a node is not built on the core yet');
                return '';
            }
            const picked = kindForNewNode(type, initialData);
            if ('refused' in picked) {
                refuse(OLD_TYPES_WITHOUT_KIND[type] ? `${getNodeDefinition(type).name}: ${OLD_TYPES_WITHOUT_KIND[type]}` : picked.refused);
                return '';
            }
            const { id, lines } = addNodeLines(model(), picked.kind, position, new Map(Object.entries(picked.start ?? {})), reserved);
            reserved.add(id);
            enqueue({ build: () => keepPlaces(lines), record: true, label: `Add ${getNodeDefinition(type).name}` });
            return id;
        },
        removeNode: (nodeId: string) => {
            enqueue({ build: () => deleteLines(model(), [nodeId]), record: true, label: 'Delete' });
        },
        updateNodePosition: (nodeId: string, position: Position) => moveNodes(new Map([[nodeId, position]])),
        moveNodes,
        updateNodeData: (nodeId, data, options) => {
            const asked = dataLines(model(), overlay, nodeId, data as Record<string, unknown>);
            if ('refused' in asked) {
                refuse(asked.refused, nodeId);
                return;
            }
            if (Object.keys(asked.ui).length) {
                overlay.ui.set(nodeId, { ...overlay.ui.get(nodeId), ...asked.ui });
                schedule();
            }
            if (!asked.lines.length) return;
            const sets = showSets(asked.lines, nodeId);
            const swap = asked.lines.some((line) => line.startsWith('kind '));
            // Made again when its turn comes, against the patch without what this
            // screen shows ahead of the engine, so nothing is skipped as "unchanged".
            const build = () => {
                const now = dataLines(model(), { ...overlay, sets: new Map() }, nodeId, data as Record<string, unknown>);
                return 'refused' in now ? [] : now.lines;
            };
            enqueue({
                build,
                record: options?.record !== false,
                ...(swap ? {} : { key: `set:${nodeId}:${sets.sort().join(',')}` }),
                sets,
                label: swap ? 'Change node' : 'Set value',
            });
        },
        updateNodePorts: () => refuse('ports are fixed by a kind on the core'),
        renamePort: () => refuse('ports are named by their kind on the core'),
        updateNodeType: (nodeId: string, type: NodeType) => {
            const lines = typeSwapLines(model(), nodeId, type);
            if ('refused' in lines) return refuse(lines.refused, nodeId);
            enqueue({ build: () => lines, record: true, label: 'Change node' });
        },
        setNodePluginId: () => refuse('a node is its kind on the core'),
        updateInstrumentRow: () => refuse('instrument rows are not on the core: audio.voice plays one family, audio.soundfont one preset'),
        updateKeyGain: () => refuse('per-key gains are not on the core: a voice\'s loudness is its velocity'),
        updateSamplerRow: () => refuse('sampler rows are not on the core: audio.sampler spreads eight zones by their root notes'),
        addConnection: (sourceNodeId, sourcePortId, targetNodeId, targetPortId, replacingConnectionId) => {
            const to = `${targetNodeId}.${targetPortId}`;
            const build = () => {
                // The canvas names an output by its socket id; the engine by the kind's port name.
                const lines = connectLines(model(), `${sourceNodeId}.${corePortName(sourcePortId)}`, to);
                if (replacingConnectionId && replacingConnectionId !== to && session.patch.wires.has(replacingConnectionId)) {
                    lines.unshift(`unwire ${replacingConnectionId}`);
                }
                return lines;
            };
            enqueue({ build, record: true, label: 'Connect' });
            return to;
        },
        reconnectConnection: (connectionId, sourceNodeId, sourcePortId, targetNodeId, targetPortId) => {
            return replacement.addConnection(sourceNodeId, sourcePortId, targetNodeId, targetPortId, connectionId);
        },
        removeConnection: (connectionId: string) => {
            enqueue({ build: () => (session.patch.wires.has(connectionId) ? [`unwire ${connectionId}`] : []), record: true, label: 'Disconnect' });
        },
        deleteSelected: () => {
            const state = store.getState();
            const nodes = [...state.selectedNodeIds];
            const inputs = [...state.selectedConnectionIds];
            store.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set() });
            enqueue({ build: () => deleteLines(model(), nodes, inputs), record: true, label: 'Delete' });
        },
        clearGraph: () => refuse('clearing the whole patch from here is not offered on the core: delete what is chosen'),
        loadGraph: () => refuse('the patch is the file the engine serves: an old project cannot be loaded into it'),
        copySelected: () => {
            const taken = takeCopy(model(), overlay, store.getState().selectedNodeIds);
            if (!taken) return;
            clip = taken;
            pastes = 0;
        },
        pasteClipboard: (position, sourceClipboard) => {
            if (sourceClipboard) return refuse('a copy made on the old engine cannot be pasted into a patch the core serves');
            if (!clip) return;
            // At the point asked for, by the copy's top left; else a step further each time.
            pastes++;
            const [dx, dy] = position ? [position.x - clip.corner.x, position.y - clip.corner.y] : [STEP * pastes, STEP * pastes];
            again(clip, dx, dy, 'Paste');
        },
        duplicateSelected: () => {
            const taken = takeCopy(model(), overlay, store.getState().selectedNodeIds);
            if (taken) again(taken, STEP, STEP, 'Duplicate');
        },
        beginGesture: () => {
            depth++;
            if (!batch) batch = { doLines: [], undoLines: [], pending: 0, open: true };
        },
        endGesture: () => {
            if (depth === 0) return;
            depth--;
            if (depth > 0 || !batch) return;
            const closing = batch;
            closing.open = false;
            batch = null;
            finishBatch(closing);
            moveHistoryWhenRecorded();
        },
    };
    store.setState(replacement as Partial<GraphState>);
    if (session.status === 'live') {
        registerKinds();
        schedule();
    }

    const hub = new CoreValueHub(session);
    const binding: CoreGraphBinding = {
        session,
        model,
        hub,
        stats,
        async addKind(kind, position, sets = new Map()) {
            if (!session.kinds.has(kind)) {
                refuse(`the engine does not know the kind '${kind}'`);
                return null;
            }
            const { id, lines } = addNodeLines(model(), kind, position, sets, reserved);
            reserved.add(id);
            enqueue({ build: () => keepPlaces(lines), record: true, label: `Add ${kind}` });
            await this.idle();
            // A detach lets go of everyone waiting: what they waited for is no longer this binding's to hand out.
            return !detached && session.patch.nodes.has(id) ? id : null;
        },
        async insertKind(kind, wire, position) {
            const spec = session.kinds.get(kind);
            const from = session.patch.wires.get(wire);
            const input = spec?.in.find((port) => port.flow === 'stream');
            const output = spec?.out.find((port) => port.flow === 'stream');
            if (!spec || !from || !input || !output) {
                refuse(!spec ? `the engine does not know the kind '${kind}'` : !from ? `there is no wire into ${wire}` : `${kind} has no sound input and output to put on a wire`);
                return null;
            }
            // Halfway between the wire's two nodes, unless a place was asked for.
            const [source] = splitRef(from);
            const [target] = splitRef(wire);
            const at = (id: string) => store.getState().nodes.get(id)?.position;
            const a = at(source);
            const b = at(target);
            const place = position ?? (a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + 40 } : undefined);
            const { id, lines } = addNodeLines(model(), kind, place, new Map(), reserved);
            reserved.add(id);
            enqueue({
                // The wire's source as it is when this edit is made: an insert
                // queued before it may have put a node on the wire already, and
                // this one then goes after that node, not around it.
                build: () => {
                    const now = session.patch.wires.get(wire);
                    if (!now) {
                        reserved.delete(id);
                        refuse(`there is no wire into ${wire} any more`);
                        return [];
                    }
                    return keepPlaces([...lines, `unwire ${wire}`, `wire ${now} -> ${id}.${input.name}`, `wire ${id}.${output.name} -> ${wire}`]);
                },
                record: true,
                label: `Insert ${kind}`,
            });
            await this.idle();
            return !detached && session.patch.nodes.has(id) ? id : null;
        },
        idle() {
            return new Promise((resolve) => {
                idleWaiters.push(resolve);
                schedule();
            });
        },
        setInput(nodeId, port, constant, label = 'Set input') {
            return new Promise<boolean>((resolve) => {
                enqueue({ build: () => [`set ${nodeId}.${port} ${constant}`], record: true, label, after: resolve });
            });
        },
        applyEach(lines, label) {
            const refused: Array<{ line: string; why: string }> = [];
            for (const line of lines) {
                const id = line.match(/^node (\S+)/)?.[1];
                if (id) reserved.add(id);
            }
            return new Promise((resolve) => {
                const taken: string[] = [];
                enqueue({
                    build: () => [...lines], record: true, batch: null, label, each: refused, taken,
                    after: (ok) => {
                        // Cancelled (the binding went away before or while it ran):
                        // every line neither taken nor refused was never asked for.
                        if (!ok || detached) {
                            const answered = new Set([...taken, ...refused.map((r) => r.line)]);
                            for (const line of lines) if (!answered.has(line)) refused.push({ line, why: 'not applied: the patch was let go before it was asked for' });
                        }
                        resolve(refused);
                    },
                });
            });
        },
        onNotice(listener) {
            noticeListeners.add(listener);
            return () => noticeListeners.delete(listener);
        },
        detach() {
            detached = true;
            waitingMoves.length = 0;
            useHistoryStore.setState(historyActions);
            for (const off of offs) off();
            unregisterDriver();
            for (const unregister of registered.splice(0)) unregister();
            // Whoever waits on an edit that will now never be answered hears that it did not happen.
            for (const item of queue.splice(0)) item.after?.(false);
            store.setState({
                ...(original as Partial<GraphState>),
                nodes: new Map(),
                connections: new Map(),
                connectionsByNode: new Map(),
                rootNodeIds: [],
                selectedNodeIds: new Set(),
                selectedConnectionIds: new Set(),
            });
            hub.detach();
            const waiters = idleWaiters;
            idleWaiters = [];
            for (const done of waiters) done();
            if (useCoreRuntime.getState().binding === binding) useCoreRuntime.setState({ binding: null, hub: null, status: 'idle', detail: undefined });
        },
    };
    useCoreRuntime.setState({ binding, hub, status: session.status, detail: undefined });
    return binding;
}

/**
 * Attach the store to a session on `target` and start connecting. The binding
 * is there at once, so a newer door can retarget it before the first
 * conversation got anywhere; `connected` settles when that one does.
 */
export function openCoreMode(target: CoreTarget): { binding: CoreGraphBinding; connected: Promise<void> } {
    const session = new CoreSession({ url: target.url, word: target.word });
    const binding = attachCoreGraph(session);
    if (typeof navigator !== 'undefined' && navigator.webdriver) {
        (window as unknown as { __ojCore?: CoreGraphBinding }).__ojCore = binding;
    }
    const connected = session.connect().catch((error: unknown) => {
        log.error('the core engine could not be reached', { error: error instanceof Error ? error.message : String(error) });
    });
    return { binding, connected };
}

/** Start the switch's path: connect to the engine named in the address and attach the store. */
export async function startCoreMode(target: CoreTarget): Promise<CoreGraphBinding> {
    const { binding, connected } = openCoreMode(target);
    await connected;
    return binding;
}

function safeOp(line: string) {
    try {
        return parseOp(line);
    } catch {
        return null;
    }
}

/** The node an edit is about, for a flash on refusal. */
function nodeOf(lines: readonly string[]): string | undefined {
    for (const line of lines) {
        const op = safeOp(line.replace(/^layout /, ''));
        if (!op) continue;
        if (op.op === 'set' || op.op === 'unset') return splitRef(op.ref)[0];
        if (op.op === 'wire' || op.op === 'unwire') return splitRef(op.to)[0];
        return op.id;
    }
    return undefined;
}

/**
 * A gesture asks for many `set` ops on the same few inputs. When every line of
 * it is a `set`/`unset`, only the last line per input counts: of the do lines
 * the newest value, and of the undo lines (which are newest first) the one that
 * undoes the earliest edit. Anything else is kept in full, in order.
 */
export function lastPerInput(lines: readonly string[]): string[] {
    const target = (line: string) => line.match(/^(layout )?(?:set|unset) (\S+)/);
    if (!lines.every((line) => target(line))) return [...lines];
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const line of [...lines].reverse()) {
        const m = target(line)!;
        const key = `${m[1] ?? ''}${m[2]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        kept.push(line);
    }
    return kept.reverse();
}
