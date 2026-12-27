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
 * - every node this file projects sits at its level's top (`parentId` null);
 *   what is inside groups is put under its holder by `coreGroups.ts`.
 */

import { fromCards } from './cards';
import { isKeptFree } from './keptFree';
import { KEYS_KIND, keysModes, newKeysMode, unkeptMode } from './keysModes';
import { emptyCard } from './emptyCard';
import { faceInputs, onGenericFace } from './faceInputs';
import { LIVE_FACES, PICTURE_HEIGHT, VOICE_FAMILIES, folded, isSocketOnly, liveFaceOf, panelShows, voiceFamilyOf } from './liveFaces';
import { isMappedOutput } from '../midi/controls';
import { shownName } from '../midi/devices';
import { MACHINE } from './machines';
import { DRUM_KITS, RECORDED, recordedOf, type Choice } from './recorded';
import { hiddenOutputCount } from './shownOutputs';
import { hiddenInputCount } from './shownInputs';
import { LAMPS } from './lamps';
import { familyOf, generatorOf, JOB_OUTPUTS, shapeRatio } from './corePictures';
import { isPluginParam, paramLabel, PLAYED_ALONG, pluginFaceParams } from './corePlugins';
import type { Connection, ConnectionType, GraphNode, NodeCategory, NodeDefinition, NodeType, PortDefinition, Position } from '../engine/types';
import { KNOBS_IN_A_ROW } from '../components/params/paramModel';
import { useLibraryStore } from '../store/libraryStore';
import type { ParamDecl } from '../engine/manifest';
import { getNodeDefinition } from '../engine/registry';
import { faceData, faceForKind, faceValues, facesForType, ownedKeys, type FaceEntry } from './faces';
import { formatNumber, parseConst, printConst, quoteText, splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';
import { dialWords, isKey, leastWord, portWords } from './portWords';
import { songCalled } from './coreLibrary';
import { parseBlobRef } from './coreLive';
import { PLAYER } from './playsAtOnce';
import { backstage, isGroupNode, isSoundTrack, throughCables, TRACK_KIND } from './backstage';
import { mixesOf, wayTo } from './faderLast';
import { jointsOf, SWAY_KIND, tidyLines, wireLines } from './joins';
import { hearLines } from './hearYourself';
import { AUDIO_IN_KIND, CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_MIC_TRACK_KEY, CORE_MIC_UNHEARD_KEY, CORE_PLUGIN_PREFIX, CORE_SWAYS_KEY, corePortName, OUTPUT_SOCKET_SUFFIX, type MicTrack, type Sway } from './nodeKeys';

export { CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_PLUGIN_PREFIX, corePortName };

interface KindValueInput {
    readonly port: KindPort;
    readonly mode: 'number' | 'text' | 'colour' | 'bytes';
}

interface KindPortMaps {
    readonly inByName: ReadonlyMap<string, KindPort>;
    readonly outByName: ReadonlyMap<string, KindPort>;
    readonly inNames: ReadonlySet<string>;
    readonly inPorts: readonly PortDefinition[];
    readonly outPorts: readonly PortDefinition[];
    readonly staticPorts: readonly PortDefinition[] | null;
    readonly hasFromInputs: boolean;
    readonly isGenerator: boolean;
    readonly category: NodeCategory;
    readonly cardTitle: string;
    readonly title: string;
    readonly valueInputs: readonly KindValueInput[];
}

const kindPortCache = new WeakMap<Kind, KindPortMaps>();

/** O(1) lookup tables and static port definitions for a kind, cached by Kind identity. */
function kindPorts(kind: Kind): KindPortMaps {
    let cached = kindPortCache.get(kind);
    if (!cached) {
        const inByName = new Map<string, KindPort>();
        const inNames = new Set<string>();
        const valueInputs: KindValueInput[] = [];
        let hasFromInputs = false;
        for (const port of kind.in) {
            inByName.set(port.name, port);
            inNames.add(port.name);
            if (port.from) hasFromInputs = true;
            if (isNumberInput(port)) valueInputs.push({ port, mode: 'number' });
            else if (isTextInput(port)) valueInputs.push({ port, mode: 'text' });
            else if (isColourInput(port)) valueInputs.push({ port, mode: 'colour' });
            else if (isBytesInput(port)) valueInputs.push({ port, mode: 'bytes' });
        }
        const outByName = new Map<string, KindPort>();
        for (const port of kind.out) outByName.set(port.name, port);
        const inPorts: PortDefinition[] = kind.in.map((port): PortDefinition => ({
            id: port.name,
            name: portWords(port.name),
            type: connectionTypeOf(port),
            direction: 'input',
        }));
        const outPorts: PortDefinition[] = kind.out.map((port): PortDefinition => ({
            id: outputSocketId(port.name, inNames),
            name: portWords(port.name),
            type: connectionTypeOf(port),
            direction: 'output',
        }));
        const isGenerator = Boolean(generatorOf(kind));
        const staticPorts = !hasFromInputs && !isGenerator && kind.id !== TRACK_KIND ? [...inPorts, ...outPorts] : null;
        cached = {
            inByName,
            outByName,
            inNames,
            inPorts,
            outPorts,
            staticPorts,
            hasFromInputs,
            isGenerator,
            category: categoryOf(kind),
            cardTitle: cardName(kind),
            title: kindTitle(kind),
            valueInputs,
        };
        kindPortCache.set(kind, cached);
    }
    return cached;
}

/** Precomputed single-pass indices shared across one `projectGraph` call. */
interface ProjectionIndex {
    readonly driven: Map<string, Record<string, string>>;
    readonly readOutputs: Set<string>;
    readonly uniqueByKind: Map<string, string | null>;
    readonly joints: Map<string, string>;
    readonly swayOutCount: Map<string, number>;
    micTracks?: Map<string, MicTrack>;
    unknownPorts?: Map<string, { ins: Set<string>; outs: Set<string> }>;
}

function buildProjectionIndex(model: CoreModel): ProjectionIndex {
    const driven = new Map<string, Record<string, string>>();
    const readOutputs = new Set<string>();
    const swayOutCount = new Map<string, number>();
    for (const [to, from] of model.patch.wires) {
        readOutputs.add(from);
        const [node, port] = splitRef(to);
        let inputs = driven.get(node);
        if (!inputs) driven.set(node, (inputs = {}));
        inputs[port] = from;
        const [fromNode] = splitRef(from);
        if (model.patch.nodes.get(fromNode)?.kind === SWAY_KIND) {
            swayOutCount.set(fromNode, (swayOutCount.get(fromNode) ?? 0) + 1);
        }
    }
    const uniqueByKind = new Map<string, string | null>();
    for (const [id, node] of model.patch.nodes) {
        uniqueByKind.set(node.kind, uniqueByKind.has(node.kind) ? null : id);
    }
    return { driven, readOutputs, uniqueByKind, joints: jointsOf(model.patch), swayOutCount };
}

function micTracksOf(model: CoreModel, index: ProjectionIndex): ReadonlyMap<string, MicTrack> {
    if (!index.micTracks) {
        const tracks = new Map<string, MicTrack>();
        for (const [to, from] of model.patch.wires) {
            const [id, port] = splitRef(to);
            if (port !== 'sound') continue;
            const input = splitRef(from)[0];
            if (tracks.has(input)) continue;
            const track = model.patch.nodes.get(id);
            if (track?.kind === TRACK_KIND && !isGroupNode(model.patch, id, index.joints)) {
                tracks.set(input, { id, live: Number(track.sets.get('monitor') ?? 1) >= 0.5 });
            }
        }
        index.micTracks = tracks;
    }
    return index.micTracks;
}

function unknownPortsOf(model: CoreModel, index: ProjectionIndex): ReadonlyMap<string, { ins: Set<string>; outs: Set<string> }> {
    if (!index.unknownPorts) {
        const byNode = new Map<string, { ins: Set<string>; outs: Set<string> }>();
        const entry = (id: string) => {
            let found = byNode.get(id);
            if (!found) byNode.set(id, (found = { ins: new Set(), outs: new Set() }));
            return found;
        };
        for (const [to, from] of model.patch.wires) {
            const [toNode, toPort] = splitRef(to);
            const [fromNode, fromPort] = splitRef(from);
            entry(toNode).ins.add(toPort);
            entry(fromNode).outs.add(fromPort);
        }
        index.unknownPorts = byNode;
    }
    return index.unknownPorts;
}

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

/** What moves the dials of a node around where they are, by input, out of what is wired into it. */
function swaysOf(model: CoreModel, overlay: CoreOverlay, kind: string, driven: Readonly<Record<string, string>>): Record<string, Sway> | null {
    const spec = model.kinds.get(kind);
    const inByName = spec ? kindPorts(spec).inByName : undefined;
    const sways = Object.entries(driven).flatMap(([port, from]) => {
        const [node] = splitRef(from);
        if (model.patch.nodes.get(node)?.kind !== SWAY_KIND) return [];
        const { min = -Infinity, max = Infinity } = inByName?.get(port) ?? {};
        return [[port, { node, depth: numberOf(model, overlay, node, 'depth'), rest: numberOf(model, overlay, node, 'rest'), min, max }] as const];
    });
    return sways.length ? Object.fromEntries(sways) : null;
}

/** Whether a face edits an input as text or as a colour (the generic face's rows). */
export const isTextInput = (port: KindPort) => port.flow === 'value' && port.type === 'text';
export const isColourInput = (port: KindPort) => port.flow === 'value' && port.type === 'colour';
/** A `bytes` input: it holds a `blob:<hash>[:name]` constant, or nothing. */
export const isBytesInput = (port: KindPort) => port.flow === 'value' && port.type === 'bytes';

/** The colour an input holds: its constant, or the kind's default. */
function colourOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: KindPort): [number, number, number, number] {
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
function textOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: KindPort): string {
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
    /** The song beside the patch, for what its tracks are called. */
    song?: CoreDoc;
    /** The kind this is the inside of; none at the top. */
    within?: string;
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


/** Whether an input holds a number a face can turn. */
export function isNumberInput(port: KindPort): boolean {
    return port.flow === 'value' && port.type === 'number';
}

/** Whether a face draws a number as a dial: it has two ends, and is no choice. */
export const isDial = (port: KindPort): boolean => isNumberInput(port) && !port.choices && port.min !== undefined && port.max !== undefined;

/** The trigger inputs a face offers a button for: event triggers that follow nothing. `resume` is the engine's, after a crash (`core/docs/kinds.md`). */
export function triggerInputs(kind: Kind): KindPort[] {
    return kind.in.filter((port) => port.flow === 'event' && port.type === 'trigger' && !port.from && port.name !== 'resume');
}

/**
 * The output an input follows without a wire, as `node.port`: an input whose
 * kind says `from=<kind>.<output>`, with nothing wired or set into it, in a
 * patch with exactly one node of that kind (`core/docs/kinds.md`, "Ports"). With
 * none it is as an unwired input; with two or more it must be wired. Where the
 * name is an input of that node, what goes into it is followed.
 */
function followedOutput(model: CoreModel, id: string, port: KindPort, uniqueByKind?: ReadonlyMap<string, string | null>): string | undefined {
    if (!port.from) return undefined;
    const node = model.patch.nodes.get(id);
    if (!node || node.sets.has(port.name) || model.patch.wires.has(`${id}.${port.name}`)) return undefined;
    const at = port.from.lastIndexOf('.');
    if (at <= 0) return undefined;
    const kind = port.from.slice(0, at);
    if (uniqueByKind) {
        const found = uniqueByKind.get(kind);
        return found ? `${found}.${port.from.slice(at + 1)}` : undefined;
    }
    let found: string | undefined;
    for (const [other, made] of model.patch.nodes) {
        if (made.kind !== kind) continue;
        if (found !== undefined) return undefined;
        found = other;
    }
    return found === undefined ? undefined : `${found}.${port.from.slice(at + 1)}`;
}

/** The socket an output is on the canvas. */
function outputSocketId(name: string, inputs: ReadonlySet<string>): string {
    return inputs.has(name) ? `${name}${OUTPUT_SOCKET_SUFFIX}` : name;
}

/**
 * The ports of a node, with ids unique on the node (see {@link corePortName}).
 * A node whose kind is unknown gets the ports its wires name.
 */
function portsOf(model: CoreModel, id: string, index?: ProjectionIndex): PortDefinition[] {
    const node = model.patch.nodes.get(id);
    const kind = node ? model.kinds.get(node.kind) : undefined;
    if (kind) {
        const meta = kindPorts(kind);
        if (meta.staticPorts) return meta.staticPorts as PortDefinition[];
        // The timeline keeps a track's time, and its header arms it and sets its mix.
        if (kind.id === TRACK_KIND && isSoundTrack(model.patch, id, index?.readOutputs)) {
            const out: PortDefinition[] = [];
            for (let i = 0; i < kind.out.length; i++) {
                const port = kind.out[i]!;
                if (port.name === 'audio' || ((port.name === 'start' || port.name === 'stop' || port.name === 'recording') && readsOutput(model, `${id}.${port.name}`, index?.readOutputs))) {
                    out.push({ id: port.name, name: portWords(port.name), type: connectionTypeOf(port), direction: 'output' });
                }
            }
            return out;
        }
        const result: PortDefinition[] = [];
        for (let i = 0; i < kind.in.length; i++) {
            const port = kind.in[i]!;
            const base = meta.inPorts[i]!;
            if (!port.from) {
                result.push(base);
            } else {
                const follows = followedOutput(model, id, port, index?.uniqueByKind);
                result.push(follows ? { ...base, follows } : base);
            }
        }
        if (!meta.isGenerator) {
            for (let i = 0; i < meta.outPorts.length; i++) result.push(meta.outPorts[i]!);
        } else {
            for (let i = 0; i < kind.out.length; i++) {
                const port = kind.out[i]!;
                // The Picture card shows a job's busy and progress as its wash and pill: their sockets only once read.
                if (!JOB_OUTPUTS.has(port.name) || readsOutput(model, `${id}.${port.name}`, index?.readOutputs)) {
                    result.push(meta.outPorts[i]!);
                }
            }
        }
        return result;
    }
    let ins: Set<string>;
    let outs: Set<string>;
    if (index) {
        const found = unknownPortsOf(model, index).get(id);
        ins = found?.ins ?? new Set<string>();
        outs = found?.outs ?? new Set<string>();
    } else {
        ins = new Set<string>();
        outs = new Set<string>();
        for (const [to, from] of model.patch.wires) {
            if (splitRef(to)[0] === id) ins.add(splitRef(to)[1]);
            if (splitRef(from)[0] === id) outs.add(splitRef(from)[1]);
        }
    }
    return [
        ...[...ins].map((name): PortDefinition => ({ id: name, name: portWords(name), type: 'universal', direction: 'input' })),
        ...[...outs].map((name): PortDefinition => ({ id: outputSocketId(name, ins), name: portWords(name), type: 'universal', direction: 'output' })),
    ];
}

/** Whether a wire reads an output (`node.output`). */
function readsOutput(model: CoreModel, ref: string, readOutputs?: ReadonlySet<string>): boolean {
    if (readOutputs) return readOutputs.has(ref);
    for (const from of model.patch.wires.values()) if (from === ref) return true;
    return false;
}

/** The constant text an input holds now: the overlay's, then the patch's. */
function constantOf(model: CoreModel, overlay: CoreOverlay | undefined, id: string, port: string): string | undefined {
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
    const kind = node ? model.kinds.get(node.kind) : undefined;
    const spec = kind ? kindPorts(kind).inByName.get(port) : undefined;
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
        const least = leastWord(kind.id, port.name);
        // From nothing to all of it, with no unit, is a part of a whole. A plugin says its own numbers its own way.
        const reads = isKey(kind.id, port.name) ? 'key' as const : !kind.plugin && !port.unit && !port.step && !port.choices && port.min === 0 && port.max === 1 ? 'percent' as const : undefined;
        // `valueText` is a plugin's own fixed text, not a format; the unit is shown after the number.
        return {
            id: index, name: port.name, min, max, default: Math.min(max, Math.max(min, fallback)),
            // A plugin's `w` is not our width: its names are only spaced, as in More.
            shownAs: kind.plugin ? paramLabel(port.name) : dialWords(kind.id, port.name),
            ...(port.unit ? { suffix: port.unit } : {}),
            ...(port.step ? { step: port.step } : {}),
            ...(port.choices ? { choices: port.choices } : {}),
            ...(least ? { least } : {}),
            ...(reads ? { reads } : {}),
            ...(isDial(port) || port.choices ? {} : { open: true }),
        };
    });
}

