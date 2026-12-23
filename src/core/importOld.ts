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
 * which input. An old container becomes a group (`coreGroups.ts`): what was in
 * it comes as nodes of the patch, and the requests in `groups` make them a
 * kind made of a patch beside the patch, its panels' ports the kind's ports. A node type with no kind is never dropped silently: it, every
 * wire that led to or from it, and every setting a kind has no input for are
 * written into the {@link ImportReport}, which the person sees.
 *
 * Pure apart from hashing: the kinds come in (what the engine said), so the
 * ports and ranges are the ones the engine will check the ops against.
 */

import { INSTRUMENT_DEFINITIONS } from '../audio/instrumentCatalog';
import { resolveVoiceFamily, type VoiceFamily } from '../audio/voiceFamily';
import { getNodeDefinition } from '../engine/registry';
import { migrateLegacyInstrumentNode } from '../engine/nodeTypeMigrations';
import type { NodeType, Position } from '../engine/types';
import { blobName, printBlobRef, quoteDevice, sha256Hex } from './coreLive';
import { OLD_EFFECTS } from './oldEffects';
import { faceValues, facesForType, OLD_TYPES_AS_LIVE_KIND, OLD_TYPES_AS_PANEL, OLD_TYPES_WITHOUT_KIND } from './faces';
import { freeGroupKind, freePortName, portLine } from './coreGroups';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_PLUGIN_PREFIX } from './nodeKeys';
import { formatNumber, quoteText, splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';
import { carrySong, readOldSong, type PatchTransport, type SongCarried, type SongContext } from './importOldSong';
import { FIRST_KEYS_MODE, KEYS_KIND, LAST_KEYS_MODE } from './keysModes';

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
    /** The song timeline the file carries (`arrangement`), as it was written; read by `importOldSong.ts`. */
    arrangement?: unknown;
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
    carried: Array<{ old: string; type: string; id: string; kind: string; group?: string }>;
    /**
     * Old containers, each a group: its node, the kind made of a patch it
     * becomes, its name, and how many nodes go inside it. A node carried into
     * one says so in `carried` (`group`).
     */
    groups: Array<{ old: string; id: string; kind: string; name: string; members: number }>;
    dropped: DroppedNode[];
    lost: LostPart[];
    /** Nodes the import made that the old project did not have (a mixer where several sounds met one input). */
    added: Array<{ id: string; kind: string; why: string }>;
    /** Nodes of the old app's own making inside another node (a keyboard's key panel), carried with their parent. */
    folded: number;
    /** Wires that were one on the core (the three rows of a keyboard into one instrument are one wire of notes). */
    merged: number;
    /** The song the file carried, as it went into the song beside the patch; what of it did not is in `lost`. */
    song?: SongCarried;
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
    /**
     * The ops of the song beside the patch (`<patch>.song`), asked for as
     * `song <op>` after the patch: the old project's song, joined to the song
     * the patch has. Empty when the file has no song, or it was not carried.
     */
    song: string[];
    /**
     * Requests asked for after the patch and the layout, on a served patch:
     * `group` for each old container, innermost first, with the ports its
     * panels had that no wire from outside made, and its place and name.
     * The patch and layout alone are the same sound with nothing grouped.
     */
    groups: string[];
    /**
     * `audio route <node> <device>` for each old Speaker whose output device
     * this computer's engine lists by the same name: asked for after the
     * patch, on a served patch. Not edits: where a node plays is this
     * computer's, and is not in the patch.
     */
    routes: string[];
    blobs: ImportBlob[];
    report: ImportReport;
}

export interface ImportOptions {
    /** Ids the patch or its layout already has, so the new nodes take others. */
    taken?: ReadonlySet<string>;
    /** The numbers 2 to 9 the keyboards of the patch's top level are shown under, so an old keyboard does not take one. */
    keysTaken?: Iterable<number>;
    /** Where the top left of what is imported goes, so it lands beside what a patch already shows. As it was when not said. */
    at?: Position;
    /** The bytes of an old library sample by its id, when this computer still has them. */
    sample?: (sampleId: string) => Promise<{ name: string; bytes: Uint8Array } | null>;
    /** The bytes of a sound of the old song (a recorded take), when this computer has them. */
    sound?: SongContext['sound'];
    /** The song beside the patch the import goes into, if it has one: the old song joins it. */
    song?: CoreDoc;
    /** The patch's transport, if it has one: the old song plays on it. */
    transport?: PatchTransport | null;
    /** The outputs the engine lists (`devices`): an old Speaker's device is carried when it is one of them. */
    outputs?: readonly string[];
}

// ============================================================================
// Reading the file
// ============================================================================

/**
 * The controls of the old app's MiniLab face, by the outputs its wires come
 * from: eight knobs, four faders and the eight pads of bank A, as measured on
 * the device.
 */
