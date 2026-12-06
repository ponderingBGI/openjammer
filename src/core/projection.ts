/**
 * The core patch and its layout, projected onto the shape `graphStore` exposes,
 * and the store's user intents turned back into core ops.
 *
 * Pure functions only: a {@link CoreModel} (what the engine said) plus a
 * {@link CoreOverlay} (what this screen holds that the files do not) in, a
 * `{ nodes, connections, rootNodeIds }` slice or op lines out. `coreGraph.ts`
 * wires them to the store and the session.
 *
 * Shape decisions, each where the old store and the core disagree:
 * - a node's id IS its core id, and a port's id IS the kind's port name;
 * - a connection's id IS the input it leads to (`node.port`): the core allows
 *   one wire per input, so that is the wire's identity;
 * - a face's `data` is DERIVED from the node's constants through the face table,
 *   and any field the table does not own lives only in the overlay (`ui`);
 * - every projected node sits at the root: going inside a kind made of a patch
 *   is not built, so `parentId` is always null.
 */

import { LIVE_FACES } from './liveFaces';
import type { Connection, ConnectionType, GraphNode, NodeCategory, NodeDefinition, NodeType, PortDefinition, Position } from '../engine/types';
import type { ParamDecl } from '../engine/manifest';
import { AI_MANIFEST_PARAMS_KEY } from '../engine/dynamicRegistry';
import { getNodeDefinition } from '../engine/registry';
import { faceData, faceForKind, faceValues, facesForType, kindForFaceData, OLD_TYPES_AS_LIVE_KIND, ownedKeys, type FaceEntry } from './faces';
import { formatNumber, parseConst, printConst, quoteText, splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';

/** The open id prefix a generic face is registered under in the dynamic registry. */
export const CORE_PLUGIN_PREFIX = 'core:';

/** The `data` key every projected node carries: the kind it runs. */
export const CORE_KIND_KEY = 'coreKind';

/**
 * The `data` key that says which inputs a wire feeds: `{ input: 'node.output' }`.
 * A driven input holds what the wire brings, not its constant, so a face shows
 * it as driven and offers no control for it.
 */
export const CORE_DRIVEN_KEY = 'coreDriven';

/** Which inputs a wire feeds, and from where, for every node at once: one pass over the wires. */
export function drivenByNode(model: CoreModel): Map<string, Record<string, string>> {
    const all = new Map<string, Record<string, string>>();
    for (const [to, from] of model.patch.wires) {
        const [node, port] = splitRef(to);
        let driven = all.get(node);
        if (!driven) all.set(node, (driven = {}));
        driven[port] = from;
    }
    return all;
}

/** Which of a node's inputs a wire feeds, and from where. */
export function drivenInputs(model: CoreModel, id: string): Record<string, string> {
    return drivenByNode(model).get(id) ?? {};
}

/** Whether a face edits an input as text or as a colour (the generic face's rows). */
export const isTextInput = (port: KindPort) => port.flow === 'value' && port.type === 'text';
export const isColourInput = (port: KindPort) => port.flow === 'value' && port.type === 'colour';
/** A `bytes` input: it holds a `blob:<hash>[:name]` constant, or nothing. */
export const isBytesInput = (port: KindPort) => port.flow === 'value' && port.type === 'bytes';

/** The colour an input holds: its constant, or the kind's default. */
export function colourOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: KindPort): [number, number, number, number] {
    const written = constantOf(model, overlay, id, port.name);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'colour') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    return Array.isArray(port.default) && port.default.length === 4 ? [...port.default] as [number, number, number, number] : [0, 0, 0, 1];
}

/** The text an input holds: its constant, or the kind's default. */
export function textOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: KindPort): string {
    const written = constantOf(model, overlay, id, port.name);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'text') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    return typeof port.default === 'string' ? port.default : '';
}

/** What the engine said: the kinds, the patch and the layout. */
export interface CoreModel {
    kinds: ReadonlyMap<string, Kind>;
    patch: CoreDoc;
    layout: CoreDoc;
}