/** A category for a kind, by what it does with sound. */
export function categoryOf(kind: Kind | undefined): NodeCategory {
    if (!kind) return 'utility';
    if (kind.id === 'audio.out' || kind.id === 'audio.cue' || kind.id === 'audio.recorder' || kind.id === 'video.out' || kind.id === LAMPS) return 'output';
    if (kind.id === 'audio.in' || kind.id === 'keys.in' || kind.id === 'midi.in' || kind.id === 'video.in') return 'input';
    // A control kind gives numbers and triggers: the transport's `phase` is a
    // stream, but it is a clock to follow, not a sound to hear.
    if (kind.id.startsWith('ctl.')) return 'utility';
    // A generator is a Picture, and so is a photo: their cards show no chip. `picture.out` and the other picture kinds stay utilities.
    if (generatorOf(kind) || kind.id === 'picture.file') return 'picture';
    const streamIn = kind.in.some((p) => p.flow === 'stream');
    const streamOut = kind.out.some((p) => p.flow === 'stream');
    if (kind.converts) return 'routing';
    if (streamIn && streamOut) return 'effects';
    if (streamOut) return 'instruments';
    return 'utility';
}

/**
 * The one name of each kind whose last word alone says too little, or says
 * what another kind is called: the field offers it and its card has it.
 */
