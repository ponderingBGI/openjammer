/**
 * The few shapes of the old engine's messages that the interface still uses:
 * the song's tempo map, a recorded take's notes, the log's severity and
 * source, and the primitive kinds an old node manifest names.
 */

/** Musical timeline resolution in quarter-note ticks. */
export const PPQ = 960 as const;

/** A node of a song's lowered graph, by index. */
type NodeIdx = number;

/** A synchronized tempo-map point in musical and audio coordinates. */
export interface TempoPoint {
    tick: number;
    sample: number;
    bpm_start: number;
    bpm_end: number;
    continuing: boolean;
}

/** A synchronized meter-map point in musical, audio, and bar coordinates. */
interface MeterPoint {
    tick: number;
    sample: number;
    bar: number;
    divisions_per_bar: number;
    note_value: number;
}

/** A tempo and meter document. */
export interface TempoMap {
    ppq: number;
    sample_rate: number;
    tempos: TempoPoint[];
    meters: MeterPoint[];
}

/**
 * The primitive kinds an old node manifest can name (`src/engine/manifest.ts`).
 */
export const PRIMITIVE_KINDS = [
    'Osc',
    'Sampler',
    'Sf2',
    'KarplusString',
    'Gain',
    'Biquad',
    'Waveshaper',
    'Delay',
    'Convolution',
    'Pan',
    'Width',
    'FaustHost',
    'WasmHost',
    'PluginHost',
    'Add',
    'Subtract',
    'Multiply',
    'MicIn',
    'SpeakerOut',
    'GraphIn',
    'GraphOut',
    'Passthrough',
    'Looper',
] as const;

/** One of {@link PRIMITIVE_KINDS}. */
export type PrimitiveKind = (typeof PRIMITIVE_KINDS)[number];

/** A key pressed or let go while recording, at its tick. */
export interface CapturedNote { node: NodeIdx; note: number; velocity: number; on: boolean; tick: number }

/** Log severity, lowest to highest. */
export type Severity = 'Trace' | 'Debug' | 'Info' | 'Warn' | 'Error';

/** Who wrote a log line. */
export type Source = 'Engine' | 'Wasm' | 'Ui' | 'Native';