const MINILAB3_MAP =
    'k1=74 k2=71 k3=76 k4=77 k5=93 k6=18 k7=19 k8=16 f1=82 f2=83 f3=85 f4=17 p1=n36@10 p2=n37@10 p3=n38@10 p4=n39@10 p5=n40@10 p6=n41@10 p7=n42@10 p8=n43@10';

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
    const arrangement = value.arrangement ?? undefined;
    if (Array.isArray(value.nodes) && Array.isArray(value.connections)) {
        const version = typeof value.version === 'string' ? value.version : '';
        if (!version) throw new Error('the workflow has no version');
        if (version.split('.')[0] !== '1') throw new Error(`the workflow is version ${version}; this reads version 1`);
        return { name, format: 'workflow', version, nodes: value.nodes.map(readNode), wires: value.connections.map(readWire), ...(arrangement !== undefined ? { arrangement } : {}) };
    }
    const graph = isRecord(value.graph) ? value.graph : Array.isArray(value.edges) ? value : null;
    if (graph && Array.isArray(graph.nodes) && Array.isArray(graph.edges)) {
        const version = typeof value.version === 'string' ? value.version : '1.0.0';
        return { name, format: 'project', version, nodes: graph.nodes.map(readNode), wires: graph.edges.map(readWire), ...(arrangement !== undefined ? { arrangement } : {}) };
    }
    throw new Error('the file holds no nodes and connections of an OpenJammer workflow or project');
}

/** What an old port or wire carries. The app's first week called notes and numbers `technical`. */
const carried = (type: string): string => (type === 'technical' ? 'control' : type);

function readNode(raw: unknown, index: number): OldNode {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string') throw new Error(`node ${index + 1} has no id or type`);
    const at = isRecord(raw.position) ? raw.position : {};
    const coord = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
    // A type the old app itself had retired (a `piano`, a `cello`) comes as what it became.
    return migrateLegacyInstrumentNode<OldNode>({
        id: raw.id,
        type: raw.type,
        position: { x: coord(at.x), y: coord(at.y) },
        data: isRecord(raw.data) ? raw.data : {},
        ...(typeof raw.pluginId === 'string' ? { pluginId: raw.pluginId } : {}),
        ports: Array.isArray(raw.ports) ? raw.ports.filter(isRecord).map((p) => ({ id: String(p.id), name: typeof p.name === 'string' ? p.name : undefined, type: typeof p.type === 'string' ? carried(p.type) : undefined, direction: typeof p.direction === 'string' ? p.direction : undefined })) : [],
        ...(typeof raw.parentId === 'string' ? { parentId: raw.parentId } : {}),
    });
}