export const KIND_NAMES: Readonly<Record<string, string>> = {
    ...fromCards((card) => card.name),
};

/** A short name a person reads: `audio.filter` -> `Filter`, `midi.in` -> `MIDI in`. */
export function kindLabel(kind: string): string {
    const named = KIND_NAMES[kind] ?? recordedOf(kind)?.name;
    if (named) return named;
    // A group the group command made: `group.3` -> `Group 3`.
    if (/^group\.\d+$/.test(kind)) return `Group ${kind.slice('group.'.length)}`;
    const last = kind.split('.').pop() ?? kind;
    return portWords(last);
}

/** The name a person reads for a kind: a plugin's own name, else {@link kindLabel}. */
export function kindTitle(kind: Kind): string {
    if (kind.comfyui?.title) return kind.comfyui.title;
    // A generator is a Picture, named by what a person knows it as (plan decision 3).
    if (!kind.plugin && generatorOf(kind)) return `Picture · ${familyOf(kind.id).name}`;
    return kind.plugin?.name || kindLabel(kind.id);
}

const INSTRUMENT_WORDS: ReadonlySet<string> = new Set(RECORDED.map(({ kind }) => kind.split('.').pop()!));
const idWords = new WeakMap<ReadonlyMap<string, Kind>, Set<string>>();

/**
 * The name in a node's id, where somebody chose one: the `bass` an assistant or
 * a file wrote is "Bass". An id made from a kind's last word (`poly2`), one that
 * is no word (`fx1`, `gen_ref`), and a plugin, which has a name, give none. That of
 * a recorded instrument (`piano`) says nothing on a recorded one, whatever it
 * plays now, and is a name on any other: a synth can be the bass.
 */
export function chosenName(kinds: ReadonlyMap<string, Kind>, kind: Kind | undefined, id: string): string | undefined {
    const [, words, number] = id.match(/^([a-z]+(?:-[a-z]+)*)-?(\d*)$/i) ?? [];
    if (!words || words.length < 3 || !/[aeiouy]/i.test(words) || !kind || kind.plugin) return undefined;
    let made = idWords.get(kinds);
    if (!made) idWords.set(kinds, made = new Set([...kinds.keys(), 'x.node', 'x.group'].filter((one) => !recordedOf(one)).map((one) => one.split('.').pop()!.toLowerCase())));
    if (made.has(words.toLowerCase()) || (recordedOf(kind.id) && INSTRUMENT_WORDS.has(words.toLowerCase()))) return undefined;
    const said = words.replace(/-/g, ' ');
    return `${said.charAt(0).toUpperCase()}${said.slice(1)}${number ? ` ${number}` : ''}`;
}

/** What the song calls the track `id`. */
function trackName(song: CoreDoc | undefined, id: string): string | undefined {
    const track = song?.nodes.get(id);
    const name = track?.kind === 'track' ? parseConst(track.sets.get('name') ?? '') : undefined;
    return name?.type === 'text' ? name.value : undefined;
}

/** The name a person gave a node: the text of its place. */
export function givenName(layout: CoreDoc, id: string): string | undefined {
    const text = layout.nodes.get(id)?.sets.get('text');
    if (text === undefined) return undefined;
    try {
        const value = parseConst(text);
        return value.type === 'text' && value.value ? value.value : undefined;
    } catch {
        return undefined;
    }
}

