/**
 * The agent's graph tools on the core, as pure functions: a tool call in, op
 * lines (or a refusal) out, against a {@link CoreModel} (what the engine said:
 * its kinds, the patch and the layout).
 *
 * On the core a node is a node of a kind, a port is the kind's port name, a
 * connection is the input it leads to (`node.input`, since an input takes one
 * wire), and an edit is a list of ops the engine takes whole or refuses whole.
 * The tool names and argument shapes stay the old ones where they still mean
 * something, so prompts and the Pi extension keep working:
 *
 * - `add_node` takes a kind id as `type` (`audio.lowpass`); an old node type
 *   with a face on the core (`speaker`, `looper`, ...) is still understood.
 *   `initialData` holds input values by input name, and `id` (new) chooses the
 *   node's id, so later calls of one batch can wire it.
 * - `update_node_data` sets inputs by name; `null` takes a constant away.
 * - `add_connection` takes port names as the kind says them; `remove_connection`
 *   takes the input a wire leads to.
 *
 * Nothing here edits anything: `coreTools.ts` asks the engine for the lines.
 * Edits inside a group are not offered to the agent here yet.
 */

import type { NodeType, Position } from '../engine/types';
import {
    applyOp,
    cloneDoc,
    formatNumber,
    parseConst,
    parseOp,
    printConst,
    quoteText,
    splitRef,
    type CoreDoc,
    type Kind,
    type KindPort,
} from '../core/protocol';
import {
    categoryOf,
    clampToPort,
    connectLines,
    corePortName,
    deleteLines,
    freeId,
    kindForNewNode,
    kindTitle,
    type CoreModel,
} from '../core/projection';
import { faceValues, ownedKeys, type FaceEntry } from '../core/faces';
import type { WorkflowPlan } from './plan';
import type { PlanError } from './planValidator';
import type { AgentToolCall } from './types';

/** The kind that makes sound reach the card: the plan's sink. */
export const SINK_KIND = 'audio.out';

/** A node id an agent may choose: a letter, then letters, digits, `_` and `-`. */
const AGENT_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** One port as the agent reads it. */
export interface CorePortInfo {
    name: string;
    direction: 'input' | 'output';
    /** `stream` (sound or another signal, every frame), `value` (a number, colour, text, ...) or `event` (triggers, notes). */
    flow: KindPort['flow'];
    /** What it carries: `audio`, `number`, `colour`, `text`, `picture`, `bytes`, `trigger`, `note`, ... */
    type: string;
    default?: KindPort['default'];
    min?: number;
    max?: number;
    unit?: string;
}

/** One kind as `list_node_types` gives it on the core. */
export interface CoreKindInfo {
    /** The kind id, what `add_node` takes as `type`. */
    type: string;
    kind: string;
    name: string;
    description: string;
    category: string;
    ports: CorePortInfo[];
    /** Always false on the core: a kind's ports are fixed by its manifest. */
    dynamicPorts: false;
    /** A plugin found on this computer, or one the patch keeps a copy of. */
    plugin?: { format: string; name: string; vendor: string; instrument: boolean; installed: boolean };
    /** A kind made of a patch (a group, or a shipped one such as `audio.sweep`). */
    patch?: true;
    /** A worker kind: runs only once the person allowed it with `oj grant`. */
    worker?: { needs: string[]; allowed: boolean };
    /** A converter the compiler puts on a wire by itself (mono to stereo, ...). */
    converter?: true;
}

/** One node as `get_graph` gives it on the core. */
export interface CoreNodeInfo {
    id: string;
    /** The node's kind, also given as `type` so a reader of the old shape finds it. */
    kind: string;
    type: string;
    name: string;
    /** The constants the patch holds for its inputs, as the patch writes them. */
    values: Record<string, string>;
    ports: CorePortInfo[];
    /** True when the engine does not know the node's kind (a plugin missing here, a kind file gone). */
    unknownKind?: true;
}

/** One wire as the read tools give it: its id is the input it leads to. */
export interface CoreConnectionInfo {
    id: string;
    sourceNodeId: string;
    sourcePortId: string;
    targetNodeId: string;
    targetPortId: string;
}

