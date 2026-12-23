/**
 * The node types of the old app, as an old project names them. Only the
 * importer and the songs of that app read this: the ten that are still cards
 * on the canvas are in `registry.ts`, where a new kind does not go either.
 *
 * An old song says a node's type and little else, so its ports, settings and
 * parameter numbers come from here. A port, a default or a number that changes
 * loses a wire or a lane of somebody's song without an error:
 * `core/__tests__/importOldEveryType.test.ts` holds what each type becomes.
 */

import type { ParamDecl } from './manifest';
import type { EffectType, NodeType, PortDefinition } from './types';

/** Every type an old project can name: the live cards, and those that are only read. */
export type OldNodeType =
    | NodeType
    | 'keyboard' | 'keyboard-visual' | 'midi' | 'midi-visual' | 'minilab-3' | 'minilab3-visual'
    | 'instrument' | 'instrument-visual' | 'strings' | 'keys' | 'winds'
    | 'sampler' | 'sampler-visual' | 'library' | 'looper' | 'recorder' | 'microphone'
    | 'canvas-input' | 'canvas-output' | 'song';

export interface OldNodeDefinition {
    name: string;
    ports: readonly PortDefinition[];
    /** The settings of a new node of the type: what a song that says none meant. */
    data: Readonly<Record<string, unknown>>;
    /** The parameters a lane could move, by the numbers the old engine gave them. An Effect's are {@link EFFECT_PARAMS}. */
    params?: readonly ParamDecl[];
}

type PortType = PortDefinition['type'];
const input = (id: string, name: string, type: PortType = 'control'): PortDefinition => ({ id, name, type, direction: 'input' });
const output = (id: string, name: string, type: PortType = 'control'): PortDefinition => ({ id, name, type, direction: 'output' });
const param = (id: number, name: string, min: number, max: number, value: number): ParamDecl => ({ id, name, min, max, default: value });