/** What this screen holds that the files do not. */
export interface CoreOverlay {
    /** Positions being dragged, shown before the engine has echoed them. */
    positions: Map<string, Position>;
    /** Constants being turned (`node.port` -> written value), shown before the echo. */
    sets: Map<string, string>;
    /** Face fields with no input on the kind (a speaker's volume, a pinned param). Never written. */
    ui: Map<string, Record<string, unknown>>;
    /** Places the page chose for nodes the layout has none for, kept stable like the canvas does. */
    auto: Map<string, Position>;
}

/** The store slice a projection produces. */
export interface GraphSlice {
    nodes: Map<string, GraphNode>;
    connections: Map<string, Connection>;
    rootNodeIds: string[];
}

export function emptyOverlay(): CoreOverlay {
    return { positions: new Map(), sets: new Map(), ui: new Map(), auto: new Map() };
}

/** Sound is `audio`; numbers, events and every other value are `control`. */
export function connectionTypeOf(port: KindPort | undefined): ConnectionType {
    if (!port) return 'universal';
    return port.flow === 'stream' ? 'audio' : 'control';
}

const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** Whether an input holds a number a face can turn. */
export function isNumberInput(port: KindPort): boolean {
    return port.flow === 'value' && port.type === 'number';
}

/** The ports of a node. A node whose kind is unknown gets the ports its wires name. */
export function portsOf(model: CoreModel, id: string): PortDefinition[] {
    const node = model.patch.nodes.get(id);
    const kind = node ? model.kinds.get(node.kind) : undefined;
    if (kind) {
        return [
            ...kind.in.map((port): PortDefinition => ({ id: port.name, name: title(port.name), type: connectionTypeOf(port), direction: 'input' })),
            ...kind.out.map((port): PortDefinition => ({ id: port.name, name: title(port.name), type: connectionTypeOf(port), direction: 'output' })),
        ];
    }
    const ins = new Set<string>();
    const outs = new Set<string>();
    for (const [to, from] of model.patch.wires) {
        if (splitRef(to)[0] === id) ins.add(splitRef(to)[1]);
        if (splitRef(from)[0] === id) outs.add(splitRef(from)[1]);
    }
    return [
        ...[...ins].map((name): PortDefinition => ({ id: name, name: title(name), type: 'universal', direction: 'input' })),
        ...[...outs].map((name): PortDefinition => ({ id: name, name: title(name), type: 'universal', direction: 'output' })),
    ];
}

/** The constant text an input holds now: the overlay's, then the patch's. */
export function constantOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: string): string | undefined {
    return overlay?.sets.get(`${id}.${port}`) ?? model.patch.nodes.get(id)?.sets.get(port);
}

/** The number an input holds: its constant, or the kind's default. */
export function numberOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: string): number {
    const written = constantOf(model, overlay, id, port);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'number') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    const node = model.patch.nodes.get(id);
    const spec = node ? model.kinds.get(node.kind)?.in.find((p) => p.name === port) : undefined;
    return typeof spec?.default === 'number' ? spec.default : 0;
}

/** A range for a number input with none in its manifest. */
const OPEN_RANGE = 20_000;

/** The params a generic face shows for a kind: its number inputs. */
export function kindParams(kind: Kind): ParamDecl[] {
    return kind.in.filter(isNumberInput).map((port, index): ParamDecl => {
        const fallback = typeof port.default === 'number' ? port.default : 0;
        const min = port.min ?? (port.max !== undefined ? Math.min(port.max - OPEN_RANGE, fallback) : -OPEN_RANGE);
        const max = port.max ?? Math.max(OPEN_RANGE, fallback, min + 1);
        // `valueText` is a plugin's own fixed text, not a format: units are not shown yet.
        return { id: index, name: port.name, min, max, default: Math.min(max, Math.max(min, fallback)) };
    });
}

/** A category for a kind, by what it does with sound. */
export function categoryOf(kind: Kind | undefined): NodeCategory {
    if (!kind) return 'utility';
    if (kind.id === 'audio.out') return 'output';
    const streamIn = kind.in.some((p) => p.flow === 'stream');
    const streamOut = kind.out.some((p) => p.flow === 'stream');
    if (kind.converts) return 'routing';
    if (streamIn && streamOut) return 'effects';
    if (streamOut) return 'instruments';
    return 'utility';
}