export function portInfo(port: KindPort, direction: 'input' | 'output'): CorePortInfo {
    const info: CorePortInfo = { name: port.name, direction, flow: port.flow, type: port.type };
    if (port.default !== undefined && port.default !== null) info.default = port.default;
    if (port.min !== undefined) info.min = port.min;
    if (port.max !== undefined) info.max = port.max;
    if (port.unit) info.unit = port.unit;
    return info;
}

function kindPorts(kind: Kind): CorePortInfo[] {
    return [...kind.in.map((p) => portInfo(p, 'input')), ...kind.out.map((p) => portInfo(p, 'output'))];
}

/** Every kind the engine knows, for `list_node_types`. */
export function listKinds(kinds: ReadonlyMap<string, Kind>): CoreKindInfo[] {
    return [...kinds.values()]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((kind) => {
            const info: CoreKindInfo = {
                type: kind.id,
                kind: kind.id,
                name: kindTitle(kind),
                description: kind.plugin
                    ? `${kind.plugin.name} by ${kind.plugin.vendor} (a ${kind.plugin.format} plugin${kind.plugin.installed ? '' : ', not installed on this computer'})`
                    : kind.patch
                      ? 'a kind made of a patch'
                      : 'a core kind',
                category: categoryOf(kind),
                ports: kindPorts(kind),
                dynamicPorts: false,
            };
            if (kind.plugin) {
                const { format, name, vendor, instrument, installed } = kind.plugin;
                info.plugin = { format, name, vendor, instrument, installed };
            }
            if (kind.patch) info.patch = true;
            if (kind.worker) info.worker = { needs: kind.needs ?? [], allowed: kind.allowed === true };
            if (kind.converts) info.converter = true;
            return info;
        });
}

/** A node as the read tools give it. */
export function nodeInfo(model: CoreModel, id: string): CoreNodeInfo | null {
    const node = model.patch.nodes.get(id);
    if (!node) return null;
    const kind = model.kinds.get(node.kind);
    const info: CoreNodeInfo = {
        id,
        kind: node.kind,
        type: node.kind,
        name: kind ? kindTitle(kind) : node.kind,
        values: Object.fromEntries(node.sets),
        ports: kind ? kindPorts(kind) : [],
    };
    if (!kind) info.unknownKind = true;
    return info;
}

export function connectionInfo(to: string, from: string): CoreConnectionInfo {
    const [sourceNodeId, sourcePortId] = splitRef(from);
    const [targetNodeId, targetPortId] = splitRef(to);
    return { id: to, sourceNodeId, sourcePortId, targetNodeId, targetPortId };
}

/** The patch as the core sees it, for `get_graph` and a batch's post-state. */
export function graphOf(model: CoreModel): { engine: 'core'; nodes: CoreNodeInfo[]; connections: CoreConnectionInfo[] } {
    return {
        engine: 'core',
        nodes: [...model.patch.nodes.keys()].map((id) => nodeInfo(model, id)!),
        connections: [...model.patch.wires].map(([to, from]) => connectionInfo(to, from)),
    };
}

/** The nodes of a kind (or of the kinds an old node type stands for on the core). */
export function findNodes(model: CoreModel, type: string | undefined): CoreNodeInfo[] {
    const wanted = type ? kindsFor(model.kinds, type) : null;
    return [...model.patch.nodes]
        .filter(([, node]) => !wanted || wanted.has(node.kind))
        .map(([id]) => nodeInfo(model, id)!);
}

/** The kinds a name stands for: itself when it is a kind, else the kind an old type makes. */
function kindsFor(kinds: ReadonlyMap<string, Kind>, type: string): Set<string> {
    if (kinds.has(type)) return new Set([type]);
    const old = oldTypeKind(type, {});
    return new Set(old ? [old.kind] : [type]);
}

/** The kind an old node type makes on the core, or null when it has none. */
function oldTypeKind(type: string, initialData: Record<string, unknown>): FaceEntry | null {
    try {
        const picked = kindForNewNode(type as NodeType, initialData);
        return 'refused' in picked ? null : picked;
    } catch {
        // Not an old node type either.
        return null;
    }
}

