/**
 * The old app's projects, read onto the core.
 *
 * An old project is a workflow file (`exportWorkflow`, version 1.x) or a
 * project folder's `project.openjammer` (`graph.nodes`, `graph.edges`). This
 * reads either and makes what a core project is made of: the ops of a patch,
 * the ops of its layout, and the stored bytes (blobs) its constants name.
 *
 * Old node types become core kinds through the adapter's face table
 * (`faces.ts`): the kind a face draws, and which field of the face's `data` is
 * which input. A node type with no kind is never dropped silently: it, every
 * wire that led to or from it, and every setting a kind has no input for are
 * written into the {@link ImportReport}, which the person sees.
 *
 * Pure apart from hashing: the kinds come in (what the engine said), so the
 * ports and ranges are the ones the engine will check the ops against.
 */

import { INSTRUMENT_DEFINITIONS } from '../audio/instrumentCatalog';
import { resolveVoiceFamily, type VoiceFamily } from '../audio/voiceSynth';
import { getNodeDefinition } from '../engine/registry';
import type { NodeType, Position } from '../engine/types';
import { blobName, printBlobRef, sha256Hex } from './coreLive';
import { faceValues, facesForType, kindForFaceData, OLD_TYPES_AS_LIVE_KIND, OLD_TYPES_WITHOUT_KIND } from './faces';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_PLUGIN_PREFIX } from './nodeKeys';
import { formatNumber, quoteText, type Kind, type KindPort } from './protocol';

/** One node of an old project, as either format writes it. */
interface OldNode {
    id: string;
    type: string;
    position: Position;
    data: Record<string, unknown>;
    pluginId?: string;
    ports: Array<{ id: string; name?: string; type?: string; direction?: string }>;
    /** The project format only: the node this one is inside. */
    parentId?: string | null;
}

/** One wire of an old project. */
interface OldWire {
    sourceNodeId: string;
    sourcePortId: string;
    targetNodeId: string;
    targetPortId: string;
    type?: string;
}

/** What the importer was handed, read. */
export interface OldProject {
    name: string;
    /** `workflow` (version 1.x) or `project` (`project.openjammer`). */
    format: 'workflow' | 'project';
    version: string;
    nodes: OldNode[];
    wires: OldWire[];
    /** Whether the file carries a song timeline, which the core does not have yet. */
    hasArrangement: boolean;
}

/** A node the import could not carry over, and why. */
export interface DroppedNode {
    /** The old node's id. */
    old: string;
    type: string;
    /** The name a person knew it by (`Song`, `Library`). */
    name: string;
    why: string;
}

/** Something about a carried node, or a wire, that did not come along. */
export interface LostPart {
    /** The node in the new patch it is about, or the old wire as `a → b`. */
    where: string;
    what: string;
}

/** What the import did, for the person to read. */
export interface ImportReport {
    name: string;
    format: OldProject['format'];
    version: string;
    /** Old node → new node, for every node carried over. */
    carried: Array<{ old: string; type: string; id: string; kind: string }>;
    dropped: DroppedNode[];
    lost: LostPart[];
    /** Nodes the import made that the old project did not have (a mixer where several sounds met one input). */
    added: Array<{ id: string; kind: string; why: string }>;
    /** Nodes of the old app's own making inside another node (a keyboard's key panel), carried with their parent. */
    folded: number;
    /** Wires that were one on the core (the three rows of a keyboard into one instrument are one wire of notes). */
    merged: number;
    /** What the engine refused when the ops were applied, filled in by whoever applies them. */
    refused: Array<{ line: string; why: string }>;
    /** Whether the import was placed beside what a patch already showed (`at` was given). */
    beside?: boolean;
}

/** Stored bytes the patch names. */
export interface ImportBlob {
    hash: string;
    name: string;
    bytes: Uint8Array;
}

/** A core project made from an old one. */
export interface CoreImport {
    /** The ops of the patch, in an order the engine takes one by one. */
    patch: string[];
    /** The ops of the layout. */
    layout: string[];
    blobs: ImportBlob[];
    report: ImportReport;
}

export interface ImportOptions {
    /** Ids the patch or its layout already has, so the new nodes take others. */
    taken?: ReadonlySet<string>;
    /** Where the top left of what is imported goes, so it lands beside what a patch already shows. As it was when not said. */
    at?: Position;
    /** The bytes of an old library sample by its id, when this computer still has them. */
    sample?: (sampleId: string) => Promise<{ name: string; bytes: Uint8Array } | null>;
}

// ============================================================================
// Reading the file
// ============================================================================

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Read an old project from its JSON (text or parsed). Throws with a sentence a
 * person reads when it is not one.
 */