/** A short name a person reads: `audio.filter` -> `Filter`. */
export function kindLabel(kind: string): string {
    const last = kind.split('.').pop() ?? kind;
    return title(last);
}

/** The definition a generic face is registered with: `AutoParamPanel` over the kind's number inputs. */
export function genericDefinition(kind: Kind): NodeDefinition {
    const params = kindParams(kind);
    return {
        type: 'effect',
        category: categoryOf(kind),
        name: kindLabel(kind.id),
        description: `${kind.id} (a core kind)`,
        ui: 'auto',
        defaultPorts: [],
        defaultData: { [AI_MANIFEST_PARAMS_KEY]: params },
        dimensions: { width: 200, height: genericHeight(kind) },
        canEnter: false,
    };
}

/** The height of the live outputs list under a face (`CoreOutputs`). */
function outputsHeight(kind: Kind | undefined): number {
    const shown = kind?.out.filter((port) => port.flow === 'value').length ?? 0;
    return shown ? 14 + 22 * shown : 0;
}

/**
 * About how tall the generic face draws a kind: the header, a row per port,
 * three dials a row, the outputs, the padding. Only the page's own layout uses
 * it (`settle`), to keep cards it places from covering each other.
 */
function genericHeight(kind: Kind): number {
    const dials = kind.in.filter(isNumberInput).length;
    const rows = kind.in.filter((port) => isTextInput(port) || isColourInput(port)).length;
    return 40 + 32 * Math.max(1, kind.in.length, kind.out.length) + 95 * Math.ceil(dials / 3) + 36 * rows + outputsHeight(kind) + 24;
}

function sizeOf(model: CoreModel, id: string): { width: number; height: number } {
    const node = model.patch.nodes.get(id);
    const face = node ? faceForKind(node.kind) : undefined;
    const kind = node ? model.kinds.get(node.kind) : undefined;
    if (face) {
        const dims = getNodeDefinition(face.type).dimensions;
        return { width: dims?.width ?? 200, height: (dims?.height ?? 150) + outputsHeight(kind) };
    }
    const live = node ? LIVE_FACES[node.kind] : undefined;
    // The dial panel lays its dials in one row, about 78 px each.
    const dials = kind ? kind.in.filter(isNumberInput).length : 0;
    return {
        width: Math.max(live?.width ?? 200, 32 + 78 * dials),
        height: (kind ? genericHeight(kind) : 120) + (live?.extraHeight ?? 0),
    };
}

function placeOf(layout: CoreDoc, id: string): Position | undefined {
    const put = layout.nodes.get(id);
    if (put?.kind !== 'place') return undefined;
    const coord = (key: string) => {
        const n = Number(put.sets.get(key) ?? 0);
        return Number.isFinite(n) ? n : 0;
    };
    return { x: coord('x'), y: coord('y') };
}

/** Whether the layout has a place for a node. */
export function hasPlace(model: CoreModel, id: string): boolean {
    return model.layout.nodes.get(id)?.kind === 'place';
}

/**
 * A place for every node the layout has none for: in columns along the wires
 * the first time, and under everything for a node that comes later, so nothing
 * on the paper moves by itself (`settle` in `canvas.js`). Mutates `auto`.
 */