/** What a card of this kind is called while nobody named it. A generator's is a Picture; its mark says which. A workflow has a name of its own. */
const cardName = (kind: Kind): string => (generatorOf(kind) && !kind.comfyui ? 'Picture' : kindTitle(kind));

/** The definition a generic face is registered with: `AutoParamPanel` over the kind's number inputs. */
export function genericDefinition(kind: Kind): NodeDefinition {
    return {
        type: 'effect',
        category: categoryOf(kind),
        name: cardName(kind),
        ui: 'auto',
        params: kindParams(kind),
        dimensions: { width: 200, height: genericHeight(kind) },
        // A kind made of a patch is gone into like a container (`coreGroups.ts`), but
        // not a shipped one: nothing in there can be changed, so its card comes close.
        canEnter: Boolean(kind.patch) && !kind.shipped,
    };
}

/** What one more socket adds to the height of a card. */
const SOCKET_ROW = 32;
/** What the socket under a dial adds to it. */
const DIAL_SOCKET = 10;
/** How tall a row of knobs is, three to a row of a 200 px card. */
const KNOB_ROW = 95;

/** How tall the generic panel draws `count` dials (`AutoParamPanel`). */
export const paramsHeight = (count: number): number => KNOB_ROW * Math.ceil(count / 3);

/** The height of the live outputs list under a face (`CoreOutputs`). */
function outputsHeight(kind: Kind | undefined): number {
    // What a live panel shows itself has no readout (`PANEL_OUTPUTS`).
    const shown = kind?.out.filter((port) => port.flow === 'value' && !isMappedOutput(kind.id, port.name) && !panelShows(kind.id, port.name) && !(kind.clock === 'job' && JOB_OUTPUTS.has(port.name))).length ?? 0;
    // A picture output is a thumbnail, about 64 px tall (`CoreOutputs`).
    const pictures = kind?.out.filter((port) => port.flow === 'value' && port.type === 'picture').length ?? 0;
    return shown ? 14 + 22 * shown + 48 * pictures : 0;
}

/**
 * About how tall the generic face draws a kind once it is opened, so it covers
 * no other then either: the header, a row for each socket the face has no
 * control for, its controls as the panel lays them out, the outputs, the
 * padding. Only the page's own layout uses it (`settle`), to keep cards it
 * places from covering each other.
 */
function genericHeight(kind: Kind, wired: Iterable<string> = []): number {
    // A plugin shows its first few parameters, the rest are in More (`pluginFaceParams`).
    const params = kind.plugin ? pluginFaceParams(kind, [], {}) : null;
    const drawn = faceInputs(kind, params);
    // Of the others a fresh node hides those its kind shows only once they are of use (`shownInputs.ts`); a wired one shows.
    const more = params ? kind.in.filter((port) => isPluginParam(kind, port) && !params.has(port.name)).length : 0;
    const sockets = kind.in.length - more - drawn.size - hiddenInputCount(kind.id, wired, kind);
    const face = kind.in.filter((port) => onGenericFace(kind, port, params));
    const dials = (inFold: boolean) => paramsHeight(face.filter((port) => isDial(port) && folded(kind.id, port.name) === inFold).length);
    const triggers = face.filter((port) => port.flow === 'event').length;
    const rows = face.filter((port) => !isDial(port)).length - triggers;
    // Trigger buttons wrap, about three to a row of a 200 px card.
    return 40 + 32 * Math.max(1, sockets, kind.out.length - hiddenOutputCount(kind)) + dials(false) + dials(true) + 36 * rows + 32 * Math.ceil(triggers / 3) + outputsHeight(kind) + 24;
}

/**
 * About how big the Picture card draws (`CorePictureCard.tsx`): a square
 * frame 296 px wide, the takes strip under it for a job, the row of
 * reference slots when the kind takes pictures, the words and Make, the
 * shapes and More, and above the frame the sockets of what a wire drives
 * other than a reference (a reference's socket is its slot). The picture's
 * own sockets (`picture`, `said`) sit on the frame's right edge and take no
 * row. The takes strip shows from a node's second take on; it is counted
 * here for every job, so a card laid out before its takes is not covered
 * when they come.
 */
function pictureCardSize(kind: Kind, wired: readonly string[]): { width: number; height: number } {
    const generator = generatorOf(kind)!;
    const isImage = (port: string) => generator.images.some((image) => image.name === port);
    const sockets = wired.filter((port) => !isImage(port)).length;
    // A row of sockets is 32 px a socket, and the 12 px gap under it.
    const socketRows = sockets ? 32 * sockets + 12 : 0;
    const slots = generator.images.length ? PICTURE_SLOT_ROW : 0;
    const takes = generator.job ? PICTURE_TAKES_ROW : 0;
    return { width: 326, height: 40 + Math.round(296 / shapeRatio('square')) + takes + slots + 40 + 36 + socketRows + 22 * sockets + 25 };
}

/** The height the row of reference slots adds to the Picture card: a 32 px slot and the 8 px gap. */
export const PICTURE_SLOT_ROW = 40;
/** The height the takes strip adds to the Picture card: 40 px thumbnails (the ring drawn in the strip's own margin) and the 8 px gap. */
export const PICTURE_TAKES_ROW = 48;
/** A photo's card (`CorePhotoCard.tsx`), as drawn: a square frame 176 px wide in its card, under the header. */
export const PHOTO_CARD = { width: 206, height: 241 } as const;

/**
 * How big the cards of the built-in faces are drawn. Their registry
 * `dimensions` are the box their sockets are placed in, not this
 * (`utils/spawnPlacement.ts`).
 */
const DRAWN_FACES: Partial<Record<NodeType, { width: number; height: number }>> = {
    add: { width: 176, height: 193 },
    subtract: { width: 176, height: 193 },
    multiplier: { width: 190, height: 216 },
    pan: { width: 190, height: 228 },
    width: { width: 190, height: 228 },
    speaker: { width: 232, height: 312 },
};

/** The cards that are taller than the others until they are opened. */
const TALL_AT_REST: Record<string, number> = { ...fromCards((card) => card.tallAtRest), ...Object.fromEntries([...DRUM_KITS].map((kit) => [kit, 277])) };
/** The cards that are wider than their dials, for the words on them. */
const WIDE_AT_REST: Record<string, number> = { ...fromCards((card) => card.wideAtRest) };

/** How tall a card is that has no sound yet: its sockets and the place for one. */
const EMPTY_CARD_HEIGHT = 171;

/** The card of a track of sound: its wave, and one socket. */
export const SOUND_TRACK_CARD = { width: 260, height: 86 } as const;

/**
 * About how big a card is until it is opened ({@link nodeSize} is what it
 * takes then). `shown` are the sockets its cables have there (`restSockets`):
 * each past the first is a row more, and one of a dial that is kept folded
 * brings the dial out.
 */