export function readOldProject(json: unknown): OldProject {
    let value = json;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            throw new Error('the file is not JSON');
        }
    }
    if (!isRecord(value)) throw new Error('the file is not an OpenJammer project');
    const name = typeof value.name === 'string' && value.name.trim() ? value.name.trim() : 'Imported project';
    const hasArrangement = value.arrangement !== undefined && value.arrangement !== null;
    if (Array.isArray(value.nodes) && Array.isArray(value.connections)) {
        const version = typeof value.version === 'string' ? value.version : '';
        if (!version) throw new Error('the workflow has no version');
        if (version.split('.')[0] !== '1') throw new Error(`the workflow is version ${version}; this reads version 1`);
        return { name, format: 'workflow', version, nodes: value.nodes.map(readNode), wires: value.connections.map(readWire), hasArrangement };
    }
    const graph = isRecord(value.graph) ? value.graph : Array.isArray(value.edges) ? value : null;
    if (graph && Array.isArray(graph.nodes) && Array.isArray(graph.edges)) {
        const version = typeof value.version === 'string' ? value.version : '1.0.0';
        return { name, format: 'project', version, nodes: graph.nodes.map(readNode), wires: graph.edges.map(readWire), hasArrangement };
    }
    throw new Error('the file holds no nodes and connections of an OpenJammer workflow or project');
}

function readNode(raw: unknown, index: number): OldNode {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string') throw new Error(`node ${index + 1} has no id or type`);
    const at = isRecord(raw.position) ? raw.position : {};
    const coord = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
    return {
        id: raw.id,
        type: raw.type,
        position: { x: coord(at.x), y: coord(at.y) },
        data: isRecord(raw.data) ? raw.data : {},
        ...(typeof raw.pluginId === 'string' ? { pluginId: raw.pluginId } : {}),
        ports: Array.isArray(raw.ports) ? raw.ports.filter(isRecord).map((p) => ({ id: String(p.id), name: typeof p.name === 'string' ? p.name : undefined, type: typeof p.type === 'string' ? p.type : undefined, direction: typeof p.direction === 'string' ? p.direction : undefined })) : [],
        ...(typeof raw.parentId === 'string' ? { parentId: raw.parentId } : {}),
    };
}

function readWire(raw: unknown, index: number): OldWire {
    if (!isRecord(raw)) throw new Error(`connection ${index + 1} is not one`);
    const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : '');
    return {
        sourceNodeId: text('sourceNodeId'),
        sourcePortId: text('sourcePortId'),
        targetNodeId: text('targetNodeId'),
        targetPortId: text('targetPortId'),
        ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
    };
}

// ============================================================================
// Old node types → kinds
// ============================================================================

/**
 * Types the old app made inside other nodes (a keyboard's key panel, a
 * container's edges). They are how the old engine drew and routed its own
 * nodes, not what a person put on the canvas.
 */
const STRUCTURE_TYPES: ReadonlySet<string> = new Set([
    'output-panel', 'input-panel', 'canvas-input', 'canvas-output', 'instrument-visual', 'midi-visual', 'minilab3-visual', 'sampler-visual',
]);

/** The families of `audio.voice`, by the number its `family` input takes (`kinds/audio.voice/README.md`). */
const VOICE_FAMILIES: readonly VoiceFamily[] = ['keys', 'piano', 'epiano', 'organ', 'mallet', 'bell', 'pluck', 'bass', 'strings', 'brass', 'reed', 'flute', 'lead', 'pad', 'percussion', 'world'];

/** Old filter types (`biquad_type` in the old engine) the core's filter has, by their number: the same numbers. */
const FILTER_MODES = 4;
const OLD_FILTER_NAMES = ['low-pass', 'high-pass', 'band-pass', 'notch', 'peaking', 'low shelf', 'high shelf', 'all-pass'];

/** A node of the new patch, while it is being made. */
interface NewNode {
    id: string;
    kind: string;
    old: OldNode;
    sets: Map<string, string>;
    at: Position;
    /** Sound or numbers, for the old types that took either (Add, Subtract, Multiplier). */
    family?: 'audio' | 'control';
}

const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function oldName(node: OldNode): string {
    try {
        const definition = getNodeDefinition(node.type as NodeType);
        if (definition && definition.type === node.type) return definition.name;
    } catch {
        // An unknown type: the type is the best name there is.
    }
    return node.type;
}

