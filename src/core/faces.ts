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
 * {@link OLD_TYPES_WITHOUT_KIND} lists every old node type with no core kind.
 */

import type { NodeType } from '../engine/types';

/** One input of a kind bound to one field of a face's `data`. */
export interface FaceBinding {
    /** The kind's value input. */
    port: string;
    /** Where the face keeps it in `node.data`, e.g. `['params', 'frequency']`. */
    path: readonly string[];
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
    {
        kind: 'audio.gain', type: 'multiplier', bind: [{ port: 'gain', path: ['factor'] }],
        unbound: 'the face has a second input that multiplies by a signal; audio.gain takes a value, so a signal into it needs audio.envelope first',
    },
    {
        kind: 'ctl.multiply', type: 'multiplier', bind: [{ port: 'b', path: ['factor'] }],
    },
    {
        kind: 'audio.mix', type: 'add', bind: [],
        unbound: 'the operation switch: there is no audio subtract kind, so Subtract is refused on a sound mix',
    },
    { kind: 'ctl.add', type: 'add', bind: [] , unbound: 'the constants of a and b are not shown on this face' },
    { kind: 'ctl.subtract', type: 'subtract', bind: [], unbound: 'the constants of a and b are not shown on this face' },
    {
        kind: 'audio.out', type: 'speaker', bind: [],
        unbound: 'volume, mute and the output device have no input on audio.out; they stay on this screen and are not written to the patch',
    },
];

/**
 * Old node types that have no core kind yet, each with what stands in the way.
 * Adding one of these with the core switch on is refused with this reason.
 */
export const OLD_TYPES_WITHOUT_KIND: Readonly<Partial<Record<NodeType, string>>> = {
    keyboard: 'computer keys as notes need a keys.in host kind',
    'keyboard-visual': 'computer keys as notes need a keys.in host kind',
    midi: 'MIDI input needs a midi.in host kind',
    'midi-visual': 'MIDI input needs a midi.in host kind',
    'minilab-3': 'MIDI input needs a midi.in host kind',
    'minilab3-visual': 'MIDI input needs a midi.in host kind',
    microphone: 'live input needs an audio.in host kind',
    strings: 'instruments need a voice kind with presets (audio.pluck is the only one)',
    keys: 'instruments need a voice kind with presets (audio.pluck is the only one)',
    winds: 'instruments need a voice kind with presets (audio.pluck is the only one)',
    instrument: 'instruments need a voice kind with presets; rows and key maps need blob constants',
    'instrument-visual': 'instruments need a voice kind with presets; rows and key maps need blob constants',
    sampler: 'samples need an asset store and a sampler kind',
    'sampler-visual': 'samples need an asset store and a sampler kind',
    library: 'samples need an asset store',
    looper: 'loops need recorded audio held as assets',
    recorder: 'recording needs live audio in oj serve and a recorder host kind',
    width: 'no mid/side width kind (audio.widen only converts mono to stereo)',
    container: 'a container is a kind made of a patch; going inside is not built',
    'canvas-input': 'a container is a kind made of a patch; going inside is not built',
    'canvas-output': 'a container is a kind made of a patch; going inside is not built',
    'input-panel': 'a container is a kind made of a patch; going inside is not built',
    'output-panel': 'a container is a kind made of a patch; going inside is not built',
    song: 'the core has no transport, tempo or timeline file yet',
};

const BY_KIND = new Map(FACE_TABLE.map((entry) => [entry.kind, entry]));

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
    for (const binding of entry.bind) writePath(data, binding.path, number(binding.port));
    return data;
}

/** The numbers a face's `data` asks for, by input. Fields that are not numbers are left out. */
export function faceValues(entry: FaceEntry, data: Readonly<Record<string, unknown>>): Map<string, number> {
    const values = new Map<string, number>();
    for (const binding of entry.bind) {
        const value = readPath(data, binding.path);
        if (typeof value === 'number' && Number.isFinite(value)) values.set(binding.port, value);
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
