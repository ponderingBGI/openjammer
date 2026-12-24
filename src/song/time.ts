// src/song/time.ts — the ONE place tick⇄bar/beat/seconds arithmetic lives. The GUI
// ruler, the Playhead, the agent's `describe_arrangement`, and a future bar.beat
// input all read from here, so a human and an agent always speak the same musical
// time (labels + bars.beats, never raw ticks). Pure: no engine, no clock — `conduct`
// owns the lowering to the render schedule; this is the authoring/display layer.

import type { Arrangement } from './types';
import { PPQ } from '../core/wire';
import { framesPerTick } from './loopTempo';
import { buildTempoMap, tickToSample, tickToSeconds as mapTickToSeconds } from './tempoMap';

/** A stretch of the song in one meter. */
export interface MeterSpan {
    /** The bar line it begins on. */
    tick: number;
    /** The number of its first bar. */
    bar: number;
    beatsPerBar: number;
    /** The note a beat is: 8 for an eighth. */
    unit: number;
    /** Ticks in one beat (a quarter = ppq in x/4; an eighth = ppq/2 in x/8). */
    ticksPerBeat: number;
    /** Ticks in one bar. */
    ticksPerBar: number;
}

/** Resolved timing constants for an arrangement (defaults applied). Its beat and bar are those it begins in: `meterAt` has those of a place. */
export interface Timebase extends Pick<MeterSpan, 'beatsPerBar' | 'ticksPerBeat' | 'ticksPerBar'> {
    ppq: number;
    tempoBpm: number;
    /** Its meters, in order. */
    meters: readonly MeterSpan[];
    /** Its tempos, where they change. */
    tempos?: Arrangement['tempos'];
}

export { PPQ as DEFAULT_PPQ };
const DEFAULT_TIME_SIGNATURE: [number, number] = [4, 4];

/** Resolve an arrangement's timebase (PPQ + time signature → ticks per beat/bar). */
export function timebase(arr: Pick<Arrangement, 'ppq' | 'timeSignature' | 'meters' | 'tempoBpm' | 'tempos'>): Timebase {
    const ppq = arr.ppq ?? PPQ;
    const [beats, unit] = arr.timeSignature ?? DEFAULT_TIME_SIGNATURE;
    const meters: MeterSpan[] = [];
    for (const meter of arr.meters ?? [{ tick: 0, beats, unit }]) {
        const before = meters.at(-1);
        const ticksPerBeat = beatTicks(ppq, meter.unit);
        meters.push({
            tick: meter.tick, unit: meter.unit, beatsPerBar: meter.beats, ticksPerBeat, ticksPerBar: ticksPerBeat * meter.beats,
            bar: before ? before.bar + Math.round((meter.tick - before.tick) / before.ticksPerBar) : 1,
        });
    }
    const { beatsPerBar, ticksPerBeat, ticksPerBar } = meters[0]!;
    return { ppq, beatsPerBar, ticksPerBeat, ticksPerBar, tempoBpm: arr.tempoBpm, meters, ...(arr.tempos && { tempos: arr.tempos }) };
}

/** PPQ counts quarter notes; a beat of 1/unit is (4/unit) quarter notes. */
export const beatTicks = (ppq: number, unit: number): number => Math.round((ppq * 4) / unit);

/** The meter at a place in the song. */
export const meterAt = ({ meters }: Pick<Timebase, 'meters'>, tick: number): MeterSpan => meters.filter((meter) => meter.tick <= tick).at(-1) ?? meters[0]!;

/** The song as if all of it were in the meter of one place: for how long something is there. */
export function inMeterAt(tb: Timebase, tick: number): Timebase {
    const { beatsPerBar, ticksPerBeat, ticksPerBar, unit } = meterAt(tb, tick);
    return { ...tb, beatsPerBar, ticksPerBeat, ticksPerBar, meters: [{ tick: 0, bar: 1, unit, beatsPerBar, ticksPerBeat, ticksPerBar }] };
}

/** Convert a tick to seconds at the arrangement's tempo. */
export function tickToSeconds(arr: Pick<Arrangement, 'ppq' | 'tempoBpm' | 'tempos'>, tick: number): number {
    return mapTickToSeconds(buildTempoMap(arr), tick);
}