/** The name of an id a person reads: a kind's own word (`delay`), a family (`epiano`), never a random old id. */
function idBase(kind: string, sets: ReadonlyMap<string, string>): string {
    // Family 0 is the keys voice; `keys` is what a keyboard is called.
    if (kind === 'audio.voice') return Number(sets.get('family') ?? 0) === 0 ? 'voice' : VOICE_FAMILIES[Number(sets.get('family'))] ?? 'voice';
    const named: Record<string, string> = { 'keys.in': 'keys', 'midi.in': 'midi', 'audio.in': 'mic', 'audio.out': 'out', 'ctl.add': 'add', 'ctl.subtract': 'subtract', 'ctl.multiply': 'multiply' };
    if (named[kind]) return named[kind]!;
    if (kind.startsWith('clap.') || kind.startsWith('vst3.') || kind.startsWith('au.')) return 'plugin';
    return (kind.split('.').pop() ?? 'node').replace(/[^A-Za-z0-9_-]/g, '') || 'node';
}

// ============================================================================
// The import
// ============================================================================

/** How wide a face is, roughly, with the room beside it: the core's faces are wider than the old app's nodes. */
const COLUMN = 400;
/** Faces drawn wider than most (the sound input's meters and its note). */
const WIDE: Readonly<Record<string, number>> = { 'audio.in': 640 };
/** The room between two nodes of a column. */
const GAP_Y = 48;

/** A face's height, roughly, from the ports its kind draws: enough that faces do not overlap. */
function faceHeight(kind: Kind | undefined): number {
    const ports = Math.max(kind?.in.length ?? 4, kind?.out.length ?? 1);
    return 300 + 45 * ports;
}

/**
 * Lay the imported nodes out again for the core's faces, keeping the old
 * picture's order: nodes that stood in one column of the old canvas (left
 * edges within 160 of each other) stay in one, top to bottom, with room for
 * their faces. The old places were made for smaller nodes, and the core's
 * faces would land on top of each other there.
 */
function spread(nodes: Array<{ kind: string; at: Position }>, kinds: ReadonlyMap<string, Kind>): void {
    if (nodes.length === 0) return;
    const left = Math.min(...nodes.map((node) => node.at.x));
    const top = Math.min(...nodes.map((node) => node.at.y));
    const sorted = [...nodes].sort((a, b) => a.at.x - b.at.x || a.at.y - b.at.y);
    const columns: Array<typeof nodes> = [];
    let start = -Infinity;
    for (const node of sorted) {
        if (node.at.x > start + 160) {
            columns.push([]);
            start = node.at.x;
        }
        columns[columns.length - 1]!.push(node);
    }
    let x = left;
    for (const column of columns) {
        let y = top;
        for (const node of column.sort((a, b) => a.at.y - b.at.y)) {
            node.at = { x, y };
            y += faceHeight(kinds.get(node.kind)) + GAP_Y;
        }
        x += Math.max(...column.map((node) => WIDE[node.kind] ?? COLUMN));
    }
}