export function settle(model: CoreModel, auto: Map<string, Position>): void {
    for (const id of [...auto.keys()]) if (!model.patch.nodes.has(id) || hasPlace(model, id)) auto.delete(id);
    const ids = [...model.patch.nodes.keys()];
    const loose = ids.filter((id) => !hasPlace(model, id) && !auto.has(id));
    if (!loose.length) return;
    const at = (id: string) => placeOf(model.layout, id) ?? auto.get(id) ?? { x: 0, y: 0 };
    const settled = ids.filter((id) => !loose.includes(id));
    if (settled.length) {
        let y = Math.max(...settled.map((id) => at(id).y + sizeOf(model, id).height)) + 40;
        const x = Math.min(...settled.map((id) => at(id).x));
        for (const id of loose) {
            auto.set(id, { x, y });
            y += sizeOf(model, id).height + 32;
        }
        return;
    }
    const depth = new Map<string, number>();
    const deep = (id: string, seen: Set<string>): number => {
        const known = depth.get(id);
        if (known !== undefined) return known;
        if (seen.has(id)) return 0;
        seen.add(id);
        const feeds = [...model.patch.wires].filter(([to]) => splitRef(to)[0] === id).map(([, from]) => splitRef(from)[0]);
        const d = feeds.length ? 1 + Math.max(...feeds.map((from) => deep(from, seen))) : 0;
        depth.set(id, d);
        return d;
    };
    const columns: string[][] = [];
    for (const id of loose) (columns[deep(id, new Set())] ??= []).push(id);
    let x = 40;
    for (const column of columns) {
        if (!column) continue;
        let y = 40;
        for (const id of column) {
            auto.set(id, { x, y });
            y += sizeOf(model, id).height + 32;
        }
        x += Math.max(...column.map((id) => sizeOf(model, id).width)) + 70;
    }
}

/** Where a node is drawn: being dragged, then its place, then the page's own choice. */
export function positionOf(model: CoreModel, overlay: CoreOverlay, id: string): Position {
    return overlay.positions.get(id) ?? placeOf(model.layout, id) ?? overlay.auto.get(id) ?? { x: 0, y: 0 };
}

/** One projected node. */
export function projectNode(
    model: CoreModel,
    overlay: CoreOverlay,
    id: string,
    driven: ReadonlyMap<string, Record<string, string>> = drivenByNode(model),
): GraphNode | undefined {
    const node = model.patch.nodes.get(id);
    if (!node) return undefined;
    const kind = model.kinds.get(node.kind);
    const face = faceForKind(node.kind);
    const number = (port: string) => numberOf(model, overlay, id, port);
    const data: Record<string, unknown> = { [CORE_KIND_KEY]: node.kind, [CORE_DRIVEN_KEY]: driven.get(id) ?? {} };
    let type: NodeType = 'effect';
    let pluginId: string | undefined;
    let category: NodeCategory = categoryOf(kind);
    if (face && kind) {
        type = face.type;
        category = getNodeDefinition(face.type).category;
        Object.assign(data, faceData(face, number));
    } else {
        // The generic face: AutoParamPanel over the kind's number inputs, read from `data[port]`.
        pluginId = `${CORE_PLUGIN_PREFIX}${node.kind}`;
        for (const port of kind?.in ?? []) {
            if (isNumberInput(port)) data[port.name] = number(port.name);
            else if (isTextInput(port)) data[port.name] = textOf(model, overlay, id, port);
            else if (isColourInput(port)) data[port.name] = colourOf(model, overlay, id, port);
            // The constant as written; the face reads the hash and the name from it.
            else if (isBytesInput(port)) data[port.name] = model.patch.nodes.get(id)?.sets.get(port.name) ?? '';
        }
        // A kind the engine does not know shows the "missing plugin" badge.
        if (!kind) data.pluginLoadError = true;
    }
    Object.assign(data, overlay.ui.get(id));
    const projected: GraphNode = {
        id,
        type,
        category,
        position: positionOf(model, overlay, id),
        data,
        ports: portsOf(model, id),
        parentId: null,
        childIds: [],
        specialNodes: [],
    };
    if (pluginId) projected.pluginId = pluginId;
    return projected;
}

/** The whole store slice for a patch and its layout. */
export function projectGraph(model: CoreModel, overlay: CoreOverlay): GraphSlice {
    settle(model, overlay.auto);
    const nodes = new Map<string, GraphNode>();
    const driven = drivenByNode(model);
    for (const id of model.patch.nodes.keys()) {
        const node = projectNode(model, overlay, id, driven);
        if (node) nodes.set(id, node);
    }
    const connections = new Map<string, Connection>();
    for (const [to, from] of model.patch.wires) {
        const [sourceNodeId, sourcePortId] = splitRef(from);
        const [targetNodeId, targetPortId] = splitRef(to);
        const sourceKind = model.kinds.get(model.patch.nodes.get(sourceNodeId)?.kind ?? '');
        connections.set(to, {
            id: to,
            sourceNodeId,
            sourcePortId,
            targetNodeId,
            targetPortId,
            type: connectionTypeOf(sourceKind?.out.find((p) => p.name === sourcePortId)),
        });
    }
    return { nodes, connections, rootNodeIds: [...nodes.keys()] };
}

