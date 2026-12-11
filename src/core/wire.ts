/**
 * The few shapes of the old engine's wire contract (`packages/oj-protocol-ts`,
 * the mirror of `crates/ojproto`) that the interface still speaks in: the song's
 * tempo map, a recorded take's notes, the log's severity and source, and the
 * primitive kinds an old node manifest names. Copied here so the package can go
 * with the old engine; the values are the same, field for field.
 */

/** Musical timeline resolution in quarter-note ticks. */
export const PPQ = 960 as const;

/** A node of a song's lowered graph, by index. */
export type NodeIdx = number;

/** A recorded sound kept by the engine, by number. */
export type AssetId = number;

/** A synchronized tempo-map point in musical and audio coordinates. */
export interface TempoPoint {
    tick: number;
    sample: number;
    bpm_start: number;
    bpm_end: number;
    continuing: boolean;
}

/** A synchronized meter-map point in musical, audio, and bar coordinates. */
export interface MeterPoint {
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
 * The primitive kinds an old node manifest can name (`src/engine/manifest.ts`),
 * in the order `schemas/primitive-kinds.json` lists them.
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

/** A sound recorded into a take. */
export interface CaptureSegment { node: NodeIdx; asset: AssetId; start_sample: number; frames: number; start_tick: number; length_ticks: number; loop_index: number; xruns: number }

/** A key pressed or let go while recording, at its tick. */
export interface CapturedNote { node: NodeIdx; note: number; velocity: number; on: boolean; tick: number }

/** What a take recorded. */
export interface CaptureResult { take_id: number; segments: CaptureSegment[]; notes: CapturedNote[]; recovered: boolean }

/** Log severity, lowest to highest. */
export type Severity = 'Trace' | 'Debug' | 'Info' | 'Warn' | 'Error';

/** Who wrote a log line. */
export type Source = 'Engine' | 'Wasm' | 'Ui' | 'Native';