/** Make a core project from an old one. `kinds` are the engine's. */
export async function importOldProject(json: unknown, kinds: ReadonlyMap<string, Kind>, options: ImportOptions = {}): Promise<CoreImport> {
    const project = readOldProject(json);
    const report: ImportReport = { name: project.name, format: project.format, version: project.version, carried: [], dropped: [], lost: [], added: [], folded: 0, merged: 0, refused: [] };
    const blobs = new Map<string, ImportBlob>();
    const byOldId = new Map(project.nodes.map((node) => [node.id, node]));
    const taken = new Set(options.taken ?? []);

    const claim = (base: string) => {
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
        taken.add(id);
        return id;
    };

    // ---- which nodes are the old app's own structure ----------------------------
    const parentType = (node: OldNode) => (node.parentId ? byOldId.get(node.parentId)?.type : undefined);
    /** A node inside a container (directly or deeper): what a person put there. */
    const insideContainer = (node: OldNode): OldNode | undefined => {
        let at: OldNode | undefined = node;
        const seen = new Set<string>();
        while (at?.parentId && !seen.has(at.id)) {
            seen.add(at.id);
            const parent = byOldId.get(at.parentId);
            if (parent?.type === 'container') return parent;
            at = parent;
        }
        return undefined;
    };
    const panelIds = new Set(project.nodes.filter((n) => n.type === 'output-panel').map((n) => n.id));
    const isStructure = (node: OldNode): boolean => {
        if (node.parentId) return parentType(node) !== 'container';
        if (STRUCTURE_TYPES.has(node.type)) return true;
        // A workflow file keeps no parents: a keyboard's own key panel is the
        // on-screen keys wired into an output panel, and nothing else.
        if (node.type === 'keyboard-visual') {
            const out = project.wires.filter((w) => w.sourceNodeId === node.id);
            return out.length > 0 && out.every((w) => panelIds.has(w.targetNodeId));
        }
        return false;
    };

    // ---- nodes -----------------------------------------------------------------
    const made = new Map<string, NewNode>();
    const containers = new Map<string, number>();
    const drop = (node: OldNode, why: string) => report.dropped.push({ old: node.id, type: node.type, name: oldName(node), why });

    for (const node of project.nodes) {
        const container = node.parentId ? insideContainer(node) : undefined;
        if (container) {
            if (!STRUCTURE_TYPES.has(node.type)) containers.set(container.id, (containers.get(container.id) ?? 0) + 1);
            continue;
        }
        if (isStructure(node)) {
            report.folded++;
            continue;
        }
        const planned = await planNode(node, { kinds, blobs, options, arithmetic: () => arithmeticOf(node, project, byOldId) });
        if ('why' in planned) {
            drop(node, planned.why);
            continue;
        }
        const id = claim(idBase(planned.kind, planned.sets));
        made.set(node.id, { id, kind: planned.kind, old: node, sets: planned.sets, at: { ...node.position }, ...(planned.family ? { family: planned.family } : {}) });
        report.carried.push({ old: node.id, type: node.type, id, kind: planned.kind });
        for (const what of planned.lost) report.lost.push({ where: id, what });
    }
    for (const dropped of report.dropped) {
        const inside = containers.get(dropped.old);
        if (inside) dropped.why += `; the ${inside} node${inside === 1 ? '' : 's'} inside it ${inside === 1 ? 'is' : 'are'} not carried over either`;
        // A workflow file keeps no parents, so it cannot say what was inside:
        // every node in it was carried as if it stood outside, and that is said.
        else if (dropped.type === 'container' && project.format === 'workflow') dropped.why += '; a workflow file does not say which nodes were inside it, so every node in the file was carried as if it stood outside';
    }
    if (project.hasArrangement) {
        report.lost.push({ where: 'the song', what: 'the timeline (tracks, clips and notes) is not on the core yet; the file keeps it, and the old app still opens it' });
    }

    // ---- wires -----------------------------------------------------------------
    const wires = new Map<string, string>();
    const extra: NewNode[] = [];
    const describeWire = (wire: OldWire) => {
        const end = (id: string) => made.get(id)?.id ?? (byOldId.get(id) ? oldName(byOldId.get(id)!) : id);
        return `${end(wire.sourceNodeId)} → ${end(wire.targetNodeId)}`;
    };
    const nodeById = new Map<string, NewNode>();
    for (const node of made.values()) nodeById.set(node.id, node);

    for (const wire of project.wires) {
        const from = made.get(wire.sourceNodeId);
        const to = made.get(wire.targetNodeId);
        const fromOld = byOldId.get(wire.sourceNodeId);
        const toOld = byOldId.get(wire.targetNodeId);
        if (!from || !to) {
            // Inside the old app's own structure on both sides: its own wiring.
            const structural = (old: OldNode | undefined) => !old || isStructure(old) || insideContainer(old) !== undefined;
            if (structural(fromOld) && structural(toOld)) continue;
            // One end was carried and the other was not: say which wire went.
            if (from || to) {
                const gone = !from ? fromOld : toOld;
                const goneNode = gone && insideContainer(gone) ? insideContainer(gone)! : gone;
                if ((goneNode && report.dropped.some((d) => d.old === goneNode.id)) || (gone && isStructure(gone))) {
                    report.lost.push({ where: describeWire(wire), what: `the wire ${from ? 'to' : 'from'} ${goneNode ? oldName(goneNode) : 'a node'} that was not carried over` });
                }
            }
            continue;
        }
        const signal = signalOf(wire, from, to, fromOld, toOld);
        const output = outputFor(kinds.get(from.kind), portWords(fromOld, wire.sourcePortId), signal);
        const toKind = kinds.get(to.kind);
        const input = output ? inputFor(toKind, wire.targetPortId, portWords(toOld, wire.targetPortId), output) : undefined;
        if (!output || !input) {
            report.lost.push({ where: describeWire(wire), what: !output ? `${from.kind} has no output for what this wire carried (${signal})` : `${to.kind} has no input that takes ${from.kind}'s ${output.name}` });
            continue;
        }
        const source = `${from.id}.${output.name}`;
        const target = `${to.id}.${input.name}`;
        const there = wires.get(target);
        if (there === source) {
            report.merged++;
            continue;
        }
        if (there === undefined) {
            wires.set(target, source);
            continue;
        }
        // Another source already feeds this input. Sounds meet in a mixer, as the old engine summed them; anything else cannot be two wires.
        const mixer = kinds.get('audio.mix');
        if (input.flow === 'stream' && output.flow === 'stream' && mixer) {
            const id = claim('mix');
            const at = { x: to.at.x - 160, y: to.at.y + 60 * (extra.length + 1) };
            const mix: NewNode = { id, kind: 'audio.mix', old: to.old, sets: new Map(), at };
            extra.push(mix);
            nodeById.set(id, mix);
            wires.set(`${id}.a`, there);
            wires.set(`${id}.b`, source);
            wires.set(target, `${id}.audio`);
            report.added.push({ id, kind: 'audio.mix', why: `${target} heard more than one sound; the core takes one wire an input, so they meet here` });
            continue;
        }
        report.lost.push({ where: describeWire(wire), what: `${target} already takes ${there}; an input takes one wire on the core` });
    }

    // ---- the ops ---------------------------------------------------------------
    const all = [...made.values(), ...extra];
    spread(all, kinds);
    if (options.at && all.length) {
        const dx = options.at.x - Math.min(...all.map((node) => node.at.x));
        const dy = options.at.y - Math.min(...all.map((node) => node.at.y));
        for (const node of all) node.at = { x: node.at.x + dx, y: node.at.y + dy };
    }
    const patch = [
        ...all.map((node) => [`node ${node.id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`)].join(' ')),
        ...[...wires].map(([target, source]) => `wire ${source} -> ${target}`),
    ];
    const layout = all.map((node) => `node ${node.id} place x=${formatNumber(Math.round(node.at.x))} y=${formatNumber(Math.round(node.at.y))}`);
    return { patch, layout, blobs: [...blobs.values()], report };
}

