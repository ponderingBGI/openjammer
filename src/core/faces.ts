/**
 * Node faces keyed by kind id.
 *
 * The React faces were written for the old engine's node types, each with its
 * own free-form `data`. A core node is a kind with fixed ports, and a parameter
 * is a value input that holds a constant. This table says, for each core kind
 * that an existing face already fits, WHICH face draws it and WHICH field of
 * that face's `data` is which input. Everything not listed here is drawn by the
 * generic face: `AutoParamPanel` built from the kind's own manifest.
 *
 * The table is data, not code paths, so the honest gaps sit right next to it:
 * {@link OLD_TYPES_AS_LIVE_KIND} lists the old types a live kind now stands for
 * (drawn by the generic face and its live panel), and
 * {@link OLD_TYPES_WITHOUT_KIND} every old node type with no core kind.
 */

import type { NodeType } from '../engine/types';
import { MINILAB3_MAP } from './coreControllers';

/** One input of a kind bound to one field of a face's `data`. */
export interface FaceBinding {
    /** The kind's value input. */
    port: string;
    /** Where the face keeps it in `node.data`, e.g. `['params', 'frequency']`. */
    path: readonly string[];
    /** The face keeps a switch (`true`/`false`) where the input holds 1 or 0 (a mute). */
    boolean?: true;
}

/** One row of the table: a kind drawn by an existing face. */
export interface FaceEntry {
    kind: string;
    /** The old node type whose face draws it. */
    type: NodeType;
    /** Fields the face reads that are fixed for this kind (e.g. `effectType`). */
    fixed?: Readonly<Record<string, unknown>>;
    /**
     * When one face draws several kinds and lets the player switch between them
     * (the effect type menu), the data field and value that pick THIS kind.
     */
    identity?: { path: readonly string[]; value: string };
    /** Number inputs the face edits. */
    bind: readonly FaceBinding[];
    /** What the face shows or lets you edit that the kind does not have, said plainly. */
    unbound?: string;
    /** Constants a node added from the menu starts with. */
    start?: Readonly<Record<string, number>>;
    /** Text constants it starts with. */
    startTexts?: Readonly<Record<string, string>>;
}

/**
 * The face table. Order matters only within one `type`: the first row is what
 * adding that old type from the menu makes.
 */
export const FACE_TABLE: readonly FaceEntry[] = [
    {
        kind: 'audio.distortion', type: 'effect',
        fixed: { effectType: 'distortion' }, identity: { path: ['effectType'], value: 'distortion' },
        bind: [{ port: 'drive', path: ['params', 'amount'] }, { port: 'level', path: ['params', 'level'] }],
    },
    {
        kind: 'audio.filter', type: 'effect',
        fixed: { effectType: 'filter' }, identity: { path: ['effectType'], value: 'filter' },
        bind: [{ port: 'cutoff', path: ['params', 'frequency'] }, { port: 'resonance', path: ['params', 'q'] }],
        unbound: 'the filter mode (low, high, band, notch) has no control on this face',
    },
    {
        kind: 'audio.reverb', type: 'effect',
        fixed: { effectType: 'reverb' }, identity: { path: ['effectType'], value: 'reverb' },
        bind: [{ port: 'mix', path: ['params', 'mix'] }],
        unbound: 'size and damping have no control on this face',
    },
    {
        kind: 'audio.delay', type: 'effect',
        fixed: { effectType: 'delay' }, identity: { path: ['effectType'], value: 'delay' },
        bind: [
            { port: 'time', path: ['params', 'time'] },
            { port: 'feedback', path: ['params', 'feedback'] },
            { port: 'mix', path: ['params', 'mix'] },
        ],
    },
    { kind: 'audio.pan', type: 'pan', bind: [{ port: 'pan', path: ['pan'] }] },
    { kind: 'audio.width', type: 'width', bind: [{ port: 'width', path: ['width'] }] },
    {
        kind: 'audio.gain', type: 'multiplier', bind: [{ port: 'gain', path: ['factor'] }],
        unbound: 'the face has a second input that multiplies by a signal; audio.gain takes a value, so a signal times a signal is audio.multiply',
    },
    {
        kind: 'audio.multiply', type: 'multiplier', bind: [],
        unbound: 'a sound times a sound: both inputs are streams, so the factor on the face has no input and is shown as driven',
    },
    {
        kind: 'ctl.multiply', type: 'multiplier', bind: [{ port: 'b', path: ['factor'] }],
    },
    // Add and Subtract flip between the first row of each whose ports match (`typeSwapLines`).
    { kind: 'audio.mix', type: 'add', bind: [] },
    { kind: 'ctl.add', type: 'add', bind: [] , unbound: 'the constants of a and b are not shown on this face' },
    { kind: 'audio.subtract', type: 'subtract', bind: [] },
    { kind: 'ctl.subtract', type: 'subtract', bind: [], unbound: 'the constants of a and b are not shown on this face' },
    {
        kind: 'audio.out', type: 'speaker',
        // The output device is not the patch's: the face routes the node on this computer (`audio route`).
        bind: [{ port: 'volume', path: ['volume'] }, { port: 'mute', path: ['isMuted'], boolean: true }],
    },
];