const AUDIO_IN = input('audio-in', 'In', 'audio');
const AUDIO_OUT = output('audio-out', 'Out', 'audio');
const INSTRUMENT_PORTS = [input('bundle-in', 'Bundle'), input('pedal', 'Pedal'), AUDIO_OUT];
const MATH_PORTS = [input('in-1', 'In 1', 'universal'), input('in-2', 'In 2', 'universal'), output('out', 'Out', 'universal')];
/** `prefix-1` to `prefix-n`, called `P1` to `Pn`. */
const numbered = (prefix: string, letter: string, count: number) => Array.from({ length: count }, (_, i) => output(`${prefix}-${i + 1}`, `${letter}${i + 1}`));
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const OLD_NODE_TYPES: Readonly<Record<OldNodeType, OldNodeDefinition>> = {
    // No `assignedKey`: the importer gives a keyboard the number its project saved, and a default would pass for one.
    keyboard: { name: 'Keyboard', ports: [], data: { activeRow: null, rowOctaves: [4, 4, 4] } },
    'keyboard-visual': {
        name: 'On-Screen Keys',
        ports: [output('row-1', 'Row 1'), output('row-2', 'Row 2'), output('row-3', 'Row 3'), output('pedal', 'Pedal')],
        data: { activeRow: null, rowOctaves: [5, 4, 3] },
    },
    midi: {
        name: 'MIDI',
        ports: [output('keys', 'Keys'), output('pads', 'Pads'), output('knobs', 'Knobs'), output('faders', 'Faders'), output('pitch-bend', 'Pitch'), output('mod-wheel', 'Mod')],
        data: {},
    },
    'midi-visual': {
        name: 'MIDI Device',
        ports: [
            output('pitch-bend', 'Pitch'), output('mod-wheel', 'Mod'),
            ...numbered('knob', 'K', 8), ...numbered('fader', 'F', 4), ...numbered('pad', 'P', 8),
            // 25 keys, C3 to C5.
            ...Array.from({ length: 25 }, (_, i) => output(`key-${48 + i}`, `${NOTES[i % 12]}${3 + Math.floor(i / 12)}`)),
        ],
        data: {},
    },
    'minilab-3': { name: 'MiniLab 3', ports: [], data: {} },
    'minilab3-visual': { name: 'MiniLab 3', ports: [], data: {} },

    strings: { name: 'Strings', ports: INSTRUMENT_PORTS, data: { offsets: { 'input-1': -12 }, activeInputs: ['input-1'] } },
    keys: { name: 'Keys', ports: INSTRUMENT_PORTS, data: { offsets: { 'input-1': 0 }, activeInputs: ['input-1'] } },
    winds: { name: 'Winds', ports: INSTRUMENT_PORTS, data: { offsets: { 'input-1': 0 }, activeInputs: ['input-1'] } },
    instrument: { name: 'Instrument', ports: INSTRUMENT_PORTS, data: { offsets: { 'input-1': 0 }, activeInputs: ['input-1'], instrumentId: 'salamander-piano' } },
    'instrument-visual': { name: 'Instrument', ports: [input('row-in', 'Rows'), AUDIO_OUT], data: {} },
    sampler: {
        name: 'Sampler',
        ports: [input('bundle-in', 'Keys'), AUDIO_OUT],
        data: { sampleId: null, sampleName: null, waveformData: null, duration: null, rows: [], rootNote: 60, gain: 1, spread: 1, attack: 0.01, release: 0.1 },
        params: [param(0, 'rootNote', 0, 120, 60), param(1, 'gain', 0, 1, 1), param(2, 'spread', 0, 1, 1), param(3, 'attack', 0, 1, 0.01), param(4, 'release', 0, 1, 0.1)],
    },
    'sampler-visual': { name: 'Sampler Visual', ports: [input('placeholder-in', '')], data: {} },
    library: {
        name: 'Library',
        ports: [output('sample-out', 'Sample', 'audio')],
        data: { libraryId: undefined, currentItemId: undefined, itemRefs: [], playbackMode: 'oneshot', volume: 1, separatorPosition: 0.5, width: 500, height: 400 },
        params: [param(0, 'volume', 0, 1, 1), param(1, 'separatorPosition', 0, 1, 0.5), param(2, 'width', 0, 1000, 500), param(3, 'height', 0, 800, 400)],
    },
    microphone: { name: 'Microphone', ports: [AUDIO_OUT], data: { isMuted: false, isActive: true } },
    recorder: { name: 'Recorder', ports: [AUDIO_IN], data: { isRecording: false, recordings: [] } },
    looper: {
        name: 'Looper',
        ports: [AUDIO_IN, AUDIO_OUT],
        data: { duration: 10, isRecording: false, loops: [], currentTime: 0 },
        // The old engine's own numbers, not the order of the settings.
        params: [param(0, 'duration', 0, 60, 10), param(1, 'wet', 0, 1, 1), param(2, 'dry', 0, 1, 1)],
    },

    effect: { name: 'Effect', ports: [AUDIO_IN, AUDIO_OUT], data: { effectType: 'distortion', params: { amount: 0.5 } } },
    pan: { name: 'Pan', ports: [AUDIO_IN, AUDIO_OUT], data: { pan: 0 }, params: [param(0, 'pan', -1, 1, 0)] },
    width: { name: 'Width', ports: [AUDIO_IN, AUDIO_OUT], data: { width: 1 }, params: [param(0, 'width', 0, 2, 1)] },
    multiplier: { name: 'Multiplier', ports: MATH_PORTS, data: { factor: 1, resolvedType: null }, params: [param(0, 'factor', 0, 1_000_000, 1)] },
    add: { name: 'Add', ports: MATH_PORTS, data: { resolvedType: null } },
    subtract: { name: 'Subtract', ports: MATH_PORTS, data: { resolvedType: null } },
    speaker: {
        name: 'Speaker',
        ports: [AUDIO_IN],
        data: { volume: 1, isMuted: false, deviceId: 'default' },
        params: [param(0, 'volume', 0, 1, 1), param(1, 'isMuted', 0, 1, 0)],
    },

    container: { name: 'Empty Node', ports: [], data: { displayName: 'Untitled' } },
    'canvas-input': { name: 'Input', ports: [output('out', 'Out')], data: { portName: '' } },
    'canvas-output': { name: 'Output', ports: [input('in', 'In')], data: { portName: '' } },
    'input-panel': { name: 'Inputs', ports: [], data: { portLabels: {} } },
    'output-panel': {
        name: 'Outputs',
        ports: [input('port-1', 'Row 1 (Q-P)'), input('port-2', 'Row 2 (A-L)'), input('port-3', 'Row 3 (Z-/)'), input('port-4', 'Pedal')],
        data: { portLabels: { 'port-1': 'Row 1 (Q-P)', 'port-2': 'Row 2 (A-L)', 'port-3': 'Row 3 (Z-/)', 'port-4': 'Pedal' } },
    },
    song: { name: 'Song', ports: [], data: {} },
};

/** What each of the four things an Effect node could be let a lane move, by number; `name` is the key in `data.params`. */
const EFFECT_PARAMS: Readonly<Record<EffectType, readonly ParamDecl[]>> = {
    distortion: [param(0, 'amount', 0, 1, 0.5), param(1, 'level', 0, 2, 1)],
    filter: [param(0, 'type', 0, 7, 0), param(1, 'frequency', 20, 20_000, 1_000), param(2, 'q', 0.1, 20, 0.707), param(3, 'gain_db', -24, 24, 0)],
    reverb: [param(0, 'mix', 0, 1, 0.3)],
    delay: [param(0, 'time', 0, 2, 0.25), param(1, 'feedback', 0, 0.9, 0.4), param(2, 'mix', 0, 1, 0.3)],
};

/** An old type's definition, or `undefined` for a type the old app did not have. */
export function oldNodeType(type: string): OldNodeDefinition | undefined {
    return Object.hasOwn(OLD_NODE_TYPES, type) ? OLD_NODE_TYPES[type as OldNodeType] : undefined;
}

/** The parameters a lane on an old node could move: an Effect's follow what it was, a distortion unless it says. */
export function oldNodeParams(type: string, data: Readonly<Record<string, unknown>> | undefined): readonly ParamDecl[] {
    if (type !== 'effect') return oldNodeType(type)?.params ?? [];
    return EFFECT_PARAMS[(data?.effectType ?? 'distortion') as EffectType] ?? EFFECT_PARAMS.distortion;
}

/** A plugin of the old engine, as a song kept it on its node. */
export interface HostedPluginDescriptor {
    name: string;
    params?: Array<{ id: number; name: string; min: number; max: number; default: number; module?: string }>;
}

export const HOSTED_PLUGIN_DESCRIPTOR_KEY = 'hostedPluginDescriptor';