function readWire(raw: unknown, index: number): OldWire {
    if (!isRecord(raw)) throw new Error(`connection ${index + 1} is not one`);
    const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : '');
    return {
        sourceNodeId: text('sourceNodeId'),
        sourcePortId: text('sourcePortId'),
        targetNodeId: text('targetNodeId'),
        targetPortId: text('targetPortId'),
        ...(typeof raw.type === 'string' ? { type: carried(raw.type) } : {}),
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

/**
 * What an old Effect node with no plugin id says it is: a plugin, or an
 * effect the agent wrote. The first agent wrote its effects without an id,
 * and an undo could take an id away again. Such a node also holds the
 * settings of a new Effect node, a distortion nobody chose.
 */
function effectWithoutId(node: OldNode): 'hosted' | 'agent' | undefined {
    if (node.pluginId || node.type !== 'effect') return undefined;
    if (isRecord(node.data.hostedPluginDescriptor)) return 'hosted';
    return typeof node.data.faustSource === 'string' || node.data.aiDsp ? 'agent' : undefined;
}

function oldName(node: OldNode): string {
    // What the agent called the effect it wrote.
    if (typeof node.data.aiDspName === 'string' && node.data.aiDspName) return node.data.aiDspName;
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

/**
 * A face's height, roughly, from the ports its kind draws and the readout a
 * face shows of each output (a transport has a dozen): enough that faces do
 * not overlap.
 */
function faceHeight(kind: Kind | undefined): number {
    const ports = Math.max(kind?.in.length ?? 4, kind?.out.length ?? 1);
    return 300 + 45 * ports + 12 * (kind?.out.length ?? 1);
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
    const report: ImportReport = { name: project.name, format: project.format, version: project.version, carried: [], groups: [], dropped: [], lost: [], added: [], folded: 0, merged: 0, refused: [] };
    // The song's own graph (its instruments and effects) comes as nodes of the patch
    // too, to the right of the canvas's, under old ids of their own (`song:<ref>`).
    const canvasRight = project.nodes.length ? Math.max(...project.nodes.map((node) => node.position.x)) : 0;
    const canvasTop = project.nodes.length ? Math.min(...project.nodes.map((node) => node.position.y)) : 0;
    const song = readOldSong(project.arrangement, options.song, { x: canvasRight + 1200, y: canvasTop }, new Set(project.nodes.map((node) => node.id)));
    if (song && 'why' in song) report.lost.push({ where: 'the song', what: song.why });
    const oldSong = song && !('why' in song) ? song : null;
    if (oldSong) {
        project.nodes.push(...oldSong.nodes);
        project.wires.push(...oldSong.wires);
    }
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
    const routes: string[] = [];
    const drop = (node: OldNode, why: string) => report.dropped.push({ old: node.id, type: node.type, name: oldName(node), why });
    /** The container a node stands in directly, if any. */
    const containerOf = (node: OldNode): OldNode | undefined => (node.parentId && parentType(node) === 'container' ? byOldId.get(node.parentId) : undefined);
    /** Old containers, each a group to be: its id, its kind, and what goes in it (old ids). */
    const groups = new Map<string, { node: OldNode; id: string; kind: string; members: string[] }>();
    const groupKinds = new Set<string>();

    for (const node of project.nodes) {
        if (node.type === 'container') {
            const kind = freeGroupKind(kinds, groupKinds);
            groupKinds.add(kind);
            groups.set(node.id, { node, id: claim('group'), kind, members: [] });
            continue;
        }
        if (isStructure(node) || (containerOf(node) && STRUCTURE_TYPES.has(node.type))) {
            report.folded++;
            continue;
        }
        // The old Song node opened the song; on the core the song is the timeline beside the patch.
        if (node.type === 'song' && oldSong) continue;
        const planned = await planNode(node, { kinds, blobs, options, arithmetic: () => arithmeticOf(node, project, byOldId) });
        if ('why' in planned) {
            drop(node, planned.why);
            continue;
        }
        const id = claim(idBase(planned.kind, planned.sets));
        made.set(node.id, { id, kind: planned.kind, old: node, sets: planned.sets, at: { ...node.position }, ...(planned.family ? { family: planned.family } : {}) });
        report.carried.push({ old: node.id, type: node.type, id, kind: planned.kind });
        // The engine routes the patch's own speakers: one that goes into a group plays on the main output.
        if (planned.route && containerOf(node)) report.lost.push({ where: id, what: `it played on ${quoteDevice(planned.route)}; inside a group it plays on the main output` });
        else if (planned.route) routes.push(`audio route ${id} ${quoteDevice(planned.route)}`);
        for (const what of planned.lost) report.lost.push({ where: id, what });
    }
    // What goes inside each group: the nodes carried that stood in its container, and the containers in it.
    for (const node of project.nodes) {
        const container = containerOf(node);
        const group = container ? groups.get(container.id) : undefined;
        if (group && (made.has(node.id) || groups.has(node.id))) group.members.push(node.id);
    }
    for (const carried of report.carried) {
        const container = containerOf(byOldId.get(carried.old)!);
        if (container && groups.has(container.id)) carried.group = groups.get(container.id)!.id;
    }

    // ---- wires -----------------------------------------------------------------
    const wires = new Map<string, string>();
    /** Inputs that rows of one keyboard met in, and which rows: they take its notes. */
    const rowsMet = new Map<string, Set<number>>();
    const extra: NewNode[] = [];
    const describeWire = (wire: OldWire) => {
        const end = (id: string) => made.get(id)?.id ?? (byOldId.get(id) ? oldName(byOldId.get(id)!) : id);
        return `${end(wire.sourceNodeId)} → ${end(wire.targetNodeId)}`;
    };
    const nodeById = new Map<string, NewNode>();
    for (const node of made.values()) nodeById.set(node.id, node);

    for (const wire of throughContainers(project, groups)) {
        const from = made.get(wire.sourceNodeId);
        const to = made.get(wire.targetNodeId);
        const fromOld = byOldId.get(wire.sourceNodeId);
        const toOld = byOldId.get(wire.targetNodeId);
        if (!from || !to) {
            // Inside the old app's own structure on both sides: its own wiring.
            const structural = (old: OldNode | undefined) => !old || isStructure(old) || old.type === 'container' || (STRUCTURE_TYPES.has(old.type) && containerOf(old) !== undefined);
            if (structural(fromOld) && structural(toOld)) continue;
            // One end was carried and the other was not: say which wire went.
            if (from || to) {
                const gone = !from ? fromOld : toOld;
                const goneNode = gone;
                if ((goneNode && report.dropped.some((d) => d.old === goneNode.id)) || (gone && isStructure(gone))) {
                    report.lost.push({ where: describeWire(wire), what: `the wire ${from ? 'to' : 'from'} ${goneNode ? oldName(goneNode) : 'a node'} that was not carried over` });
                }
            }
            continue;
        }
        const signal = signalOf(wire, from, to, fromOld, toOld);
        const output = outputFor(kinds.get(from.kind), portWords(fromOld, wire.sourcePortId), signal, from.sets.has('map'));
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
        // Two rows of one keyboard into one input: one input takes one wire, so it hears the keyboard's notes, all its rows.
        const rowOf = (ref: string | undefined) => (ref && ref.startsWith(`${from.id}.`) ? /\.(row([1-3])|notes)$/.exec(ref) : null);
        const had = rowOf(there);
        const now = rowOf(source);
        if (from.kind === KEYS_KIND && had && now) {
            const rows = rowsMet.get(target) ?? new Set(had[2] ? [Number(had[2])] : []);
            if (now[2]) rows.add(Number(now[2]));
            rowsMet.set(target, rows);
            wires.set(target, `${from.id}.notes`);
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

    // Rows met in one input hear every row of their keyboard: said when some row did not go there.
    for (const [target, rows] of rowsMet) {
        if (rows.size < 3) {
            const named = [...rows].sort().join(' and ');
            report.lost.push({ where: target, what: `rows ${named} met in one input, which takes one wire: it hears every row of the keyboard` });
        }
        // A row wired elsewhere makes the keys play rows (`keysModes.playsRows`): from the core's octaves, not the old ones.
        const keys = wires.get(target)!.slice(0, -'.notes'.length);
        const old = nodeById.get(keys)?.old;
        const playsRows = [...wires.values()].some((source) => /\.row[1-3]$/.test(source) && source.startsWith(`${keys}.`));
        const octaves = old ? oldRowOctaves(old) : ROW_OCTAVES;
        if (playsRows && octaves.some((octave, i) => octave !== ROW_OCTAVES[i])) {
            report.lost.push({ where: target, what: `its rows started on octaves ${octaves.slice(0, 2).join(', ')} and ${octaves[2]}; met in one input, they play from octaves ${ROW_OCTAVES.slice(0, 2).join(', ')} and ${ROW_OCTAVES[2]}` });
        }
    }
    // A row on an instrument of its own: the octave the old row started on is that instrument's transpose,
    // where the old instrument did not set the row's octave itself.
    for (const [target, source] of wires) {
        const row = /\.row([1-3])$/.exec(source);
        const from = row ? nodeById.get(source.slice(0, source.lastIndexOf('.'))) : undefined;
        const to = nodeById.get(target.slice(0, target.lastIndexOf('.')));
        if (!row || !from || !to || from.kind !== KEYS_KIND) continue;
        const r = Number(row[1]);
        const shift = 12 * (oldRowOctaves(from.old)[r - 1]! - ROW_OCTAVES[r - 1]!);
        const ownRows = Array.isArray(to.old.data.rows) && to.old.data.rows.length > 0;
        if (shift === 0 || ownRows) continue;
        const port = kinds.get(to.kind)?.in.find((p) => p.name === 'transpose');
        if (port) {
            // Within the input's bounds: what is past them is said, as the engine would clamp it.
            const wanted = Number(to.sets.get('transpose') ?? 0) + shift;
            const transpose = Math.min(port.max ?? Infinity, Math.max(port.min ?? -Infinity, wanted));
            to.sets.set('transpose', formatNumber(transpose));
            if (transpose !== wanted) {
                report.lost.push({ where: target, what: `row ${r} started on octave ${oldRowOctaves(from.old)[r - 1]}; its instrument's transpose stops at ${formatNumber(transpose)}, ${Math.abs(wanted - transpose)} semitones short` });
            }
        } else {
            report.lost.push({ where: target, what: `row ${r} started on octave ${oldRowOctaves(from.old)[r - 1]}; it plays from octave ${ROW_OCTAVES[r - 1]}` });
        }
    }

    // ---- the song ----------------------------------------------------------------
    let songLines: string[] = [];
    if (oldSong) {
        const carried = await carrySong({
            song: oldSong,
            kinds,
            made,
            wires,
            extra,
            nodeById,
            claim,
            free: (id) => !taken.has(id),
            ...(options.song ? { patchSong: options.song } : {}),
            transport: options.transport ?? null,
            ...(options.sound ? { sound: options.sound } : {}),
            lost: (where, what) => report.lost.push({ where, what }),
            added: (id, kind, why) => report.added.push({ id, kind, why }),
            keepBlob: (blob) => blobs.set(blob.hash, blob),
        });
        songLines = carried.lines;
        report.song = carried.carried;
    }

    // ---- the ops ---------------------------------------------------------------
    const all = [...made.values(), ...extra];
    // Each level is laid out by itself: the top, and inside each group what
    // stood in its container, at the places it had there.
    const levelOf = (old: OldNode) => containerOf(old)?.id ?? '';
    const boxes = new Map([...groups.values()].map((group) => [group.node.id, { kind: 'group', at: { ...group.node.position } }]));
    const levels = new Map<string, Array<{ kind: string; at: Position }>>();
    const onLevel = (level: string, item: { kind: string; at: Position }) => levels.set(level, [...(levels.get(level) ?? []), item]);
    for (const node of all) onLevel(groups.has(levelOf(node.old)) && made.get(node.old.id) === node ? levelOf(node.old) : '', node);
    for (const group of groups.values()) onLevel(groups.has(levelOf(group.node)) ? levelOf(group.node) : '', boxes.get(group.node.id)!);
    for (const items of levels.values()) spread(items, kinds);
    const top = levels.get('') ?? [];
    if (options.at && top.length) {
        const dx = options.at.x - Math.min(...top.map((node) => node.at.x));
        const dy = options.at.y - Math.min(...top.map((node) => node.at.y));
        for (const node of top) node.at = { x: node.at.x + dx, y: node.at.y + dy };
    }
    const place = (at: Position) => `x=${formatNumber(Math.round(at.x))} y=${formatNumber(Math.round(at.y))}`;
    const patch = [
        ...all.map((node) => [`node ${node.id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`)].join(' ')),
        ...[...wires].map(([target, source]) => `wire ${source} -> ${target}`),
    ];
    // An old keyboard's number (2 to 9, `assignedKey`) goes with it into its
    // place as `key`, on the top level where numbers are played, unless a
    // keyboard of the patch or an earlier one of this import already holds
    // it: then the page gives it the lowest free one, as it does a keyboard
    // that kept none, and the one that holds it keeps it.
    const keysTaken = new Set<number>(options.keysTaken ?? []);
    const keyOf = (node: NewNode) => {
        if (node.kind !== KEYS_KIND || (groups.has(levelOf(node.old)) && made.get(node.old.id) === node)) return '';
        const n = node.old.data.assignedKey;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < FIRST_KEYS_MODE || n > LAST_KEYS_MODE || keysTaken.has(n)) return '';
        keysTaken.add(n);
        return ` key=${n}`;
    };
    const layout = all.map((node) => `node ${node.id} place ${place(node.at)}${keyOf(node)}`);

    // ---- the groups, innermost first --------------------------------------------
    const lines: string[] = [];
    const done = new Set<string>();
    const newId = (old: string) => made.get(old)?.id ?? groups.get(old)?.id;
    // The ports panelPorts made, by container and old port: a container
    // outside leads to the one inside it through them.
    const exposed: Exposed = new Map();
    const make = (old: string, seen: Set<string>) => {
        const group = groups.get(old)!;
        if (done.has(old) || seen.has(old)) return;
        seen.add(old);
        for (const member of group.members) if (groups.has(member)) make(member, seen);
        done.add(old);
        const members = group.members.map(newId).filter((id): id is string => id !== undefined);
        const name = typeof group.node.data.displayName === 'string' ? group.node.data.displayName.trim() : '';
        lines.push([`group ${group.kind} ${group.id}`, ...members].join(' '));
        const at = boxes.get(old)!.at;
        const text = name && name !== 'Untitled' ? ` text=${quoteText(name)}` : '';
        if (members.length) lines.push(`layout set ${group.id}.x ${formatNumber(Math.round(at.x))}`, `layout set ${group.id}.y ${formatNumber(Math.round(at.y))}`, ...(text ? [`layout set ${group.id}.text ${quoteText(name)}`] : []));
        else lines.push(`layout node ${group.id} place ${place(at)}${text}`);
        lines.push(...panelPorts(group.node, group.kind, { project, made, groups, wires, kinds, exposed }, report));
        report.groups.push({ old, id: group.id, kind: group.kind, name: name || 'Untitled', members: members.length });
        if (project.format === 'workflow' && !members.length) {
            report.lost.push({ where: group.id, what: 'a workflow file keeps no record of what was inside a container: it comes as an empty group, and what was in it, if anything, is at the top' });
        }
    };
    for (const old of groups.keys()) make(old, new Set());
    return { patch, layout, groups: lines, routes, song: songLines, blobs: [...blobs.values()], report };
}

/** The panels of an old container whose ports a group's patch inside leads from. */
function panelsOf(container: OldNode): { inputs: Map<string, OldNode['ports'][number]>; outputs: Map<string, OldNode['ports'][number]> } {
    const inputs = new Map<string, OldNode['ports'][number]>();
    const outputs = new Map<string, OldNode['ports'][number]>();
    for (const port of container.ports) {
        const at = port.id.indexOf(':');
        if (at < 0 || port.id.slice(at + 1).startsWith('empty-')) continue;
        (port.direction === 'output' ? outputs : inputs).set(port.id, port);
    }
    return { inputs, outputs };
}

/**
 * The wires of an old project, each one that went through a container's
 * port made one wire from where it came to where it went inside (or out):
 * a group made of those nodes then finds the wires crossing its edge, and
 * makes them its ports.
 */
function throughContainers(project: OldProject, groups: ReadonlyMap<string, unknown>): OldWire[] {
    const isPanelOf = new Map<string, string>();
    for (const node of project.nodes) {
        if (node.type !== 'container') continue;
        for (const port of node.ports) {
            const at = port.id.indexOf(':');
            if (at > 0) isPanelOf.set(port.id.slice(0, at), node.id);
        }
    }
    const into = (port: string, depth: number): Array<{ node: string; port: string }> => {
        const at = port.indexOf(':');
        if (at < 0 || depth > 16) return [];
        const [panel, inner] = [port.slice(0, at), port.slice(at + 1)];
        return project.wires
            .filter((w) => w.sourceNodeId === panel && w.sourcePortId === inner)
            .flatMap((w) => (groups.has(w.targetNodeId) ? into(w.targetPortId, depth + 1) : [{ node: w.targetNodeId, port: w.targetPortId }]));
    };
    const outOf = (port: string, depth: number): Array<{ node: string; port: string }> => {
        const at = port.indexOf(':');
        if (at < 0 || depth > 16) return [];
        const [panel, inner] = [port.slice(0, at), port.slice(at + 1)];
        return project.wires
            .filter((w) => w.targetNodeId === panel && w.targetPortId === inner)
            .flatMap((w) => (groups.has(w.sourceNodeId) ? outOf(w.sourcePortId, depth + 1) : [{ node: w.sourceNodeId, port: w.sourcePortId }]));
    };
    const wires: OldWire[] = [];
    for (const wire of project.wires) {
        // A wire from a container's Inputs panel or into its Outputs panel is
        // the inside half of a wire through it, made whole below.
        if (isPanelOf.has(wire.sourceNodeId) || isPanelOf.has(wire.targetNodeId)) continue;
        const froms = groups.has(wire.sourceNodeId) ? outOf(wire.sourcePortId, 0) : [{ node: wire.sourceNodeId, port: wire.sourcePortId }];
        const tos = groups.has(wire.targetNodeId) ? into(wire.targetPortId, 0) : [{ node: wire.targetNodeId, port: wire.targetPortId }];
        for (const from of froms) {
            for (const to of tos) wires.push({ ...wire, sourceNodeId: from.node, sourcePortId: from.port, targetNodeId: to.node, targetPortId: to.port });
        }
    }
    return wires;
}

/** A port panelPorts made, by `<old container id>|<old port id>`: its name, what it carries and the value it was written with. */
type Exposed = Map<string, { name: string; spec: KindPort; written?: string }>;

/** What panelPorts reads of the whole import. */
interface PanelContext {
    project: OldProject;
    made: ReadonlyMap<string, NewNode>;
    groups: ReadonlyMap<string, { node: OldNode; id: string; kind: string; members: string[] }>;
    wires: ReadonlyMap<string, string>;
    kinds: ReadonlyMap<string, Kind>;
    exposed: Exposed;
}

/**
 * Whether something from outside a container reaches a port of it, through
 * the panels of the containers around it: a wire into an input from a node
 * that came along (or out of a container whose output something inside
 * gives), and from an output to such a node (or into a container whose
 * input leads somewhere). Only then does the group make that port of a wire.
 */
function reaches(ctx: PanelContext, container: string, port: string, side: 'in' | 'out', depth = 0): boolean {
    if (depth > 16) return false;
    const { project, made, groups } = ctx;
    const owner = (panel: string) => project.nodes.find((n) => n.type === 'container' && n.ports.some((p) => p.id.startsWith(`${panel}:`)))?.id;
    if (side === 'in') {
        return project.wires.some((w) => {
            if (w.targetNodeId !== container || w.targetPortId !== port) return false;
            if (made.has(w.sourceNodeId)) return true;
            if (groups.has(w.sourceNodeId)) return project.wires.some((inner) => inner.targetPortId === w.sourcePortId.slice(w.sourcePortId.indexOf(':') + 1) && inner.targetNodeId === w.sourcePortId.slice(0, w.sourcePortId.indexOf(':')));
            const around = owner(w.sourceNodeId);
            return around !== undefined && reaches(ctx, around, `${w.sourceNodeId}:${w.sourcePortId}`, 'in', depth + 1);
        });
    }
    return project.wires.some((w) => {
        if (w.sourceNodeId !== container || w.sourcePortId !== port) return false;
        if (made.has(w.targetNodeId)) return true;
        if (groups.has(w.targetNodeId)) return project.wires.some((inner) => inner.sourcePortId === w.targetPortId.slice(w.targetPortId.indexOf(':') + 1) && inner.sourceNodeId === w.targetPortId.slice(0, w.targetPortId.indexOf(':')));
        const around = owner(w.targetNodeId);
        return around !== undefined && reaches(ctx, around, `${w.targetNodeId}:${w.targetPortId}`, 'out', depth + 1);
    });
}

/** The new ids of the nodes that came along inside an old container, however deep. */
function madeInside(ctx: PanelContext, container: string, depth = 0): Set<string> {
    const found = new Set<string>();
    for (const member of ctx.groups.get(container)?.members ?? []) {
        const node = ctx.made.get(member);
        if (node) found.add(node.id);
        else if (depth < 16) for (const id of madeInside(ctx, member, depth + 1)) found.add(id);
    }
    return found;
}

/**
 * The ports of an old container that nothing outside reached: the group makes
 * a port of each wire that crossed it, but a port the old panel had with
 * nothing plugged in outside is made here, named by its label, when it led to
 * a node that came along, or to such a port of a container inside it.
 */
function panelPorts(container: OldNode, kind: string, ctx: PanelContext, report: ImportReport): string[] {
    const { project, made, groups, wires, kinds, exposed } = ctx;
    const lines: string[] = [];
    const { inputs, outputs } = panelsOf(container);
    // Names taken by this kind's ports so far: those the group makes of the
    // wires that cross it, after what they lead to (`audio`, `<node>_audio`),
    // are kept from the ports made here, which would take their place.
    const named: Kind = { id: kind, dir: null, in: [], out: [] };
    const inside = madeInside(ctx, container.id);
    for (const [target, source] of wires) {
        const [to, input] = splitRef(target);
        const [from, output] = splitRef(source);
        const reserve = (side: KindPort[], node: string, port: string) => {
            for (const name of [port, `${node}_${port}`]) side.push({ name: name.replace(/\./g, '_'), flow: 'value', type: 'number' });
        };
        if (inside.has(to) && !inside.has(from)) reserve(named.in, to, input);
        if (inside.has(from) && !inside.has(to)) reserve(named.out, from, output);
    }
    const label = (port: OldNode['ports'][number]) => port.name?.trim() || 'port';
    for (const [id, port] of inputs) {
        if (reaches(ctx, container.id, id, 'in')) continue;
        const [panel, inner] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
        const leads: Array<{ ref: string; spec: KindPort; written?: string }> = [];
        for (const wire of project.wires) {
            if (wire.sourceNodeId !== panel || wire.sourcePortId !== inner) continue;
            const deeper = groups.get(wire.targetNodeId);
            const through = deeper ? exposed.get(`${wire.targetNodeId}|${wire.targetPortId}`) : undefined;
            if (deeper && through) {
                leads.push({ ref: `${deeper.id}.${through.name}`, spec: through.spec, written: through.written });
                continue;
            }
            const to = made.get(wire.targetNodeId);
            const spec = to ? leadInput(kinds.get(to.kind), wire, project) : undefined;
            if (!to || !spec || wires.has(`${to.id}.${spec.name}`)) continue;
            leads.push({ ref: `${to.id}.${spec.name}`, spec, written: to.sets.get(spec.name) });
        }
        const first = leads[0];
        const fit = leads.filter((lead) => first && lead.spec.flow === first.spec.flow && lead.spec.type === first.spec.type);
        if (!first) {
            if (project.wires.some((w) => w.sourceNodeId === panel && w.sourcePortId === inner)) report.lost.push({ where: `${oldName(container)} ${label(port)}`, what: 'the input led to nothing that came along, so the group has no such port' });
            continue;
        }
        const name = freePortName(named, 'in', label(port));
        named.in.push({ name, flow: first.spec.flow, type: first.spec.type });
        exposed.set(`${container.id}|${id}`, { name, spec: first.spec, written: first.written });
        lines.push(`inside ${kind} ${portLine('in', name, first.spec, fit.map((lead) => lead.ref), first.written)}`);
    }
    for (const [id, port] of outputs) {
        if (reaches(ctx, container.id, id, 'out')) continue;
        const [panel, inner] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
        const wire = project.wires.find((w) => w.targetNodeId === panel && w.targetPortId === inner);
        const deeper = wire ? groups.get(wire.sourceNodeId) : undefined;
        const through = deeper && wire ? exposed.get(`${wire.sourceNodeId}|${wire.sourcePortId}`) : undefined;
        let lead: { ref: string; spec: KindPort } | undefined;
        if (deeper && through) {
            lead = { ref: `${deeper.id}.${through.name}`, spec: through.spec };
        } else {
            const from = wire ? made.get(wire.sourceNodeId) : undefined;
            const said = wire ? [wire.type, from?.old.ports.find((p) => p.id === wire.sourcePortId)?.type].find((t) => t === 'audio' || t === 'control') : undefined;
            const spec = from && wire ? outputFor(kinds.get(from.kind), portWords(from.old, wire.sourcePortId), (said as Signal | undefined) ?? from.family ?? 'audio', from.sets.has('map')) : undefined;
            if (from && spec) lead = { ref: `${from.id}.${spec.name}`, spec };
        }
        if (!lead) continue;
        const name = freePortName(named, 'out', label(port));
        named.out.push({ name, flow: lead.spec.flow, type: lead.spec.type });
        exposed.set(`${container.id}|${id}`, { name, spec: lead.spec });
        lines.push(`inside ${kind} ${portLine('out', name, lead.spec, [lead.ref])}`);
    }
    return lines;
}

/** The input a wire from a container's Inputs panel led to: sound to a sound input, else notes, else a number. */
function leadInput(kind: Kind | undefined, wire: OldWire, project: OldProject): KindPort | undefined {
    if (!kind) return undefined;
    const toOld = project.nodes.find((n) => n.id === wire.targetNodeId);
    const said = [wire.type, portType(toOld, wire.targetPortId)].find((t) => t === 'audio' || t === 'control');
    // The socket it went to among those of its family: the second input of an
    // old Add or Subtract is `b`, as for an ordinary wire (`inputFor`).
    const socket = (fits: (p: KindPort) => boolean) => {
        const candidates = kind.in.filter(fits);
        if (wire.targetPortId === 'in-2') return candidates.find((p) => p.name === 'b') ?? candidates[1] ?? candidates[0];
        if (wire.targetPortId === 'in-1') return candidates.find((p) => p.name === 'a') ?? candidates[0];
        return candidates[0];
    };
    if (said !== 'control') {
        const sound = socket((p) => p.flow === 'stream');
        if (sound || said === 'audio') return sound;
    }
    return socket((p) => p.flow === 'event' && p.type === 'note') ?? socket((p) => p.flow === 'value' && p.type === 'number');
}

/** Numbers a hosted plugin node keeps in `data` that are not its parameters. */
const PLUGIN_BOOKKEEPING: ReadonlySet<string> = new Set(['latency', 'latencySamples', 'tailSeconds', 'bypass', 'volume', 'width', 'height']);

/** A parameter name as a port would have it: small letters, digits and `_`. */
function portName(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** What a node becomes: a kind and its constants, or the reason it cannot be one. */
type Planned = { kind: string; sets: Map<string, string>; lost: string[]; family?: 'audio' | 'control'; route?: string } | { why: string };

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
    const unnamed = effectWithoutId(node);
    if (node.pluginId || unnamed) {
        const pluginId = node.pluginId ?? '';
        if (unnamed === 'hosted' || pluginId.startsWith('host.plugin.')) {
            const desc = isRecord(node.data.hostedPluginDescriptor) ? node.data.hostedPluginDescriptor : {};
            const format = typeof desc.format === 'string' ? desc.format.toLowerCase() : 'clap';
            const uid = typeof desc.uid === 'string' ? desc.uid : '';
            const label = typeof desc.name === 'string' ? `${desc.name}${typeof desc.vendor === 'string' ? ` by ${desc.vendor}` : ''}` : pluginId || 'with no name';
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
        if (unnamed === 'agent' || pluginId.startsWith('ai.')) return { why: 'a node the agent wrote in Faust; the core\'s kinds are written in Rust, and Faust is not on the core' };
        if (pluginId.startsWith(CORE_PLUGIN_PREFIX)) {
            // A node made on the core and written back by this app's projection
            // (its generic face): its kind is its id, its inputs `data[<input>]`.
            const kind = pluginId.slice(CORE_PLUGIN_PREFIX.length);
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
            // Its rows are row1 to row3 and its pedal sustain, by the wires (`outputFor`).
            return plan('keys.in');
        }
        case 'midi':
        case 'midi-visual':
        case 'minilab-3':
        case 'minilab3-visual': {
            const channel = num(data.activeChannel);
            if (channel !== undefined && channel > 0) set('midi.in', 'channel', channel);
            if (type.startsWith('minilab')) {
                // The MiniLab preset: heard by its name, its knobs, faders and pads by its map.
                sets.set('name', quoteText('Minilab3'));
                sets.set('map', quoteText(MINILAB3_MAP));
            } else if (typeof data.deviceId === 'string' && data.deviceId) {
                lost.push('the MIDI device: the browser\'s id for it means nothing to the engine, so the node becomes the first device touched');
            }
            if (isRecord(data.learnedMappings) && Object.keys(data.learnedMappings).length) lost.push('the learned controls: touch them once and they are on the card');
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
            // Its own output device comes over when the engine lists the very
            // same one; a device that is not here is left out, and not said.
            const device = data.deviceId;
            const planned = plan(entry.kind);
            if (typeof device === 'string' && device !== 'default' && 'kind' in planned && options.outputs?.includes(device)) return { ...planned, route: device };
            return planned;
        }
        case 'effect': {
            const effect = typeof data.effectType === 'string' ? data.effectType : 'distortion';
            const entry = Object.hasOwn(OLD_EFFECTS, effect) ? OLD_EFFECTS[effect] : undefined;
            if (!entry) return { why: `an effect of the type ${effect}, which no core kind is` };
            const params = isRecord(data.params) ? data.params : {};
            for (const [setting, port] of Object.entries(entry.ports)) {
                const value = num(params[setting]);
                if (value !== undefined) set(entry.kind, port, value);
            }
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
            const reason = OLD_TYPES_WITHOUT_KIND[type] ?? OLD_TYPES_AS_PANEL[type];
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

/** The row (1 to 3) an old keyboard's port carried, by its id or name (`row-2`, `Row 2`), or 0. */
function rowOfPort(words: string): number {
    const match = /\brow[- ]?([1-3])\b/.exec(words);
    return match ? Number(match[1]) : 0;
}

/**
 * The octave each row of an old keyboard started on: its own, else what the
 * old engine played a keyboard saved without them from (4, 3 and 2), since
 * a restored node was not given its type's defaults.
 */
function oldRowOctaves(node: OldNode): readonly number[] {
    const own = node.data.rowOctaves;
    if (Array.isArray(own) && own.length === 3 && own.every((n) => typeof n === 'number' && Number.isFinite(n))) return own as number[];
    return [4, 3, 2];
}

/** The octave each row of a keys.in plays from, as the page plays it (`coreKeys.ROW_BASES`: C5, C4, C3). */
const ROW_OCTAVES = [5, 4, 3] as const;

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

function outputFor(kind: Kind | undefined, oldPort: string, signal: Signal, mapped = false): KindPort | undefined {
    if (!kind) return undefined;
    if (signal === 'audio') return kind.out.find((p) => p.flow === 'stream');
    // A keyboard's Row 1 to Row 3 are a keys.in's row1 to row3.
    const row = rowOfPort(oldPort);
    if (row) {
        const port = kind.out.find((p) => p.name === `row${row}`);
        if (port) return port;
    }
    // A MiniLab's knob, fader or pad is the output its map gives (`knob-3` -> `k3`).
    const control = mapped ? /\b(knob|fader|pad)-(\d)\b/.exec(oldPort) : null;
    if (control) {
        const port = kind.out.find((p) => p.name === `${control[1]![0]}${control[2]}`);
        if (port) return port;
    }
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