// ---- building edits -------------------------------------------------------------

/**
 * What a batch has built so far: the patch and layout as they will be once its
 * lines are taken, and the names it claimed. Later calls of the batch see the
 * nodes earlier ones added.
 */
export interface Draft {
    kinds: ReadonlyMap<string, Kind>;
    patch: CoreDoc;
    layout: CoreDoc;
    claimed: Set<string>;
    lines: string[];
}

export function draftOf(model: CoreModel, claimed: ReadonlySet<string> = new Set()): Draft {
    return { kinds: model.kinds, patch: cloneDoc(model.patch), layout: cloneDoc(model.layout), claimed: new Set(claimed), lines: [] };
}

const modelOf = (draft: Draft): CoreModel => ({ kinds: draft.kinds, patch: draft.patch, layout: draft.layout });

/** Take lines into the draft, as the engine will. */
function take(draft: Draft, lines: readonly string[]): void {
    for (const line of lines) {
        const layout = line.startsWith('layout ');
        const op = parseOp(layout ? line.slice('layout '.length) : line);
        if (op) applyOp(layout ? draft.layout : draft.patch, op);
        draft.lines.push(line);
    }
}

/** What one call added to a draft. */
export interface Built {
    summary: string;
    /** The id of a node it added. */
    nodeId?: string;
}

type Outcome = Built | { refused: string };

/** The constant for an input from a value an agent gave, or why it cannot be. */
export function constantFor(port: KindPort, value: unknown, node: string): string | { refused: string } {
    const where = `${node}.${port.name}`;
    if (port.flow === 'event') return { refused: `${where} is an event input: it takes a wire, or a trigger fired by a person, not a value` };
    if (port.flow === 'stream') return { refused: `${where} is a stream input: wire a stream into it` };
    switch (port.type) {
        case 'number': {
            const n = typeof value === 'boolean' ? (value ? 1 : 0) : typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
            if (typeof n !== 'number' || !Number.isFinite(n)) return { refused: `${where} takes a number, not ${JSON.stringify(value)}` };
            if ((port.min !== undefined && n < port.min) || (port.max !== undefined && n > port.max)) {
                return { refused: `${where} takes ${port.min ?? '-inf'} to ${port.max ?? 'inf'}${port.unit ? ` ${port.unit}` : ''}, not ${n}` };
            }
            return formatNumber(n);
        }
        case 'text':
            return typeof value === 'string' ? quoteText(value) : { refused: `${where} takes a text, not ${JSON.stringify(value)}` };
        case 'colour': {
            const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').map(Number) : null;
            if (!parts || (parts.length !== 3 && parts.length !== 4) || !parts.every((p) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1)) {
                return { refused: `${where} takes a colour as [red, green, blue] or [red, green, blue, alpha], each 0 to 1` };
            }
            return printConst({ type: 'colour', value: [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1] as [number, number, number, number] });
        }
        case 'bytes': {
            // Bytes are never written by hand: only a blob the project holds already, by its name.
            if (typeof value === 'string') {
                try {
                    const parsed = parseConst(value);
                    if (parsed.type === 'blob') return value;
                } catch {
                    // Said below.
                }
            }
            return { refused: `${where} takes stored bytes as blob:<hash>:<name>, as get_graph shows one the project holds; bytes are not written by hand` };
        }
        default:
            return { refused: `${where} holds a ${port.type}: it is wired, not written` };
    }
}

function inputList(kind: Kind): string {
    return kind.in.map((p) => p.name).join(', ') || 'none';
}

function outputList(kind: Kind): string {
    return kind.out.map((p) => p.name).join(', ') || 'none';
}

