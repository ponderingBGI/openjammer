/**
 * The few shapes of the old engine's messages that the interface still uses:
 * the song's tempo map, a recorded take's notes, and the log's severity and
 * source.
 */

/** Musical timeline resolution in quarter-note ticks. */
export const PPQ = 960 as const;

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

/** Log severity, lowest to highest. */
export type Severity = 'Trace' | 'Debug' | 'Info' | 'Warn' | 'Error';

/** Who wrote a log line. */
export type Source = 'Engine' | 'Wasm' | 'Ui' | 'Native';