/** A musical position: 1-based bar and beat plus the leftover ticks inside the beat. */
interface BarBeat {
    bar: number;
    beat: number;
    tickInBeat: number;
}

/** Decompose an absolute tick into 1-based bar/beat + remainder. */
export function tickToBarBeat(tb: Timebase, tick: number): BarBeat {
    const t = Math.max(0, Math.floor(tick));
    const { ticksPerBeat } = meterAt(tb, t);
    const inBar = t - barStart(tb, t);
    return { bar: barOf(tb, t), beat: Math.floor(inBar / ticksPerBeat) + 1, tickInBeat: inBar % ticksPerBeat };
}

/** The number of the bar a tick is in, 1 for the first. */
export function barOf(tb: Timebase, tick: number): number {
    const meter = meterAt(tb, tick);
    return meter.bar + Math.floor((tick - meter.tick) / meter.ticksPerBar);
}

/** The absolute tick at the start of a 1-based bar. */
export function barToTick(tb: Timebase, bar: number): number {
    const whole = Math.max(1, Math.floor(bar));
    const meter = tb.meters.filter((it) => it.bar <= whole).at(-1) ?? tb.meters[0]!;
    return meter.tick + (whole - meter.bar) * meter.ticksPerBar;
}

/** The start of the bar a tick is in. */
export function barStart(tb: Timebase, tick: number): number {
    const meter = meterAt(tb, tick);
    return meter.tick + Math.floor((tick - meter.tick) / meter.ticksPerBar) * meter.ticksPerBar;
}

/** The first bar line from a tick on: the tick itself where it is one. */
export function barEnd(tb: Timebase, tick: number): number {
    const start = barStart(tb, tick);
    return start === tick ? tick : start + meterAt(tb, tick).ticksPerBar;
}

/** The tick `bars` bars behind another, or ahead of it: as far into its bar, where that is long enough. */
export function barsOn(tb: Timebase, tick: number, bars: number): number {
    const bar = barOf(tb, tick) + bars;
    // Ahead of the song its first bars go on.
    if (bar < 1) return tick + bars * tb.ticksPerBar;
    const to = barToTick(tb, bar);
    return to + Math.min(tick - barStart(tb, tick), meterAt(tb, to).ticksPerBar);
}

/**
 * Human/agent-facing label for a tick: `"bar.beat"` (e.g. `"3.2"`), extended to
 * `"bar.beat.tick"` only when the position is mid-beat — never a raw tick count, so
 * a player and the agent read the same musical coordinate.
 */
export function formatBarBeat(tb: Timebase, tick: number): string {
    const { bar, beat, tickInBeat } = tickToBarBeat(tb, tick);
    return tickInBeat === 0 ? `${bar}.${beat}` : `${bar}.${beat}.${tickInBeat}`;
}

/** Total length of the arrangement in ticks (last clip/automation end), >= one bar. What stands beside the song is no part of it. */
export function arrangementLengthTicks(arr: Arrangement): number {
    let last = 0;
    for (const track of arr.tracks) {
        if (track.aside) continue;
        for (const clip of track.clips) {
            last = Math.max(last, clip.startTick + Math.max(0, clip.lengthTick));
        }
        for (const lane of track.automation ?? []) {
            for (const p of lane.points) last = Math.max(last, p.tick);
        }
    }
    const tb = timebase(arr);
    // Round up to a whole bar so the ruler always ends on a bar line, min one bar.
    return Math.max(tb.ticksPerBar, barEnd(tb, last));
}

/**
 * How far into its source a clip's window moves when the window's start
 * moves `deltaTick` from `fromTick`, in the unit `sourceStart` holds: ticks
 * for MIDI, the sound's own frames for audio (as the conductor and the core
 * read it), through the tempo map between the two places, or by its own beats
 * where it follows the song's tempo.
 */
export function sourceDelta(arr: Arrangement, sourceId: string, fromTick: number, deltaTick: number): number {
    const source = arr.sources?.[sourceId];
    if (source?.kind !== 'audio' || deltaTick === 0) return deltaTick;
    if (source.naturalBpm) return Math.round(deltaTick * framesPerTick(source, arr));
    const map = buildTempoMap(arr);
    const seconds = (tickToSample(map, fromTick + deltaTick) - tickToSample(map, fromTick)) / map.sample_rate;
    return Math.round(seconds * source.sampleRate);
}