/** Structural equality for the plain data a projection makes: primitives, arrays, plain objects. */
export function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * The new slice, with every node, wire and collection that did not change
 * replaced by the object the store already holds. A projection makes every
 * object anew; without this, one turned knob would hand every card on the
 * canvas a new `node` and re-render a thousand faces (measured: 1.6 frames a
 * second on a 1,000-node patch while editing).
 */
export function keepUnchanged(previous: GraphSlice, next: GraphSlice): GraphSlice {
    let nodesSame = previous.nodes.size === next.nodes.size;
    const nodes = new Map<string, GraphNode>();
    for (const [id, node] of next.nodes) {
        const before = previous.nodes.get(id);
        if (before && sameValue(before, node)) nodes.set(id, before);
        else {
            nodes.set(id, node);
            nodesSame = false;
        }
    }
    let wiresSame = previous.connections.size === next.connections.size;
    const connections = new Map<string, Connection>();
    for (const [id, wire] of next.connections) {
        const before = previous.connections.get(id);
        if (before && sameValue(before, wire)) connections.set(id, before);
        else {
            connections.set(id, wire);
            wiresSame = false;
        }
    }
    const rootsSame = previous.rootNodeIds.length === next.rootNodeIds.length && previous.rootNodeIds.every((id, i) => id === next.rootNodeIds[i]);
    return {
        nodes: nodesSame ? previous.nodes : nodes,
        connections: wiresSame ? previous.connections : connections,
        rootNodeIds: rootsSame ? previous.rootNodeIds : next.rootNodeIds,
    };
}

// ============================================================================
// Intents -> op lines
// ============================================================================

/** A refusal made before anything reaches the engine, with the reason a person reads. */
export interface Refusal {
    refused: string;
}

const round = (value: number) => Math.round(value);

/** A node id that is free in both the patch and the layout, from a kind's last word. */
export function freeId(model: CoreModel, kind: string, reserved: ReadonlySet<string> = new Set()): string {
    return freeName(model, (kind.split('.').pop() ?? 'node').replace(/[^A-Za-z0-9_-]/g, '') || 'node', reserved);
}

/**
 * A name no node and no drawing has, and no edit on its way has claimed:
 * `base`, then `base2`, `base3` and so on (`freeId` in `canvas.js`).
 */
export function freeName(model: CoreModel, base: string, reserved: ReadonlySet<string> = new Set()): string {
    const taken = (id: string) => model.patch.nodes.has(id) || model.layout.nodes.has(id) || reserved.has(id);
    let id = base;
    for (let n = 2; taken(id); n++) id = `${base}${n}`;
    return id;
}

/** What was copied: nodes with their constants and places, and the wires into them. */
export interface CoreClip {
    nodes: Array<{ id: string; kind: string; sets: Array<[string, string]>; at: Position }>;
    /** Every wire INTO a copied node, wherever it comes from (an input holds one wire). */
    wires: Array<{ from: string; to: string }>;
    /** The top left of the copied places, for a paste to count from. */
    corner: Position;
}

/** Copy nodes as they are now: what `taken()` in `canvas.js` takes. Null when none is a node. */
export function takeCopy(model: CoreModel, overlay: CoreOverlay, ids: Iterable<string>): CoreClip | null {
    const nodes: CoreClip['nodes'] = [];
    for (const id of ids) {
        const node = model.patch.nodes.get(id);
        if (node) nodes.push({ id, kind: node.kind, sets: [...node.sets], at: { ...positionOf(model, overlay, id) } });
    }
    if (!nodes.length) return null;
    const copied = new Set(nodes.map((node) => node.id));
    const wires = [...model.patch.wires].filter(([to]) => copied.has(splitRef(to)[0])).map(([to, from]) => ({ from, to }));
    const corner = { x: Math.min(...nodes.map((node) => node.at.x)), y: Math.min(...nodes.map((node) => node.at.y)) };
    return { nodes, wires, corner };
}