/**
 * Old node types that a core kind now stands for, drawn by the generic face
 * with a live panel (`liveFaces.ts`) rather than by the old face, which is
 * bound to the old engine's keyboard modes and buffers. Adding one of these
 * with the core switch on makes the kind. `lacks` says plainly what the old
 * face had that the kind does not.
 */
export const OLD_TYPES_AS_LIVE_KIND: Readonly<Partial<Record<NodeType, LiveKind>>> = {
    keyboard: { kind: 'keys.in', lacks: 'the rows are row1 to row3 and the pedal is sustain; a row keeps no octave of its own: its instrument\'s transpose sets it' },
    'keyboard-visual': { kind: 'keys.in', lacks: 'the rows are row1 to row3 and the pedal is sustain; a row keeps no octave of its own: its instrument\'s transpose sets it' },
    midi: { kind: 'midi.in', lacks: 'the controls are a row of knobs, faders and pads, not a picture of the device' },
    'midi-visual': { kind: 'midi.in', lacks: 'the controls are a row of knobs, faders and pads, not a picture of the device' },
    'minilab-3': { kind: 'midi.in', texts: { name: 'Minilab3', map: MINILAB3_MAP }, lacks: 'its knobs, faders and pads are drawn as a row, not as the hardware; its keys are one note output' },
    'minilab3-visual': { kind: 'midi.in', texts: { name: 'Minilab3', map: MINILAB3_MAP }, lacks: 'its knobs, faders and pads are drawn as a row, not as the hardware; its keys are one note output' },
    sampler: { kind: 'audio.sampler', lacks: 'a key plays the zone whose root is nearest, a semitone a key: a spread across a row and per-key ranges are not built' },
    'sampler-visual': { kind: 'audio.sampler', lacks: 'its key map shows which zone each key plays; a key is not a socket to wire one at a time, and a row\'s spread is not built' },
    instrument: { kind: 'audio.voice', lacks: 'sixteen drawn voices: a catalogue instrument plays the family nearest to it; the sampled General MIDI catalogue is a SoundFont, which audio.soundfont plays from the same picker' },
    'instrument-visual': { kind: 'audio.voice', lacks: 'sixteen drawn voices, chosen by name; rows and per-key maps are not built' },
    keys: { kind: 'audio.voice', sets: { family: 0, transpose: 0 }, lacks: 'the keys voice drawn, not the sampled piano catalogue' },
    strings: { kind: 'audio.voice', sets: { family: 8, transpose: -12 }, lacks: 'the strings voice drawn, not the sampled strings catalogue' },
    winds: { kind: 'audio.voice', sets: { family: 10, transpose: 0 }, lacks: 'the reed voice drawn, not the sampled winds catalogue' },
    microphone: { kind: 'audio.in', lacks: 'the engine hears one input for the whole patch, chosen on the node or in the Audio settings; channel picks its channel; the node has no mute' },
    looper: { kind: 'audio.looper', lacks: 'its layers are numbered, each with a mute; one layer cannot be named, drawn, exported or deleted, and a clip cannot be dropped on it' },
    recorder: { kind: 'audio.recorder', lacks: 'each take is kept beside the patch and dragged out as a sample; the card has no input meter, and no download or delete (the Library has the takes)' },
};

/** What an old node type makes on the core. */
export interface LiveKind {
    kind: string;
    /** Constants the new node starts with (the old `strings` is a voice an octave down). */
    sets?: Readonly<Record<string, number>>;
    /** Text constants it starts with (a MiniLab 3's name and map). */
    texts?: Readonly<Record<string, string>>;
    lacks: string;
}

/**
 * Old node types that are a panel of the page on the core rather than a node
 * of the patch, each with where it is. Adding one opens the panel; an old
 * project's node of the type is left out of the patch with this said.
 */
export const OLD_TYPES_AS_PANEL: Readonly<Partial<Record<NodeType, string>>> = {
    library: 'the library is the project\'s samples, a panel of the page (View, Library), not a node of the patch; its tags and names stay on this computer',
};

/**
 * Old node types that have no core kind yet, each with what stands in the way.
 * Adding one of these with the core switch on is refused with this reason.
 */