export function restingSize(model: CoreModel, kindId: string, id?: string, shown?: { in: ReadonlySet<string>; out: ReadonlySet<string> }): { width: number; height: number } {
    const { width, height } = nodeSize(model, kindId, id);
    if (height === EMPTY_CARD_HEIGHT) return { width, height };
    const kind = model.kinds.get(kindId);
    if (kind?.patch && kindId.startsWith('group.') && shown) {
        const wired = id ? (drivenByNode(model).get(id) ?? {}) : {};
        const dials = dialsOutside(kind, wired);
        const turned = dials.some((name) => name in wired);
        return groupCard(dials.length, Math.max([...shown.in].filter((name) => !dials.includes(name)).length, shown.out.size), turned);
    }
    if ((kind?.patch && !LIVE_FACES[kindId]) || kindId.startsWith('picture.') || generatorOf(kind)) return { width, height };
    // Up to six dials of a card at rest stand in one row, those it keeps folded left out; a plugin's are those its face shows.
    const face = kind?.plugin && pluginFaceParams(kind, shown?.in ?? [], {});
    const numbers = faceForKind(kindId) ? [] : (kind?.in ?? []).filter((port) => (face ? face.has(port.name) : isDial(port) && onGenericFace(kind!, port)));
    const out = numbers.filter((port) => !folded(kindId, port.name)).length;
    const dials = out + numbers.filter((port) => folded(kindId, port.name) && shown?.in.has(port.name)).length;
    const drawn = kind && shown ? faceInputs(kind) : new Set<string>();
    const rows = Math.max(1, [...shown?.in ?? []].filter((port) => !drawn.has(port)).length, shown?.out.size ?? 0);
    const plain = kind && !kind.plugin && !faceForKind(kindId) && !(kindId in TALL_AT_REST) && (LIVE_FACES[kindId]?.extraHeight ?? PICTURE_HEIGHT) === PICTURE_HEIGHT ? plainAtRest(kind, dials) : undefined;
    return {
        width: Math.max(plain?.width ?? width, WIDE_AT_REST[kindId] ?? 0, dials > 3 && dials <= KNOBS_IN_A_ROW ? 32 + 78 * dials : 0),
        height: (plain?.height ?? Math.min(height, TALL_AT_REST[kindId] ?? 240)) + SOCKET_ROW * (rows - 1) + (dials && !out ? KNOB_ROW : 0) + (numbers.some((port) => shown?.in.has(port.name)) ? DIAL_SOCKET : 0),
    };
}

/**
 * A card at rest with no face of its own, as drawn: a row of sockets, the
 * picture it may have, its dials in one row or, when they are many, three to a row, under each other what chooses and
 * the numbers with no ends, and what it reads.
 */
function plainAtRest(kind: Kind, dials: number): { width: number; height: number } {
    const others = kind.in.filter((port) => onGenericFace(kind, port) && !isDial(port) && port.flow !== 'event' && !folded(kind.id, port.name)).length;
    const picture = LIVE_FACES[kind.id];
    return { width: picture?.width ?? (dials > KNOBS_IN_A_ROW ? 258 : 200), height: 93 + (picture ? PICTURE_HEIGHT - 4 : 0) + (dials > KNOBS_IN_A_ROW ? paramsHeight(dials) : dials ? 83 : 0) + 38 * others + outputsHeight(kind) };
}

/** The numbers a group's card has a dial for, as far as they can be told without reading what is inside (`groupDials`). */
const dialsOutside = (kind: Kind, wired: Readonly<Record<string, string>>): string[] =>
    kind.in.filter((port) => isNumberInput(port) && !(port.name in wired && (port.inside ?? [port.name]).every((lead) => PLAYED_ALONG.has(lead.split('.').at(-1)!)))).map(({ name }) => name);

/**
 * A group's card (`ContainerNode.css`), as drawn: its window, a row for each
 * socket past the first and one for every two dials, taller where a cable
 * turns one (`turned`).
 */
const groupCard = (dials: number, sockets: number, turned: boolean) => ({
    width: 220,
    height: 215 + SOCKET_ROW * Math.max(0, sockets - 1) + (88 + (turned ? DIAL_SOCKET : 0)) * Math.ceil(dials / 2),
});

/** How wide the generic face is with four dials in one row. */
const FOUR_DIALS = 366;

/**
 * About how big a node of a kind is drawn: the size the page's own layout
 * uses, and the Picture card when it puts a photo beside itself. `id` is the
 * node, when it is in the patch (what is wired into it can add rows); who
 * asks for many nodes reads the wires once and passes them as `driven`.
 */
export function nodeSize(model: CoreModel, kindId: string, id?: string, driven?: ReadonlyMap<string, Record<string, string>>, readOutputs?: ReadonlySet<string>): { width: number; height: number } {
    const face = faceForKind(kindId);
    const kind = model.kinds.get(kindId);
    // A group is drawn as a container card.
    if (kind?.patch && kind.id.startsWith('group.')) {
        const wired = id ? ((driven ?? drivenByNode(model)).get(id) ?? {}) : {};
        const dials = dialsOutside(kind, wired);
        return groupCard(dials.length, Math.max(kind.in.length - dials.length, kind.out.length), dials.some((name) => name in wired));
    }
    if (face) {
        const drawn = DRAWN_FACES[face.type];
        if (drawn) return { ...drawn };
        const dims = getNodeDefinition(face.type).dimensions;
        return { width: dims?.width ?? 200, height: (dims?.height ?? 150) + outputsHeight(kind) };
    }
    if (kindId === TRACK_KIND && id && isSoundTrack(model.patch, id, readOutputs)) return { ...SOUND_TRACK_CARD };
    const live = liveFaceOf(kind, kindId);
    const wiredInto = () => (id ? Object.keys((driven ?? drivenByNode(model)).get(id) ?? {}) : []);
    const node = id ? model.patch.nodes.get(id) : undefined;
    if (node && emptyCard(kindId, (port) => Boolean(node.sets.get(port)), wiredInto)) return { width: live?.width ?? 200, height: EMPTY_CARD_HEIGHT };
    const wired = wiredInto();
    if (generatorOf(kind)) return pictureCardSize(kind!, wired);
    if (kindId === 'picture.file') return { ...PHOTO_CARD };
    // The dial panel lays its dials in rows of three, about 78 px each; four stand in one row.
    const dials = kind?.plugin ? pluginFaceParams(kind, [], {}).size : kind ? kind.in.filter((port) => isDial(port) && !isSocketOnly(kindId, port.name)).length : 0;
    // A plugin's few stand in one row.
    const row = kind?.plugin && dials <= KNOBS_IN_A_ROW ? dials : Math.min(3, dials);
    return {
        width: Math.max(live?.width ?? 200, dials === 4 ? FOUR_DIALS : 32 + 78 * row),
        height: (kind ? genericHeight(kind, wired) : 120) + (live?.extraHeight ?? 0),
    };
}