/**
 * Make a copy again, moved by (dx, dy), as ONE edit: each node under a fresh
 * name (its own name without trailing digits, then the next free number), its
 * place, and the wires into it. A wire between two copies joins the copies; a
 * wire from outside comes from the same node as the original's, if that node is
 * still there (`again()` in `canvas.js`).
 */
export function againLines(
    model: CoreModel,
    clip: CoreClip,
    dx: number,
    dy: number,
    reserved: ReadonlySet<string> = new Set(),
): { lines: string[]; names: Map<string, string> } {
    const names = new Map<string, string>();
    const claimed = new Set(reserved);
    const lines: string[] = [];
    for (const node of clip.nodes) {
        const name = freeName(model, node.id.replace(/\d+$/, '') || node.id, claimed);
        claimed.add(name);
        names.set(node.id, name);
        lines.push([`node ${name} ${node.kind}`, ...node.sets.map(([port, value]) => `${port}=${value}`)].join(' '));
        lines.push(`layout node ${name} place x=${round(node.at.x + dx)} y=${round(node.at.y + dy)}`);
    }
    for (const wire of clip.wires) {
        const [source, output] = splitRef(wire.from);
        const [target, input] = splitRef(wire.to);
        if (!names.has(source) && !model.patch.nodes.has(source)) continue;
        lines.push(`wire ${names.get(source) ?? source}.${output} -> ${names.get(target)}.${input}`);
    }
    return { lines, names };
}

/** Clamp a number into an input's range, so a face's wider range is not refused. */
export function clampToPort(kind: Kind | undefined, port: string, value: number): number {
    const spec = kind?.in.find((p) => p.name === port);
    let v = value;
    if (spec?.min !== undefined) v = Math.max(spec.min, v);
    if (spec?.max !== undefined) v = Math.min(spec.max, v);
    return v;
}

/**
 * Add a node of a kind where the pointer is: the node, then its place. With no
 * position the node gets no place, and is laid out under everything like any
 * node the layout does not know (`settle`).
 */
export function addNodeLines(
    model: CoreModel,
    kind: string,
    position: Position | undefined,
    sets: ReadonlyMap<string, number> = new Map(),
    reserved: ReadonlySet<string> = new Set(),
): { id: string; lines: string[] } {
    const id = freeId(model, kind, reserved);
    const spec = model.kinds.get(kind);
    const words = [...sets].map(([port, value]) => `${port}=${formatNumber(clampToPort(spec, port, value))}`);
    return {
        id,
        lines: [
            [`node ${id} ${kind}`, ...words].join(' '),
            ...(position ? [`layout node ${id} place x=${round(position.x)} y=${round(position.y)}`] : []),
        ],
    };
}

/** The kind an old node type makes when it is added from the menu. */
export function kindForNewNode(type: NodeType, initialData: Readonly<Record<string, unknown>> = {}): FaceEntry | Refusal {
    const rows = facesForType(type);
    const live = OLD_TYPES_AS_LIVE_KIND[type];
    if (!rows.length && live) return { kind: live.kind, type, bind: [], unbound: live.lacks };
    if (!rows.length) return { refused: `${getNodeDefinition(type).name} has no core kind yet` };
    const first = rows[0]!;
    if (!first.identity) return first;
    const merged = { ...faceData(first, () => 0), ...initialData };
    return kindForFaceData(first, merged) ?? { refused: `${getNodeDefinition(type).name} with these settings has no core kind` };
}

/** Wire an output into an input, replacing what was wired there. */
export function connectLines(model: CoreModel, from: string, to: string): string[] {
    return [...(model.patch.wires.has(to) ? [`unwire ${to}`] : []), `wire ${from} -> ${to}`];
}

/** Remove nodes (and their places) and wires. Wires of removed nodes go with them. */
export function deleteLines(model: CoreModel, nodeIds: Iterable<string>, inputs: Iterable<string> = []): string[] {
    const gone = new Set([...nodeIds].filter((id) => model.patch.nodes.has(id)));
    const lines: string[] = [];
    for (const to of inputs) {
        if (!model.patch.wires.has(to)) continue;
        const from = model.patch.wires.get(to)!;
        if (gone.has(splitRef(to)[0]) || gone.has(splitRef(from)[0])) continue;
        lines.push(`unwire ${to}`);
    }
    for (const id of gone) {
        lines.push(`del ${id}`);
        if (hasPlace(model, id)) lines.push(`layout del ${id}`);
    }
    return lines;
}

