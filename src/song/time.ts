// src/song/time.ts — the ONE place tick⇄bar/beat/seconds arithmetic lives. The GUI
// ruler, the Playhead, the agent's `describe_arrangement`, and a future bar.beat
// input all read from here, so a human and an agent always speak the same musical
// time (labels + bars.beats, never raw ticks). Pure: no engine, no clock — `conduct`
// owns the lowering to the render schedule; this is the authoring/display layer.

import type { Arrangement } from './types';
import { PPQ } from '../core/wire';
import { framesPerTick } from './loopTempo';
import { buildTempoMap, tickToSample, tickToSeconds as mapTickToSeconds } from './tempoMap';

/** Resolved timing constants for an arrangement (defaults applied). */
export interface Timebase {
    ppq: number;
    beatsPerBar: number;
    /** Ticks in one beat (a quarter = ppq in x/4; an eighth = ppq/2 in x/8). */
    ticksPerBeat: number;
    /** Ticks in one bar. */
    ticksPerBar: number;
    tempoBpm: number;
    /** Its tempos, where they change. */
    tempos?: Arrangement['tempos'];
}

export { PPQ as DEFAULT_PPQ };
const DEFAULT_TIME_SIGNATURE: [number, number] = [4, 4];

/** Resolve an arrangement's timebase (PPQ + time signature → ticks per beat/bar). */
export function timebase(arr: Pick<Arrangement, 'ppq' | 'timeSignature' | 'tempoBpm' | 'tempos'>): Timebase {
    const ppq = arr.ppq ?? PPQ;
    const [beatsPerBar, beatUnit] = arr.timeSignature ?? DEFAULT_TIME_SIGNATURE;
    // PPQ counts quarter notes; a beat of 1/beatUnit is (4/beatUnit) quarter notes.
    const ticksPerBeat = Math.round((ppq * 4) / beatUnit);
    return { ppq, beatsPerBar, ticksPerBeat, ticksPerBar: ticksPerBeat * beatsPerBar, tempoBpm: arr.tempoBpm, ...(arr.tempos && { tempos: arr.tempos }) };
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
    const bar = Math.floor(t / tb.ticksPerBar) + 1;
    const inBar = t % tb.ticksPerBar;
    const beat = Math.floor(inBar / tb.ticksPerBeat) + 1;
    const tickInBeat = inBar % tb.ticksPerBeat;
    return { bar, beat, tickInBeat };
}

/** The absolute tick at the start of a 1-based bar. */
export function barToTick(tb: Timebase, bar: number): number {
    return (Math.max(1, Math.floor(bar)) - 1) * tb.ticksPerBar;
}

/** The start of the bar a tick is in. */
export const barStart = (tb: Timebase, tick: number): number => Math.floor(tick / tb.ticksPerBar) * tb.ticksPerBar;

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
    return Math.max(tb.ticksPerBar, Math.ceil(last / tb.ticksPerBar) * tb.ticksPerBar);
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