export const OLD_TYPES_WITHOUT_KIND: Readonly<Partial<Record<NodeType, string>>> = {
    container: 'a container is a group on the core: a kind made of a patch (Add Empty Node, or Group selection), not a node of one kind',
    'canvas-input': 'what a node holds inside it is not a node on the core; a group\'s ports are its Inputs and Outputs panels',
    'canvas-output': 'what a node holds inside it is not a node on the core; a group\'s ports are its Inputs and Outputs panels',
    'input-panel': 'a group has its own Inputs panel, made with it; one is not added',
    'output-panel': 'a group has its own Outputs panel, made with it; one is not added',
    song: 'the song is the timeline beside the patch on the core, not a node of it (Tab opens it); File, Import Workflow brings an old project\'s song into it',
};

const BY_KIND = new Map(FACE_TABLE.map((entry) => [entry.kind, entry]));

/**
 * Whether a bespoke face's field is an input of the node's kind. A face that
 * draws several kinds (the Multiplier: a gain, a value product, a sound
 * product) shows a field with no input as driven, not as a control that
 * would do nothing.
 */
export function faceFieldBound(kind: string, path: string): boolean {
    return BY_KIND.get(kind)?.bind.some((binding) => binding.path.join('.') === path) ?? false;
}

/** The face row for a kind, or `undefined` when the generic face draws it. */
export function faceForKind(kind: string): FaceEntry | undefined {
    return BY_KIND.get(kind);
}

/** The rows a face can draw, in table order. */
export function facesForType(type: NodeType): FaceEntry[] {
    return FACE_TABLE.filter((entry) => entry.type === type);
}

function readPath(data: Readonly<Record<string, unknown>>, path: readonly string[]): unknown {
    let at: unknown = data;
    for (const key of path) {
        if (at === null || typeof at !== 'object') return undefined;
        at = (at as Record<string, unknown>)[key];
    }
    return at;
}

function writePath(data: Record<string, unknown>, path: readonly string[], value: unknown): void {
    let at = data;
    for (const key of path.slice(0, -1)) {
        const next = at[key];
        const copy = next !== null && typeof next === 'object' ? { ...(next as Record<string, unknown>) } : {};
        at[key] = copy;
        at = copy;
    }
    at[path[path.length - 1]!] = value;
}

/** The face's `data` for a node, from the numbers its inputs hold. */
export function faceData(entry: FaceEntry, number: (port: string) => number): Record<string, unknown> {
    const data: Record<string, unknown> = structuredClone({ ...(entry.fixed ?? {}) });
    for (const binding of entry.bind) writePath(data, binding.path, binding.boolean ? number(binding.port) >= 0.5 : number(binding.port));
    return data;
}

/** The numbers a face's `data` asks for, by input. Fields that are not numbers are left out. */
export function faceValues(entry: FaceEntry, data: Readonly<Record<string, unknown>>): Map<string, number> {
    const values = new Map<string, number>();
    for (const binding of entry.bind) {
        const value = readPath(data, binding.path);
        if (binding.boolean && typeof value === 'boolean') values.set(binding.port, value ? 1 : 0);
        else if (typeof value === 'number' && Number.isFinite(value)) values.set(binding.port, value);
    }
    return values;
}

/**
 * Which kind a face's `data` asks for. A face that can switch identity (the
 * effect type menu) picks the row whose identity matches; otherwise the node
 * keeps the kind it has. `null` means the face asked for something no kind is.
 */
export function kindForFaceData(current: FaceEntry, data: Readonly<Record<string, unknown>>): FaceEntry | null {
    if (!current.identity) return current;
    const wanted = readPath(data, current.identity.path);
    if (wanted === current.identity.value) return current;
    return facesForType(current.type).find((entry) => entry.identity && readPath(data, entry.identity.path) === entry.identity.value) ?? null;
}

/** The first top-level keys of a face's `data` that the table owns (bound or fixed). */
export function ownedKeys(entry: FaceEntry): Set<string> {
    return new Set([...Object.keys(entry.fixed ?? {}), ...entry.bind.map((binding) => binding.path[0]!)]);
}

/**
 * The fields of a bespoke face that a wire drives, as `params.frequency` →
 * `lfo.value`. A face hides or marks its own control for these: the input
 * holds what the wire brings, and the constant its control would set is not
 * heard. Empty for a node that is not a core node with a face.
 */
export function drivenFacePaths(data: Readonly<Record<string, unknown>>): Map<string, string> {
    const found = new Map<string, string>();
    const kind = data.coreKind;
    const driven = data.coreDriven as Readonly<Record<string, string>> | undefined;
    if (typeof kind !== 'string' || !driven) return found;
    for (const binding of BY_KIND.get(kind)?.bind ?? []) {
        const from = driven[binding.port];
        if (from) found.set(binding.path.join('.'), from);
    }
    return found;
}