/**
 * Put nodes at places. The first time a node is moved, every node the page laid
 * out gets its place written too, so the paper stays as it is seen
 * (`moveTo` in `canvas.js`).
 */
export function moveLines(model: CoreModel, overlay: CoreOverlay, positions: ReadonlyMap<string, Position>): string[] {
    const lines: string[] = [];
    for (const id of model.patch.nodes.keys()) {
        if (positions.has(id) || hasPlace(model, id)) continue;
        const at = positionOf(model, overlay, id);
        lines.push(`layout node ${id} place x=${round(at.x)} y=${round(at.y)}`);
    }
    for (const [id, at] of positions) {
        if (!model.patch.nodes.has(id)) continue;
        const [x, y] = [round(at.x), round(at.y)];
        if (hasPlace(model, id)) lines.push(`layout set ${id}.x ${x}`, `layout set ${id}.y ${y}`);
        else lines.push(`layout node ${id} place x=${x} y=${y}`);
    }
    return lines;
}

/**
 * Replace a node's kind, keeping its id, the constants and wires the new kind
 * has room for. Done here, on the client, as one atomic edit of plain ops:
 * `del`, `node` with the kept constants, then a `wire` per kept wire. The
 * engine's undo lines for those take it all back as one step.
 *
 * What the core should have instead, one op:
 *
 *     kind <id> <new-kind>
 *
 * - keeps the id and so the node's place in the layout (no layout op at all);
 * - keeps each constant whose input the new kind has with the same flow and
 *   type and whose value the new input takes, and each wire whose end on this
 *   node the new kind has with the same flow and type; drops the rest;
 * - broadcasts `op kind <id> <new-kind>`, then `op unset <id>.<port>` and
 *   `op unwire <input>` for exactly what it dropped, so a client applies it
 *   without knowing the rule (and without the kinds);
 * - answers with undo lines that restore it exactly: `kind <id> <old-kind>`,
 *   then a `set` per dropped constant and a `wire` per dropped wire;
 * - is appended to the patch file as that one line.
 *
 * Why it matters beyond fewer lines: `del` then `node` resets the node's state
 * in the running engine (a delay's buffer, a filter's memory) where a retype
 * could carry what the two kinds share; other clients see a node vanish and
 * come back; and under `sync`/merge a `set` stamped concurrently on the node
 * is lost to the `del`, where with `kind` it lands on the new kind if the
 * input is still there.
 */
export function swapLines(model: CoreModel, id: string, kind: string): string[] | Refusal {
    const node = model.patch.nodes.get(id);
    const next = model.kinds.get(kind);
    if (!node) return { refused: `there is no node '${id}'` };
    if (!next) return { refused: `the engine does not know the kind '${kind}'` };
    if (node.kind === kind) return [];
    const takes = (name: string) => next.in.find((p) => p.name === name);
    const gives = (name: string) => next.out.find((p) => p.name === name);
    const old = model.kinds.get(node.kind);
    const sameFlow = (a: KindPort | undefined, b: KindPort | undefined) => !a || !b || (a.flow === b.flow && a.type === b.type);
    const sets = [...node.sets].filter(([port]) => takes(port)).map(([port, value]) => `${port}=${value}`);
    const lines = [`del ${id}`, [`node ${id} ${kind}`, ...sets].join(' ')];
    for (const [to, from] of model.patch.wires) {
        const [toNode, toPort] = splitRef(to);
        const [fromNode, fromPort] = splitRef(from);
        if (toNode === id && takes(toPort) && sameFlow(old?.in.find((p) => p.name === toPort), takes(toPort))) lines.push(`wire ${from} -> ${to}`);
        if (fromNode === id && toNode !== id && gives(fromPort) && sameFlow(old?.out.find((p) => p.name === fromPort), gives(fromPort))) lines.push(`wire ${from} -> ${to}`);
    }
    return lines;
}