export function placeOf(layout: CoreDoc, id: string): Position | undefined {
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

/** How tall the cards of a patch without a layout stand at least before more of them go beside, and the room between two of them. */
const [TALL, BESIDE, UNDER] = [1000, 70, 32];

/**
 * A place for every node the layout has none for: in columns along the wires,
 * under everything that has one, so nothing on the paper moves by itself
 * (`settle` in `canvas.js`). Mutates `auto`, and forgets nothing in it: a node
 * whose deletion or first move is undone is back where it was seen.
 */
export function settle(
    model: CoreModel,
    auto: Map<string, Position>,
    hidden: ReadonlySet<string> = new Set(),
    drivenArg?: ReadonlyMap<string, Record<string, string>>,
    readOutputs?: ReadonlySet<string>,
): void {
    const ids: string[] = [];
    const loose: string[] = [];
    for (const id of model.patch.nodes.keys()) {
        if (hidden.has(id)) continue;
        ids.push(id);
        if (!hasPlace(model, id) && !auto.has(id)) loose.push(id);
    }
    if (!loose.length) return;
    // The wires are read once for all the sizes, not once for each node.
    const driven = drivenArg ?? drivenByNode(model);
    const sizes = new Map(ids.map((id) => [id, nodeSize(model, model.patch.nodes.get(id)!.kind, id, driven, readOutputs)]));
    const unplaced = new Set(loose);
    const at = (id: string) => placeOf(model.layout, id) ?? auto.get(id) ?? { x: 0, y: 0 };
    const settled = ids.filter((id) => !unplaced.has(id));
    const top = settled.length ? Math.max(...settled.map((id) => at(id).y + sizes.get(id)!.height)) + 40 : 40;
    let x = settled.length ? Math.min(...settled.map((id) => at(id).x)) : 40;
    const depth = new Map<string, number>();
    const deep = (id: string, seen: Set<string>): number => {
        const known = depth.get(id);
        if (known !== undefined) return known;
        if (seen.has(id)) return 0;
        seen.add(id);
        // What is not shown, such as the level of a track, takes no column: what feeds it does.
        const feeds = Object.values(driven.get(id) ?? {}).map((from) => splitRef(from)[0]).filter((from) => unplaced.has(from) || hidden.has(from));
        const d = Math.max(-1, ...feeds.map((from) => deep(from, seen))) + (hidden.has(id) ? 0 : 1);
        depth.set(id, d);
        return d;
    };
    const columns: string[][] = [];
    for (const id of loose) (columns[deep(id, new Set())] ??= []).push(id);
    // As a screen is, wider than tall: what is too many for one column goes on beside it.
    const area = loose.reduce((sum, id) => sum + (sizes.get(id)!.width + BESIDE) * (sizes.get(id)!.height + UNDER), 0);
    const tall = Math.max(TALL, Math.sqrt(area / 2));
    for (const column of columns) {
        let [y, wide] = [top, 0];
        for (const id of column ?? []) {
            const { width, height } = sizes.get(id)!;
            if (y > top && y + height > top + tall) {
                x += wide + BESIDE;
                [y, wide] = [top, 0];
            }
            auto.set(id, { x, y });
            y += height + UNDER;
            wide = Math.max(wide, width);
        }
        if (wide) x += wide + BESIDE;
    }
}

/** Where a node is drawn: being dragged, then its place, then the page's own choice. */
export function positionOf(model: CoreModel, overlay: CoreOverlay, id: string): Position {
    return overlay.positions.get(id) ?? placeOf(model.layout, id) ?? overlay.auto.get(id) ?? { x: 0, y: 0 };
}

/** What the song of a player is called, on its card as on the shelf; or the machine a `midi.out` plays. */
function titleOf({ kind, sets }: { kind: string; sets: ReadonlyMap<string, string> }): string | undefined {
    if (kind === MACHINE) {
        const name = parseConst(sets.get('name') ?? '""');
        return name.type === 'text' && name.value ? shownName(name.value) : undefined;
    }
    const song = kind === PLAYER ? parseBlobRef(sets.get('song') ?? '') : null;
    return song ? songCalled(useLibraryStore.getState().items, song) : undefined;
}

/** The number a known port holds: its constant, or the port's default. */
function numberOfPort(model: CoreModel, overlay: CoreOverlay, id: string, port: KindPort): number {
    const written = constantOf(model, overlay, id, port.name);
    if (written !== undefined) {
        try {
            const value = parseConst(written);
            if (value.type === 'number') return value.value;
        } catch {
            // Fall through to the default.
        }
    }
    return typeof port.default === 'number' ? port.default : 0;
}

/** One projected node. */
function projectNode(
    model: CoreModel,
    overlay: CoreOverlay,
    id: string,
    index: ProjectionIndex,
): GraphNode | undefined {
    const node = model.patch.nodes.get(id);
    if (!node) return undefined;
    const kind = model.kinds.get(node.kind);
    const meta = kind ? kindPorts(kind) : undefined;
    const face = faceForKind(node.kind);
    const wired = index.driven.get(id) ?? {};
    const data: Record<string, unknown> = { [CORE_KIND_KEY]: node.kind, [CORE_DRIVEN_KEY]: wired };
    const sways = index.swayOutCount.size > 0 ? swaysOf(model, overlay, node.kind, wired) : null;
    if (sways) {
        data[CORE_SWAYS_KEY] = sways;
        // What moves a dial leaves it to the cable that turns it, where there is one.
        data[CORE_DRIVEN_KEY] = Object.fromEntries(Object.entries(wired).map(([port, from]) => {
            if (!(port in sways)) return [port, from];
            const swayId = sways[port]!.node;
            const heldAt = index.swayOutCount.get(swayId) === 1 ? `${swayId}.at` : `${id}.${port}`;
            return [port, model.patch.wires.get(heldAt) || from];
        }));
    }
    let type: NodeType = 'effect';
    let pluginId: string | undefined;
    let category: NodeCategory = meta ? meta.category : 'utility';
    if (face && kind) {
        type = face.type;
        category = getNodeDefinition(face.type).category;
        Object.assign(data, faceData(face, (port) => numberOf(model, overlay, id, port)));
    } else {
        // The generic face: AutoParamPanel over the kind's number inputs, read from `data[port]`.
        pluginId = `${CORE_PLUGIN_PREFIX}${node.kind}`;
        if (meta) {
            for (let i = 0; i < meta.valueInputs.length; i++) {
                const { port, mode } = meta.valueInputs[i]!;
                if (mode === 'number') data[port.name] = numberOfPort(model, overlay, id, port);
                else if (mode === 'text') data[port.name] = textOf(model, overlay, id, port);
                else if (mode === 'colour') data[port.name] = colourOf(model, overlay, id, port);
                // The constant as written; the face reads the hash and the name from it.
                else data[port.name] = node.sets.get(port.name) ?? '';
            }
        }
        // A kind the engine does not know shows the "missing plugin" badge.
        if (!kind) data.pluginLoadError = true;
    }
    const track = node.kind === AUDIO_IN_KIND ? (micTracksOf(model, index).get(id) ?? null) : null;
    if (track) data[CORE_MIC_TRACK_KEY] = track;
    else if (node.kind === AUDIO_IN_KIND && hearLines(model, new Set(), id)) data[CORE_MIC_UNHEARD_KEY] = true;
    const ui = overlay.ui.get(id);
    if (ui) Object.assign(data, ui);
    const projected: GraphNode = {
        id,
        type,
        category,
        position: positionOf(model, overlay, id),
        data,
        ports: portsOf(model, id, index),
        parentId: null,
        childIds: [],
        specialNodes: [],
    };
    if (pluginId) projected.pluginId = pluginId;
    const given = (node.kind === TRACK_KIND && trackName(model.song, id)) || givenName(model.layout, id);
    // A voice or a player nobody named is called by what it plays, anything else by what it is, also a plugin that is not here;
    // a card of an older face, which draws several kinds, by its kind.
    const itself = pluginId ? (meta ? meta.cardTitle : kindLabel(node.kind)) : face && meta ? meta.title : undefined;
    const name = given || (chosenName(model.kinds, kind, id) ?? (node.kind === 'audio.voice' ? VOICE_FAMILIES[voiceFamilyOf(Number(data.family))] : titleOf(node) ?? itself));
    if (name && (given || pluginId || name !== getNodeDefinition(type).name)) projected.name = name;
    if (given) projected.named = true;
    return projected;
}

/** The whole store slice for a patch and its layout, without what is shown elsewhere ({@link backstage}). */
export function projectGraph(model: CoreModel, overlay: CoreOverlay): GraphSlice {
    const index = buildProjectionIndex(model);
    const hidden = backstage(model.patch, model.layout, model.song, index.joints);
    settle(model, overlay.auto, hidden, index.driven, index.readOutputs);
    const nodes = new Map<string, GraphNode>();
    for (const id of model.patch.nodes.keys()) {
        if (hidden.has(id)) continue;
        const node = projectNode(model, overlay, id, index);
        if (node) nodes.set(id, node);
    }
    const connections = new Map<string, Connection>();
    const cable = (id: string, from: string, to: string, track?: string): void => {
        const [sourceNodeId, sourcePortId] = splitRef(from);
        const [targetNodeId, targetPortId] = splitRef(to);
        if (hidden.has(sourceNodeId) || hidden.has(targetNodeId)) return;
        const sourceKind = model.kinds.get(model.patch.nodes.get(sourceNodeId)?.kind ?? '');
        const sourcePorts = nodes.get(sourceNodeId)?.ports;
        // The cable starts at the output's socket, which may not be the core's name.
        let sourceSocket: string | undefined;
        if (sourcePorts) {
            for (let i = 0; i < sourcePorts.length; i++) {
                const p = sourcePorts[i]!;
                if (p.direction === 'output' && corePortName(p.id) === sourcePortId) {
                    sourceSocket = p.id;
                    break;
                }
            }
        }
        connections.set(id, {
            id,
            sourceNodeId,
            sourcePortId: sourceSocket ?? sourcePortId,
            targetNodeId,
            targetPortId,
            type: connectionTypeOf(sourceKind ? kindPorts(sourceKind).outByName.get(sourcePortId) : undefined),
            ...(track ? { track } : {}),
        });
    };
    for (const [to, from] of model.patch.wires) cable(to, from, to);
    for (const through of throughCables(model.patch, hidden, index.joints)) cable(through.id, through.from, through.to, through.track);
    return { nodes, connections, rootNodeIds: [...nodes.keys()] };
}

/** Structural equality for the plain data a projection makes: primitives, arrays, plain objects. */
function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
        return true;
    }
    if (Array.isArray(b)) return false;
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    let countA = 0;
    for (const key in recA) {
        if (!Object.prototype.hasOwnProperty.call(recA, key)) continue;
        countA++;
        if (!Object.prototype.hasOwnProperty.call(recB, key) || !sameValue(recA[key], recB[key])) return false;
    }
    let countB = 0;
    for (const key in recB) {
        if (Object.prototype.hasOwnProperty.call(recB, key)) countB++;
    }
    return countA === countB;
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
    const taken = (id: string) => model.patch.nodes.has(id) || model.layout.nodes.has(id) || reserved.has(id) || isKeptFree(id, model.within);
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
    const chosen = new Set(ids);
    // Two cables in a socket of a copy are two cables again: what adds them up comes along.
    const joints = jointsOf(model.patch);
    for (let more = true; more;) {
        more = false;
        for (const [id, to] of joints) if (!chosen.has(id) && chosen.has(splitRef(to)[0])) more = Boolean(chosen.add(id));
    }
    for (const id of chosen) {
        const node = model.patch.nodes.get(id);
        if (node) nodes.push({ id, kind: node.kind, sets: [...node.sets], at: { ...positionOf(model, overlay, id) } });
    }
    if (!nodes.length) return null;
    const copied = new Set(nodes.map((node) => node.id));
    const wires = [...model.patch.wires].filter(([to]) => copied.has(splitRef(to)[0])).map(([to, from]) => ({ from, to }));
    const seen = nodes.filter((node) => !joints.has(node.id));
    const corner = { x: Math.min(...seen.map((node) => node.at.x)), y: Math.min(...seen.map((node) => node.at.y)) };
    return { nodes, wires, corner };
}