/** Numbers a hosted plugin node keeps in `data` that are not its parameters. */
const PLUGIN_BOOKKEEPING: ReadonlySet<string> = new Set(['latency', 'latencySamples', 'tailSeconds', 'bypass', 'volume', 'width', 'height']);

/** A parameter name as a port would have it: small letters, digits and `_`. */
function portName(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** What a node becomes: a kind and its constants, or the reason it cannot be one. */
type Planned = { kind: string; sets: Map<string, string>; lost: string[]; family?: 'audio' | 'control' } | { why: string };

/** What planning a node needs besides the node. */
interface PlanContext {
    kinds: ReadonlyMap<string, Kind>;
    blobs: Map<string, ImportBlob>;
    options: ImportOptions;
    /** For Add, Subtract and Multiplier: what their wires carried. */
    arithmetic: () => { family: 'audio' | 'control'; twoSignals: boolean };
}

async function planNode(node: OldNode, { kinds, blobs, options, arithmetic }: PlanContext): Promise<Planned> {
    const lost: string[] = [];
    const sets = new Map<string, string>();
    const known = (kind: string) => kinds.has(kind);
    const set = (kind: string, port: string, value: number, said?: string) => {
        const spec = kinds.get(kind)?.in.find((p) => p.name === port);
        if (!spec) return;
        let v = value;
        if (spec.min !== undefined) v = Math.max(spec.min, v);
        if (spec.max !== undefined) v = Math.min(spec.max, v);
        if (v !== value) lost.push(`${said ?? port} was ${formatNumber(value)}; ${kind} takes ${formatNumber(spec.min ?? v)} to ${formatNumber(spec.max ?? v)}, so it is ${formatNumber(v)}`);
        if (typeof spec.default === 'number' && v === spec.default) return;
        sets.set(port, formatNumber(v));
    };
    const keep = async (kind: string, port: string, name: string, bytes: Uint8Array) => {
        const hash = await sha256Hex(bytes);
        const blob = { hash, name: blobName(name), bytes };
        blobs.set(hash, blob);
        if (kinds.get(kind)?.in.some((p) => p.name === port)) sets.set(port, printBlobRef(blob));
    };
    const plan = (kind: string, family?: 'audio' | 'control'): Planned =>
        known(kind) ? { kind, sets, lost, ...(family ? { family } : {}) } : { why: `the engine has no kind ${kind}` };

    // A plugin of the old app's own registry: hosted (a CLAP) or written by the agent (Faust).
    if (node.pluginId) {
        if (node.pluginId.startsWith('host.plugin.')) {
            const desc = isRecord(node.data.hostedPluginDescriptor) ? node.data.hostedPluginDescriptor : {};
            const format = typeof desc.format === 'string' ? desc.format.toLowerCase() : 'clap';
            const uid = typeof desc.uid === 'string' ? desc.uid : '';
            const label = typeof desc.name === 'string' ? `${desc.name}${typeof desc.vendor === 'string' ? ` by ${desc.vendor}` : ''}` : node.pluginId;
            const kind = [...kinds.values()].find((k) => k.plugin && k.plugin.format === format && (k.plugin.id === uid || k.id === `${format}.${uid}`))?.id;
            if (!kind) return { why: `the plugin ${label} is not among the plugins this computer's engine found (oj plugins scan)` };
            const state = node.data.hostedPluginState;
            if (Array.isArray(state) && state.length && state.every((b) => typeof b === 'number')) {
                await keep(kind, 'state', `${idBase(kind, sets)}-state.bin`, Uint8Array.from(state as number[]));
            } else {
                // No saved state: the parameters the old panel kept as `data[<param name>]`
                // go to the inputs of the same name; the rest are said.
                const unplaced: string[] = [];
                for (const [key, value] of Object.entries(node.data)) {
                    if (typeof value !== 'number' || !Number.isFinite(value) || PLUGIN_BOOKKEEPING.has(key)) continue;
                    const port = kinds.get(kind)?.in.find((p) => p.flow === 'value' && p.type === 'number' && (p.name === key || portName(p.name) === portName(key)));
                    if (port) set(kind, port.name, value, key);
                    else unplaced.push(`${key}=${formatNumber(value)}`);
                }
                if (unplaced.length) lost.push(`the plugin's saved state was not in the file, and these values have no input of that name: ${unplaced.join(', ')}`);
            }
            return plan(kind);
        }
        if (node.pluginId.startsWith('ai.')) return { why: 'a node the agent wrote in Faust; the core\'s kinds are written in Rust, and Faust is not on the core' };
        if (node.pluginId.startsWith(CORE_PLUGIN_PREFIX)) {
            // A node made on the core and written back by this app's projection
            // (its generic face): its kind is its id, its inputs `data[<input>]`.
            const kind = node.pluginId.slice(CORE_PLUGIN_PREFIX.length);
            if (!known(kind)) return { why: `the engine has no kind ${kind}` };
            const driven = isRecord(node.data[CORE_DRIVEN_KEY]) ? node.data[CORE_DRIVEN_KEY] : {};
            for (const port of kinds.get(kind)!.in) {
                const value = node.data[port.name];
                if (port.name in driven || value === undefined || value === '') continue;
                if (port.type === 'number' && typeof value === 'number' && Number.isFinite(value)) set(kind, port.name, value);
                else if (port.type === 'text' && typeof value === 'string') sets.set(port.name, quoteText(value));
                else if (port.type === 'bytes' && typeof value === 'string' && value.startsWith('blob:')) sets.set(port.name, value);
            }
            return plan(kind);
        }
    }
    // A projected node with a face of its own says its kind beside its old type.
    if (!node.pluginId && typeof node.data[CORE_KIND_KEY] === 'string' && !known(node.data[CORE_KIND_KEY] as string)) {
        return { why: `the engine has no kind ${String(node.data[CORE_KIND_KEY])}` };
    }

    const type = node.type as NodeType;
    const data = node.data;
    switch (type) {
        case 'keyboard':
        case 'keyboard-visual': {
            lost.push('the three rows and their octaves are one output of notes; the computer\'s keys play from C3');
            return plan('keys.in');
        }
        case 'midi':
        case 'midi-visual':
        case 'minilab-3':
        case 'minilab3-visual': {
            const channel = num(data.activeChannel);
            if (channel !== undefined && channel > 0) set('midi.in', 'channel', channel);
            if (typeof data.deviceId === 'string' && data.deviceId) lost.push('the MIDI device; the engine plays its first input until the device input names another');
            if (isRecord(data.learnedMappings) && Object.keys(data.learnedMappings).length) lost.push('the learned controls');
            if (type.startsWith('minilab')) lost.push('the drawn MiniLab layout of pads and knobs');
            return plan('midi.in');
        }
        case 'instrument':
        case 'instrument-visual':
        case 'keys':
        case 'strings':
        case 'winds': {
            const instrumentId = typeof data.instrumentId === 'string' ? data.instrumentId : undefined;
            const preset = OLD_TYPES_AS_LIVE_KIND[type];
            let familyIndex: number;
            if (instrumentId) {
                const entry = INSTRUMENT_DEFINITIONS.find((d) => d.id === instrumentId);
                familyIndex = VOICE_FAMILIES.indexOf(resolveVoiceFamily(instrumentId, entry?.name, entry?.category));
            } else {
                familyIndex = preset?.sets?.family ?? 0;
            }
            const offsets = isRecord(data.offsets) ? Object.values(data.offsets).map(num).filter((n): n is number => n !== undefined) : [];
            const transpose = offsets[0] ?? preset?.sets?.transpose ?? 0;
            if (new Set(offsets).size > 1) lost.push('a different pitch for each input row; the first row\'s is kept');
            if (Array.isArray(data.rows) && data.rows.length > 1) lost.push('the per-row key maps');
            const family = VOICE_FAMILIES[familyIndex] ?? 'keys';
            // The old engine plucked guitars and basses on its Karplus-Strong string.
            if ((family === 'pluck' || family === 'bass') && known('audio.string')) {
                set('audio.string', 'transpose', transpose);
                    return plan('audio.string');
            }
            set('audio.voice', 'family', familyIndex);
            set('audio.voice', 'transpose', transpose);
            return plan('audio.voice');
        }
        case 'sampler':
        case 'sampler-visual': {
            const root = num(data.rootNote);
            if (root !== undefined) set('audio.sampler', 'root1', root);
            const attack = num(data.attack);
            if (attack !== undefined) set('audio.sampler', 'attack', attack);
            const release = num(data.release);
            if (release !== undefined) set('audio.sampler', 'release', release);
            const gain = num(data.gain);
            if (gain !== undefined && gain !== 1) set('audio.sampler', 'level', 0.8 * gain, 'gain');
            const spread = num(data.spread);
            if (spread !== undefined && spread !== 1) lost.push(`a spread of ${formatNumber(spread)} semitones a key; a zone plays one semitone a key`);
            const sampleId = typeof data.sampleId === 'string' ? data.sampleId : null;
            if (sampleId) {
                const found = options.sample ? await options.sample(sampleId) : null;
                const label = typeof data.sampleName === 'string' ? data.sampleName : sampleId;
                if (found) await keep('audio.sampler', 'zone1', found.name, found.bytes);
                else lost.push(`the sample ${label}: the file holds its name, not its sound, and this computer's library does not have it; load it on the node`);
            }
            return plan('audio.sampler');
        }
        case 'looper': {
            if (Array.isArray(data.loops) && data.loops.length) lost.push(`${data.loops.length} recorded loop${data.loops.length === 1 ? '' : 's'}: the old app kept them outside the file`);
            return plan('audio.looper');
        }
        case 'recorder': {
            if (Array.isArray(data.recordings) && data.recordings.length) lost.push(`${data.recordings.length} take${data.recordings.length === 1 ? '' : 's'}: the old app kept them outside the file`);
            return plan('audio.recorder');
        }
        case 'microphone':
            if (data.isMuted === true) lost.push('the muted switch; the input is heard');
            return plan('audio.in');
        case 'speaker': {
            const entry = facesForType('speaker')[0]!;
            for (const [port, value] of faceValues(entry, data)) set(entry.kind, port, value);
            if (typeof data.deviceId === 'string' && data.deviceId && data.deviceId !== 'default') lost.push('the output device; the whole patch plays on the device it is served on');
            return plan(entry.kind);
        }
        case 'effect': {
            const merged = { ...data, effectType: typeof data.effectType === 'string' ? data.effectType : 'distortion' };
            const entry = kindForFaceData(facesForType('effect')[0]!, merged);
            if (!entry) return { why: `an effect of the type ${String(merged.effectType)}, which no core kind is` };
            for (const [port, value] of faceValues(entry, merged)) set(entry.kind, port, value);
            const params = isRecord(data.params) ? data.params : {};
            if (entry.kind === 'audio.filter') {
                const mode = num(params.type);
                if (mode !== undefined && mode >= FILTER_MODES) lost.push(`the ${OLD_FILTER_NAMES[Math.round(mode)] ?? 'other'} filter type; it is a low-pass`);
                else if (mode !== undefined) set(entry.kind, 'mode', Math.round(mode));
                if (num(params.gain_db) !== undefined && num(params.gain_db) !== 0) lost.push('the filter gain; the core\'s filter has none');
            }
            return plan(entry.kind);
        }
        case 'pan':
        case 'width': {
            const entry = facesForType(type)[0]!;
            for (const [port, value] of faceValues(entry, data)) set(entry.kind, port, value);
            return plan(entry.kind);
        }
        case 'multiplier':
        case 'add':
        case 'subtract': {
            // Sound or numbers, as the wires into and out of it carried.
            const { family, twoSignals } = arithmetic();
            const kind = arithmeticKind(node.type, family, twoSignals);
            if (!known(kind)) return { why: `the engine has no kind ${kind}` };
            const factor = num(data.factor);
            if (node.type === 'multiplier' && factor !== undefined) {
                if (kind === 'audio.multiply') {
                    if (factor !== 1) lost.push(`the factor ${formatNumber(factor)}: a sound on the second input is the factor`);
                } else set(kind, kind === 'audio.gain' ? 'gain' : 'b', factor, 'the factor');
            }
            return plan(kind, family);
        }
        default: {
            const reason = OLD_TYPES_WITHOUT_KIND[type];
            if (reason) return { why: reason };
            return { why: `the old app's ${node.type} node has no core kind` };
        }
    }
}

/** The kind of an old arithmetic node; a Multiplier with a signal on its second input multiplies two sounds. */
function arithmeticKind(type: string, family: 'audio' | 'control', twoSignals: boolean): string {
    if (type === 'add') return family === 'audio' ? 'audio.mix' : 'ctl.add';
    if (type === 'subtract') return family === 'audio' ? 'audio.subtract' : 'ctl.subtract';
    if (family === 'control') return 'ctl.multiply';
    return twoSignals ? 'audio.multiply' : 'audio.gain';
}

// ============================================================================
// Wires
// ============================================================================

type Signal = 'audio' | 'control';

function portType(node: OldNode | undefined, portId: string): string | undefined {
    return node?.ports.find((p) => p.id === portId)?.type;
}

/**
 * Whether an old Add, Subtract or Multiplier carried sound or numbers: what its
 * wires were, else what it said it resolved to. A Multiplier with a wire on its
 * second input multiplied by that signal.
 */
function arithmeticOf(node: OldNode, project: OldProject, byOldId: ReadonlyMap<string, OldNode>): { family: Signal; twoSignals: boolean } {
    const touching = project.wires.filter((w) => w.sourceNodeId === node.id || w.targetNodeId === node.id);
    const said = touching.flatMap((w) => [w.type, portType(byOldId.get(w.sourceNodeId), w.sourcePortId), portType(byOldId.get(w.targetNodeId), w.targetPortId)]);
    const resolved = node.data.resolvedType === 'audio' || node.data.resolvedType === 'control' ? node.data.resolvedType : undefined;
    const family: Signal = said.includes('audio') ? 'audio' : said.includes('control') ? 'control' : resolved ?? 'audio';
    const twoSignals = touching.some((w) => w.targetNodeId === node.id && w.targetPortId === 'in-2' && byOldId.has(w.sourceNodeId));
    return { family, twoSignals };
}

function signalOf(wire: OldWire, from: NewNode, to: NewNode, fromOld: OldNode | undefined, toOld: OldNode | undefined): Signal {
    const said = [wire.type, portType(fromOld, wire.sourcePortId), portType(toOld, wire.targetPortId)].find((t) => t === 'audio' || t === 'control');
    if (said) return said as Signal;
    return from.family ?? to.family ?? 'audio';
}

/** Hints in an old port's id for the value outputs of `keys.in` and `midi.in`. */
const OUTPUT_HINTS: ReadonlyArray<[RegExp, string]> = [
    [/pedal|sustain/, 'sustain'],
    [/pitch|bend/, 'bend'],
    [/mod/, 'wheel'],
    [/knob|fader|cc/, 'control'],
];

/**
 * An old port's own id and name in small letters, for the hints. A port a
 * panel carries out is named `<panel id>:<local id>`, and the panel id ends
 * in random letters (`output-panel-…-abccdefgh:bundle-keys`), which could say
 * `cc` or `mod` by chance: only the part after the last `:` counts.
 */
function portWords(node: OldNode | undefined, portId: string): string {
    const port = node?.ports.find((p) => p.id === portId);
    const local = portId.slice(portId.lastIndexOf(':') + 1);
    return `${local} ${port?.name ?? ''}`.toLowerCase();
}

function outputFor(kind: Kind | undefined, oldPort: string, signal: Signal): KindPort | undefined {
    if (!kind) return undefined;
    if (signal === 'audio') return kind.out.find((p) => p.flow === 'stream');
    const hint = OUTPUT_HINTS.find(([re]) => re.test(oldPort))?.[1];
    if (hint) {
        const port = kind.out.find((p) => p.name === hint);
        if (port) return port;
    }
    return kind.out.find((p) => p.flow === 'event' && p.type === 'note') ?? kind.out.find((p) => p.flow === 'value' && p.type === 'number');
}

function inputFor(kind: Kind | undefined, oldPort: string, oldWords: string, output: KindPort): KindPort | undefined {
    if (!kind) return undefined;
    const fits = (p: KindPort) => p.flow === output.flow && (output.flow === 'stream' || p.type === output.type);
    const candidates = kind.in.filter(fits);
    if (!candidates.length) return undefined;
    // The two inputs of the old arithmetic nodes.
    if (oldPort === 'in-2') return candidates.find((p) => p.name === 'b') ?? candidates[1] ?? candidates[0];
    if (oldPort === 'in-1') return candidates.find((p) => p.name === 'a') ?? candidates[0];
    // A pedal, a bend or a wheel lands on the input of the same meaning.
    const same: Record<string, string> = { sustain: 'pedal', bend: 'bend', wheel: 'bend' };
    if (output.flow === 'value' && same[output.name]) return candidates.find((p) => p.name === same[output.name]);
    if (/pedal/.test(oldWords)) return candidates.find((p) => p.name === 'pedal');
    if (output.flow === 'value') return undefined;
    return candidates[0];
}