/**
 * What a face's `updateNodeData` asks of the core: `set` ops for the inputs the
 * face table binds, a kind swap when the face changed identity (the effect type
 * menu), and the fields with no input, which stay on this screen only.
 */
export function dataLines(
    model: CoreModel,
    overlay: CoreOverlay,
    id: string,
    patch: Readonly<Record<string, unknown>>,
): { lines: string[]; ui: Record<string, unknown> } | Refusal {
    const node = model.patch.nodes.get(id);
    if (!node) return { refused: `there is no node '${id}'` };
    const kind = model.kinds.get(node.kind);
    const face = faceForKind(node.kind);
    const ui: Record<string, unknown> = {};
    const lines: string[] = [];
    const setLine = (port: string, value: number) => {
        const clamped = clampToPort(kind, port, value);
        const text = formatNumber(clamped);
        if (constantOf(model, overlay, id, port) !== text) lines.push(`set ${id}.${port} ${text}`);
    };
    if (face && kind) {
        const owned = ownedKeys(face);
        for (const [key, value] of Object.entries(patch)) if (!owned.has(key)) ui[key] = value;
        const current = faceData(face, (port) => numberOf(model, overlay, id, port));
        const merged = { ...current, ...patch };
        const target = kindForFaceData(face, merged);
        if (!target) return { refused: `the ${getNodeDefinition(face.type).name} face asked for something no core kind does` };
        if (target.kind !== face.kind) {
            const swap = swapLines(model, id, target.kind);
            if ('refused' in swap) return swap;
            // The new kind starts from its defaults; values the face chose for it follow.
            const values = faceValues(target, merged);
            const spec = model.kinds.get(target.kind);
            const swapped = [...swap];
            for (const [port, value] of values) swapped.push(`set ${id}.${port} ${formatNumber(clampToPort(spec, port, value))}`);
            return { lines: swapped, ui };
        }
        for (const [port, value] of faceValues(face, merged)) {
            if (value !== numberOf(model, overlay, id, port)) setLine(port, value);
        }
        return { lines, ui };
    }
    // The generic face writes `data[port]`.
    for (const [key, value] of Object.entries(patch)) {
        const port = kind?.in.find((p) => p.name === key);
        if (port && isNumberInput(port) && typeof value === 'number' && Number.isFinite(value)) setLine(key, value);
        else if (port && isTextInput(port) && typeof value === 'string') {
            const text = quoteText(value);
            if (constantOf(model, overlay, id, key) !== text) lines.push(`set ${id}.${key} ${text}`);
        } else if (port && isColourInput(port) && isColour(value)) {
            const text = printConst({ type: 'colour', value: value.map((n) => Math.min(1, Math.max(0, n))) as [number, number, number, number] });
            if (constantOf(model, overlay, id, key) !== text) lines.push(`set ${id}.${key} ${text}`);
        } else ui[key] = value;
    }
    return { lines, ui };
}

const isColour = (value: unknown): value is [number, number, number, number] =>
    Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

/**
 * The face a node changes to when the old store's `updateNodeType` flips it
 * (Add <-> Subtract): the kind of the new type whose ports carry what this
 * node's ports carry.
 */
export function typeSwapLines(model: CoreModel, id: string, type: NodeType): string[] | Refusal {
    const node = model.patch.nodes.get(id);
    if (!node) return { refused: `there is no node '${id}'` };
    const old = model.kinds.get(node.kind);
    const fits = (entry: FaceEntry) => {
        const next = model.kinds.get(entry.kind);
        if (!next || !old) return false;
        const same = (a: KindPort[], b: KindPort[]) => a.length === b.length && a.every((p) => b.some((q) => q.name === p.name && q.flow === p.flow && q.type === p.type));
        return same(old.in, next.in) && same(old.out, next.out);
    };
    const target = facesForType(type).find(fits);
    if (!target) return { refused: `${kindLabel(node.kind)} (${node.kind}) has no ${getNodeDefinition(type).name} counterpart in the core` };
    return swapLines(model, id, target.kind);
}