/**
 * Make a copy again, moved by (dx, dy), as ONE edit: each node under a fresh
 * name (its own name without trailing digits, then the next free number), its
 * place, and the wires into it. A wire between two copies joins the copies; a
 * wire from outside comes from the same node as the original's, if that node is
 * still there (`again()` in `canvas.js`), and only when `sameLevel`: pasted into
 * another level, a node of that name there is another node.
 */
export function againLines(
    model: CoreModel,
    clip: CoreClip,
    dx: number,
    dy: number,
    reserved: ReadonlySet<string> = new Set(),
    sameLevel = true,
): { lines: string[]; names: Map<string, string> } {
    const names = new Map<string, string>();
    const claimed = new Set(reserved);
    const lines: string[] = [];
    const joints = jointsOf({ ...model.patch, nodes: new Map(clip.nodes.map((node) => [node.id, { kind: node.kind, sets: new Map(node.sets) }])), wires: new Map(clip.wires.map(({ from, to }) => [to, from])) });
    // A pasted keys.in is a new keyboard: the next free number, not the original's.
    const modes: number[] = [];
    for (const node of clip.nodes) {
        const name = freeName(model, node.id.replace(/\d+$/, '') || node.id, claimed);
        claimed.add(name);
        names.set(node.id, name);
        lines.push([`node ${name} ${node.kind}`, ...node.sets.map(([port, value]) => `${port}=${value}`)].join(' '));
        if (joints.has(node.id)) continue;
        const key = node.kind === KEYS_KIND ? newKeysMode(model, modes) : undefined;
        if (key !== undefined) modes.push(key);
        lines.push(`layout node ${name} place x=${round(node.at.x + dx)} y=${round(node.at.y + dy)}${key !== undefined ? ` key=${key}` : ''}`);
    }
    for (const wire of clip.wires) {
        const [source, output] = splitRef(wire.from);
        const [target, input] = splitRef(wire.to);
        // A wire from a node left behind is kept only on the level it was
        // copied from: on another, a node of that name is another node.
        if (!names.has(source) && (!sameLevel || !model.patch.nodes.has(source))) continue;
        lines.push(`wire ${names.get(source) ?? source}.${output} -> ${names.get(target)}.${input}`);
    }
    lines.push(...tidyLines(model.patch, lines, [...joints.keys()].map((id) => names.get(id)!)));
    // What adds two cables up is nothing to choose.
    for (const id of joints.keys()) names.delete(id);
    return { lines, names };
}