function isPosition(value: unknown): value is Position {
    const p = value as Position | undefined;
    return typeof p?.x === 'number' && typeof p?.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** `add_node` on the core. */
export function addNode(draft: Draft, args: { type?: unknown; kind?: unknown; id?: unknown; position?: unknown; parentId?: unknown; initialData?: unknown }): Outcome {
    if (args.parentId !== undefined && args.parentId !== null) return { refused: 'add_node: nodes are added at the top of the patch here; going inside a group is not offered to the agent on the core yet' };
    const asked = typeof args.kind === 'string' ? args.kind : typeof args.type === 'string' ? args.type : '';
    if (!asked) return { refused: 'add_node needs `type`: a kind id from list_node_types, such as audio.lowpass' };
    const data = (args.initialData && typeof args.initialData === 'object' ? args.initialData : {}) as Record<string, unknown>;
    let kindId = asked;
    let face: FaceEntry | null = null;
    if (!draft.kinds.has(asked)) {
        face = oldTypeKind(asked, data);
        if (!face || !draft.kinds.has(face.kind)) return { refused: `add_node: the engine knows no kind '${asked}'; list_node_types lists the kinds` };
        kindId = face.kind;
    }
    const kind = draft.kinds.get(kindId)!;
    let id: string;
    if (args.id !== undefined) {
        if (typeof args.id !== 'string' || !AGENT_ID.test(args.id)) return { refused: `add_node: an id is a letter then letters, digits, _ and -, at most 64 (not ${JSON.stringify(args.id)})` };
        if (draft.patch.nodes.has(args.id) || draft.layout.nodes.has(args.id) || draft.claimed.has(args.id)) return { refused: `add_node: there is a node '${args.id}' already` };
        id = args.id;
    } else {
        id = freeId(modelOf(draft), kindId, draft.claimed);
    }
    const words = new Map<string, string>();
    // An old type's face fields become the inputs its face binds (clamped, as
    // the face does); the rest of `initialData` are inputs by name.
    const values = face ? faceValues(face, { ...faceDefaults(face), ...data }) : new Map<string, number>();
    for (const [port, value] of [...Object.entries(face?.start ?? {}), ...values]) words.set(port, formatNumber(clampToPort(kind, port, value)));
    for (const [port, text] of Object.entries(face?.startTexts ?? {})) words.set(port, quoteText(text));
    const owned = face ? ownedKeys(face) : new Set<string>();
    for (const [key, value] of Object.entries(data)) {
        const port = kind.in.find((p) => p.name === key);
        if (!port) {
            if (owned.has(key)) continue;
            return { refused: `add_node: ${kindId} has no input '${key}' (it has: ${inputList(kind)})` };
        }
        const constant = constantFor(port, value, id);
        if (typeof constant !== 'string') return { refused: `add_node: ${constant.refused}` };
        words.set(key, constant);
    }
    const lines = [[`node ${id} ${kindId}`, ...[...words].map(([port, constant]) => `${port}=${constant}`)].join(' ')];
    if (args.position !== undefined) {
        if (!isPosition(args.position)) return { refused: 'add_node: a position is { x, y } in canvas units' };
        lines.push(`layout node ${id} place x=${Math.round(args.position.x)} y=${Math.round(args.position.y)}`);
    }
    take(draft, lines);
    draft.claimed.add(id);
    return { summary: `Added ${id} (${kindId}).`, nodeId: id };
}

function faceDefaults(face: FaceEntry): Record<string, unknown> {
    return face.fixed ? { ...face.fixed } : {};
}

/** `remove_node` on the core: the node, its wires and its place. */
export function removeNode(draft: Draft, args: { nodeId?: unknown }): Outcome {
    const id = typeof args.nodeId === 'string' ? args.nodeId : '';
    if (!draft.patch.nodes.has(id)) return { refused: `remove_node: there is no node '${id}'` };
    take(draft, deleteLines(modelOf(draft), [id]));
    return { summary: `Removed ${id}.` };
}

/** `update_node_data` on the core: inputs set by name; `null` takes a constant away. */
export function updateNode(draft: Draft, args: { nodeId?: unknown; data?: unknown }): Outcome {
    const id = typeof args.nodeId === 'string' ? args.nodeId : '';
    const node = draft.patch.nodes.get(id);
    if (!node) return { refused: `update_node_data: there is no node '${id}'` };
    const kind = draft.kinds.get(node.kind);
    if (!kind) return { refused: `update_node_data: the engine does not know ${id}'s kind '${node.kind}'` };
    const data = (args.data && typeof args.data === 'object' ? args.data : null) as Record<string, unknown> | null;
    if (!data || !Object.keys(data).length) return { refused: 'update_node_data needs `data`: input names and their values' };
    const lines: string[] = [];
    for (const [key, value] of Object.entries(data)) {
        const port = kind.in.find((p) => p.name === key);
        if (!port) return { refused: `update_node_data: ${node.kind} has no input '${key}' (it has: ${inputList(kind)})` };
        if (value === null) {
            if (node.sets.has(key)) lines.push(`unset ${id}.${key}`);
            continue;
        }
        const constant = constantFor(port, value, id);
        if (typeof constant !== 'string') return { refused: `update_node_data: ${constant.refused}` };
        if (node.sets.get(key) !== constant) lines.push(`set ${id}.${key} ${constant}`);
    }
    take(draft, lines);
    return { summary: lines.length ? `Set ${Object.keys(data).map((k) => `${id}.${k}`).join(', ')}.` : `${id} holds those values already.` };
}

/** A port of a kind by the name an agent said: the kind's own, or the canvas's spelling of it. */
function portNamed(ports: readonly KindPort[], said: string): KindPort | undefined {
    const name = corePortName(said);
    return ports.find((p) => p.name === name) ?? ports.find((p) => p.name.toLowerCase() === name.toLowerCase());
}

/** `add_connection` on the core: an output into an input, in place of what was wired there. */
export function addConnection(draft: Draft, args: { sourceNodeId?: unknown; sourcePortId?: unknown; targetNodeId?: unknown; targetPortId?: unknown }): Outcome {
    const [source, sourcePort, target, targetPort] = [args.sourceNodeId, args.sourcePortId, args.targetNodeId, args.targetPortId].map((v) => (typeof v === 'string' ? v : ''));
    const from = draft.patch.nodes.get(source!);
    const to = draft.patch.nodes.get(target!);
    if (!from) return { refused: `add_connection: there is no node '${source}'` };
    if (!to) return { refused: `add_connection: there is no node '${target}'` };
    const fromKind = draft.kinds.get(from.kind);
    const toKind = draft.kinds.get(to.kind);
    if (!fromKind || !toKind) return { refused: `add_connection: the engine does not know the kind of ${fromKind ? target : source}` };
    const output = portNamed(fromKind.out, sourcePort!);
    if (!output) {
        const isInput = portNamed(fromKind.in, sourcePort!);
        return { refused: `add_connection: ${source} (${from.kind}) has no output '${sourcePort}'${isInput ? `: '${isInput.name}' is an input` : ''} (outputs: ${outputList(fromKind)})` };
    }
    const input = portNamed(toKind.in, targetPort!);
    if (!input) {
        const isOutput = portNamed(toKind.out, targetPort!);
        return { refused: `add_connection: ${target} (${to.kind}) has no input '${targetPort}'${isOutput ? `: '${isOutput.name}' is an output` : ''} (inputs: ${inputList(toKind)})` };
    }
    if (output.flow !== input.flow || output.type !== input.type) {
        return { refused: `add_connection: ${source}.${output.name} gives a ${output.flow} ${output.type} and ${target}.${input.name} takes a ${input.flow} ${input.type}: put a converter kind between them` };
    }
    const ref = `${target}.${input.name}`;
    const was = draft.patch.wires.get(ref);
    take(draft, connectLines(modelOf(draft), `${source}.${output.name}`, ref));
    return { summary: `Wired ${source}.${output.name} -> ${ref}${was ? ` (in place of ${was})` : ''}.` };
}

/** `remove_connection` on the core: the wire into an input, named by that input (`node.input`). */
export function removeConnection(draft: Draft, args: { connectionId?: unknown }): Outcome {
    const id = typeof args.connectionId === 'string' ? args.connectionId : '';
    if (!draft.patch.wires.has(id)) return { refused: `remove_connection: no wire leads into '${id}' (a connection's id is the input it leads to, as get_graph shows)` };
    take(draft, [`unwire ${id}`]);
    return { summary: `Unwired ${id}.` };
}

/** The mutation tools a batch may hold on the core. */
export const CORE_EDIT_TOOLS = new Set(['add_node', 'remove_node', 'update_node_data', 'add_connection', 'remove_connection']);

/** One call of a batch, built into the draft. */
export function buildCall(draft: Draft, call: AgentToolCall): Outcome {
    const args = (call.args ?? {}) as Record<string, unknown>;
    switch (call.name) {
        case 'add_node':
            return addNode(draft, args);
        case 'remove_node':
            return removeNode(draft, args);
        case 'update_node_data':
            return updateNode(draft, args);
        case 'add_connection':
            return addConnection(draft, args);
        case 'remove_connection':
            return removeConnection(draft, args);
        default:
            return { refused: `${call.name} cannot be part of a batch: a batch holds add_node, remove_node, update_node_data, add_connection and remove_connection` };
    }
}

/** What a batch built: each call's outcome, and the lines when every call could be built. */
export interface BuiltBatch {
    status: Array<{ index: number; name: string; ok: boolean; summary: string }>;
    lines: string[] | null;
    nodeIds: string[];
}

/** Build every call into one draft; the first that cannot be built stops the batch, and nothing is asked for. */
export function buildBatch(model: CoreModel, claimed: ReadonlySet<string>, calls: readonly AgentToolCall[]): BuiltBatch {
    const draft = draftOf(model, claimed);
    const status: BuiltBatch['status'] = [];
    const nodeIds: string[] = [];
    for (const [index, call] of calls.entries()) {
        const outcome = buildCall(draft, call);
        if ('refused' in outcome) {
            status.push({ index, name: call.name, ok: false, summary: outcome.refused });
            return { status, lines: null, nodeIds };
        }
        status.push({ index, name: call.name, ok: true, summary: outcome.summary });
        if (outcome.nodeId) nodeIds.push(outcome.nodeId);
    }
    return { status, lines: draft.lines, nodeIds };
}

// ---- plans ------------------------------------------------------------------------

/** The kind a plan's node makes: a kind id, or an old type resolved with its params (as `add_node` resolves it). */
function planKind(kinds: ReadonlyMap<string, Kind>, node: { type: string; params?: Record<string, unknown> }): { kind: Kind | undefined; face: FaceEntry | null } {
    if (kinds.has(node.type)) return { kind: kinds.get(node.type), face: null };
    const face = oldTypeKind(node.type, node.params ?? {});
    return { kind: face ? kinds.get(face.kind) : undefined, face };
}

/**
 * The id each node of a plan gets: its `ref` when that is free and a fit id,
 * else a free one. `claimed` are names edits on their way hold already.
 */
function planIds(model: CoreModel, plan: WorkflowPlan, claimed: ReadonlySet<string> = new Set()): Map<string, string> {
    const ids = new Map<string, string>();
    const taken = new Set(claimed);
    for (const node of plan.nodes ?? []) {
        const free = AGENT_ID.test(node.ref) && !model.patch.nodes.has(node.ref) && !model.layout.nodes.has(node.ref) && !taken.has(node.ref);
        const kind = planKind(model.kinds, node).kind?.id ?? node.type;
        const id = free ? node.ref : freeId(model, kind, new Set([...taken, ...(plan.nodes ?? []).map((n) => n.ref)]));
        taken.add(id);
        ids.set(node.ref, id);
    }
    return ids;
}

/**
 * A plan's calls: each node added under its `ref` as its id when that is free
 * and a fit id (else a free one), its `params` as its inputs, then each wire.
 * A wire's `ref` may also name a node that is in the patch already.
 */
export function planCalls(model: CoreModel, plan: WorkflowPlan, claimed: ReadonlySet<string> = new Set()): { calls: AgentToolCall[]; ids: Record<string, string> } {
    const ids = planIds(model, plan, claimed);
    const calls: AgentToolCall[] = [];
    for (const node of plan.nodes ?? []) {
        const id = ids.get(node.ref)!;
        calls.push({
            name: 'add_node',
            args: { type: node.type as NodeType, id, ...(node.position ? { position: node.position } : {}), ...(node.params ? { initialData: { ...node.params } } : {}) } as never,
        });
    }
    for (const wire of plan.wires ?? []) {
        calls.push({
            name: 'add_connection',
            args: {
                sourceNodeId: ids.get(wire.from.ref) ?? wire.from.ref,
                sourcePortId: wire.from.port,
                targetNodeId: ids.get(wire.to.ref) ?? wire.to.ref,
                targetPortId: wire.to.port,
            },
        });
    }
    return { calls, ids: Object.fromEntries(ids) };
}

/**
 * Check a plan against the kinds the engine knows, by the rules its compiler
 * enforces: kinds and ports that exist, outputs into inputs, one flow and type
 * on each wire, one wire into an input, values inside their ranges, no
 * feedback loop, and sound that reaches an `audio.out`. A plan may wire to
 * nodes that are in the patch already, by their ids. The engine's own answer
 * when the plan is emitted stays the last word.
 */
export function validateCorePlan(model: CoreModel, plan: WorkflowPlan): PlanError[] {
    const errors: PlanError[] = [];
    const nodes = plan.nodes ?? [];
    const wires = plan.wires ?? [];
    const kindOfRef = new Map<string, Kind | undefined>();
    for (const node of nodes) {
        const { kind, face } = planKind(model.kinds, node);
        kindOfRef.set(node.ref, kind);
        if (!kind) {
            errors.push({ code: 'UNKNOWN_TYPE', ref: node.ref, message: `node "${node.ref}" has kind "${node.type}", which the engine does not know; list_node_types lists the kinds` });
            continue;
        }
        // An old type's own fields (`effectType`) choose its kind, as in add_node: they are not inputs.
        const owned = face ? ownedKeys(face) : new Set<string>();
        for (const [name, value] of Object.entries(node.params ?? {})) {
            const port = kind.in.find((p) => p.name === name);
            if (!port) {
                if (owned.has(name)) continue;
                errors.push({ code: 'UNKNOWN_PORT', ref: node.ref, message: `node "${node.ref}" (${kind.id}) has no input "${name}" — inputs: ${inputList(kind)}` });
                continue;
            }
            const constant = constantFor(port, value, node.ref);
            if (typeof constant !== 'string') errors.push({ code: 'OUT_OF_RANGE', ref: node.ref, message: constant.refused });
        }
    }
    const planned = new Set(nodes.map((n) => n.ref));
    // The ids the nodes will have: a ref that names a node of the patch is
    // given another id, and the patch's own wires stay that node's.
    const ids = planIds(model, plan);
    const idOf = (ref: string) => ids.get(ref) ?? ref;
    const kindOfId = new Map(nodes.map((n) => [idOf(n.ref), kindOfRef.get(n.ref)]));
    const kindOf = (ref: string): Kind | undefined => (planned.has(ref) ? kindOfRef.get(ref) : model.kinds.get(model.patch.nodes.get(ref)?.kind ?? ''));
    const known = (ref: string) => planned.has(ref) || model.patch.nodes.has(ref);
    const edges: Array<[string, string]> = [];
    const taken = new Map<string, string>();
    for (const wire of wires) {
        const ends = [wire.from, wire.to] as const;
        let broken = false;
        for (const end of ends) {
            if (!known(end.ref)) {
                errors.push({ code: 'WIRE_REF', ref: end.ref, message: `a wire names "${end.ref}", which is neither a node of the plan nor a node of the patch` });
                broken = true;
            }
        }
        if (broken) continue;
        const fromKind = kindOf(wire.from.ref);
        const toKind = kindOf(wire.to.ref);
        if (!fromKind || !toKind) continue;
        const output = portNamed(fromKind.out, wire.from.port);
        const input = portNamed(toKind.in, wire.to.port);
        if (!output) {
            const wrong = portNamed(fromKind.in, wire.from.port);
            errors.push(wrong
                ? { code: 'BAD_DIRECTION', ref: wire.from.ref, message: `"${wire.from.ref}.${wrong.name}" is an input, so a wire cannot start there — outputs: ${outputList(fromKind)}` }
                : { code: 'UNKNOWN_PORT', ref: wire.from.ref, message: `"${wire.from.ref}" (${fromKind.id}) has no output "${wire.from.port}" — outputs: ${outputList(fromKind)}` });
        }
        if (!input) {
            const wrong = portNamed(toKind.out, wire.to.port);
            errors.push(wrong
                ? { code: 'BAD_DIRECTION', ref: wire.to.ref, message: `"${wire.to.ref}.${wrong.name}" is an output, so a wire cannot end there — inputs: ${inputList(toKind)}` }
                : { code: 'UNKNOWN_PORT', ref: wire.to.ref, message: `"${wire.to.ref}" (${toKind.id}) has no input "${wire.to.port}" — inputs: ${inputList(toKind)}` });
        }
        if (!output || !input) continue;
        if (output.flow !== input.flow || output.type !== input.type) {
            errors.push({ code: 'CANT_CONNECT', ref: wire.to.ref, message: `${wire.from.ref}.${output.name} gives a ${output.flow} ${output.type} and ${wire.to.ref}.${input.name} takes a ${input.flow} ${input.type}: put a converter kind between them` });
            continue;
        }
        const ref = `${idOf(wire.to.ref)}.${input.name}`;
        if (taken.has(ref)) {
            errors.push({ code: 'INPUT_TAKEN', ref: wire.to.ref, message: `${wire.to.ref}.${input.name} is wired twice in the plan (from ${taken.get(ref)} and ${wire.from.ref}.${output.name}): an input takes one wire, so add a mix node` });
            continue;
        }
        taken.set(ref, `${wire.from.ref}.${output.name}`);
        edges.push([idOf(wire.from.ref), idOf(wire.to.ref)]);
    }
    // The patch's own wires count too, except into inputs the plan wires anew.
    for (const [to, from] of model.patch.wires) {
        if (taken.has(to)) continue;
        edges.push([splitRef(from)[0], splitRef(to)[0]]);
    }
    if (hasLoop(edges)) {
        errors.push({ code: 'CYCLE', message: 'the plan makes a feedback loop, and the core allows none: break the loop' });
    }
    const kindOfAt = (id: string) => (kindOfId.has(id) ? kindOfId.get(id) : model.kinds.get(model.patch.nodes.get(id)?.kind ?? ''));
    if (nodes.length > 0 && !reachesSink(nodes.map((n) => idOf(n.ref)), edges, (id) => kindOfAt(id)?.id === SINK_KIND)) {
        errors.push({ code: 'NO_SOUND', message: `the plan makes no sound: no node of it reaches an ${SINK_KIND} — add one (or wire into the one the patch has) and wire the sound into it` });
    }
    return errors;
}

function hasLoop(edges: ReadonlyArray<[string, string]>): boolean {
    const next = new Map<string, string[]>();
    for (const [a, b] of edges) next.set(a, [...(next.get(a) ?? []), b]);
    const state = new Map<string, 1 | 2>();
    const visit = (at: string): boolean => {
        state.set(at, 1);
        for (const to of next.get(at) ?? []) {
            const s = state.get(to);
            if (s === 1) return true;
            if (s === undefined && visit(to)) return true;
        }
        state.set(at, 2);
        return false;
    };
    return [...next.keys()].some((at) => state.get(at) === undefined && visit(at));
}

function reachesSink(starts: readonly string[], edges: ReadonlyArray<[string, string]>, isSink: (ref: string) => boolean): boolean {
    const next = new Map<string, string[]>();
    for (const [a, b] of edges) next.set(a, [...(next.get(a) ?? []), b]);
    const seen = new Set<string>();
    const stack = [...starts];
    while (stack.length) {
        const at = stack.pop()!;
        if (isSink(at)) return true;
        if (seen.has(at)) continue;
        seen.add(at);
        stack.push(...(next.get(at) ?? []));
    }
    return false;
}