/** Clamp a number into an input's range, so a face's wider range is not refused. */
function clampToPort(kind: Kind | undefined, port: string, value: number): number {
    const spec = kind?.in.find((p) => p.name === port);
    let v = value;
    if (spec?.min !== undefined) v = Math.max(spec.min, v);
    if (spec?.max !== undefined) v = Math.min(spec.max, v);
    return v;
}

/**
 * What a new node starts with where the kind's own start would be a shock in
 * the middle of a song: a distortion raises what a synth plays by some 12 dB,
 * and with this the sound stays about as loud as it was.
 */
const STARTS: Readonly<Record<string, ReadonlyArray<readonly [port: string, value: number]>>> = {
    ...fromCards((card) => card.starts),
};
export const startSets = <Value>(kind: string, sets?: ReadonlyMap<string, Value>): ReadonlyMap<string, number | Value> => new Map<string, number | Value>([...(STARTS[kind] ?? []), ...(sets ?? [])]);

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
    texts: ReadonlyMap<string, string> = new Map(),
    called = kind,
): { id: string; lines: string[] } {
    const id = freeId(model, called, reserved);
    const spec = model.kinds.get(kind);
    const words = [
        ...[...startSets(kind, sets)].map(([port, value]) => `${port}=${formatNumber(clampToPort(spec, port, value))}`),
        ...[...texts].map(([port, text]) => `${port}=${quoteText(text)}`),
    ];
    return {
        id,
        lines: [
            [`node ${id} ${kind}`, ...words].join(' '),
            ...(position ? [`layout node ${id} place x=${round(position.x)} y=${round(position.y)}${kind === KEYS_KIND ? ` key=${newKeysMode(model)}` : ''}`] : []),
        ],
    };
}

/**
 * Wire an output into an input, beside the sounds or the notes that go in
 * there already ({@link wireLines}), or in the place of a value.
 */
export function connectLines(model: CoreModel, from: string, to: string, reserved: ReadonlySet<string> = new Set()): string[] {
    return wireLines(model.patch, model.kinds, from, to, (base) => freeName(model, base, reserved));
}

/** Remove nodes (and their places) and wires. Wires of removed nodes go with them. */
export function deleteLines(model: CoreModel, nodeIds: Iterable<string>, inputs: Iterable<string> = []): string[] {
    const gone = new Set([...nodeIds].filter((id) => model.patch.nodes.has(id)));
    // The pan and level of a track's mix have no card: they go with the instrument they were for, and the effects between.
    for (const mix of mixesOf(model.patch)) if (wayTo(model.patch, model.kinds, mix).every((id) => gone.has(id))) gone.add(mix.pan).add(mix.gain);
    const lines: string[] = [];
    for (const to of inputs) {
        if (!model.patch.wires.has(to)) continue;
        const from = model.patch.wires.get(to)!;
        if (gone.has(splitRef(to)[0]) || gone.has(splitRef(from)[0])) continue;
        lines.push(`unwire ${to}`);
    }
    // What was sung into a microphone stays: its track stands where the microphone was.
    for (const [to, from] of model.patch.wires) {
        const [track, port] = splitRef(to);
        const at = port === 'sound' ? model.layout.nodes.get(splitRef(from)[0]) : undefined;
        if (!at || !gone.has(splitRef(from)[0]) || gone.has(track) || hasPlace(model, track)) continue;
        lines.push(`layout node ${track} place x=${at.sets.get('x') ?? 0} y=${at.sets.get('y') ?? 0}`);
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
    // A keyboard's number goes into its place with it (`keysModes.ts`).
    const modes = keysModes(model);
    const key = (id: string) => {
        const n = unkeptMode(model, id, modes);
        return n === undefined ? '' : ` key=${n}`;
    };
    // A transport that is not shown gets none: its place would say that the person put it there.
    const hidden = backstage(model.patch, model.layout, model.song);
    for (const [id, { kind }] of model.patch.nodes) {
        if (positions.has(id) || hasPlace(model, id) || (kind === 'ctl.transport' && hidden.has(id))) continue;
        const at = positionOf(model, overlay, id);
        lines.push(`layout node ${id} place x=${round(at.x)} y=${round(at.y)}${key(id)}`);
    }
    for (const [id, at] of positions) {
        if (!model.patch.nodes.has(id)) continue;
        const [x, y] = [round(at.x), round(at.y)];
        if (hasPlace(model, id)) {
            lines.push(`layout set ${id}.x ${x}`, `layout set ${id}.y ${y}`);
            if (key(id)) lines.push(`layout set ${id}.key ${modes.get(id)}`);
        } else lines.push(`layout node ${id} place x=${x} y=${y}${key(id)}`);
    }
    return lines;
}

/**
 * Replace a node's kind, keeping its id: the core's own op, `kind <id> <kind>`.
 * The engine keeps the node's place, the constants and wires of the ports the
 * new kind has with the same flow and type, and the state the two share; it
 * tells every client `op kind ...` and then an `op unset` or `op unwire` for
 * each thing it dropped, and answers with the undo that puts it all back.
 */
export function swapLines(model: CoreModel, id: string, kind: string): string[] | Refusal {
    const node = model.patch.nodes.get(id);
    if (!node) return { refused: `there is no node '${id}'` };
    if (!model.kinds.has(kind)) return { refused: `the engine does not know the kind '${kind}'` };
    if (node.kind === kind) return [];
    return [`kind ${id} ${kind}`];
}

/**
 * Make a node another instrument (`recorded.ts`): its kind, and what goes with
 * it. What went with the instrument it was is taken back, and so is a number
 * the new kind counts otherwise: a drawn voice has seconds of release, a
 * recording a part of its own.
 */
export function becomeLines(model: CoreModel, id: string, { kind, sets }: Choice): string[] | Refusal {
    const swap = swapLines(model, id, kind);
    if ('refused' in swap) return swap;
    const node = model.patch.nodes.get(id)!;
    const unit = (of: string, port: string) => model.kinds.get(of)?.in.find(({ name }) => name === port)?.unit;
    const left = [...node.sets].filter(([port, value]) => !(port in sets) && (recordedOf(node.kind)?.sets[port] === Number(value) || (swap.length && kindHas(model, kind, port) && unit(kind, port) !== unit(node.kind, port))));
    // Before the kind: a number out of the new one's range would refuse it.
    return [
        ...left.map(([port]) => `unset ${id}.${port}`),
        ...swap,
        ...Object.entries(sets).filter(([port, value]) => swap.length || numberOf(model, emptyOverlay(), id, port) !== value).map(([port, value]) => `set ${id}.${port} ${formatNumber(value)}`),
    ];
}
const kindHas = (model: CoreModel, kind: string, port: string) => Boolean(model.kinds.get(kind)?.in.some(({ name }) => name === port));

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
