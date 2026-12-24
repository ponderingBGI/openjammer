// The arithmetic of a tempo map: ticks to seconds and to samples.

import { formatNumber } from '../core/protocol';
import { PPQ, type TempoMap, type TempoPoint } from '../core/wire';
import { beatTicks, timebase } from './time';
import type { Arrangement, SongMeter, SongTempo } from './types';

const DEFAULT_SAMPLE_RATE = 48_000;

type TempoMapArrangement = Pick<
    Arrangement,
    'ppq' | 'sampleRate' | 'tempoBpm' | 'tempos' | 'timeSignature' | 'meters'
>;

/** The slowest and the fastest a song goes, as the transport takes it. */
const TEMPO_RANGE = [10, 999] as const;

/** The tempos of an arrangement, and its meter, as a tempo map. */
export function buildTempoMap(arrangement: TempoMapArrangement): TempoMap {
    const ppq = arrangement.ppq ?? PPQ;
    const sampleRate = arrangement.sampleRate ?? DEFAULT_SAMPLE_RATE;
    const tempos = placed(arrangement.tempos ?? [{ tick: 0, bpm: arrangement.tempoBpm }], ppq, sampleRate);
    return normalizeTempoMap({
        ppq,
        sample_rate: sampleRate,
        tempos,
        meters: timebase(arrangement).meters.map(({ tick, bar, beatsPerBar, unit }) => ({
            tick, bar, divisions_per_bar: beatsPerBar, note_value: unit,
            sample: tickToSample({ ppq, sample_rate: sampleRate, tempos, meters: [] }, tick),
        })),
    });
}

/** The tempos with the whole frame each begins on, worked out from the one before it as the engine does. */
function placed(tempos: readonly SongTempo[], ppq: number, sampleRate: number): TempoPoint[] {
    const points: TempoPoint[] = [];
    for (const [index, { tick, bpm, glide }] of tempos.entries()) {
        const next = tempos[index + 1];
        const point = { tick, sample: 0, bpm_start: bpm, bpm_end: glide && next ? next.bpm : bpm, continuing: false };
        // Up to here the last point before it glides or holds to this one.
        const before = points.at(-1);
        if (before) point.sample = tickToSample({ ppq, sample_rate: sampleRate, tempos: [before, point], meters: [] }, tick, 0);
        points.push(point);
    }
    return points;
}

/**
 * The tempos as a song keeps them: from the beginning on, one at a place, none
 * that changes nothing. Absent when the song keeps the tempo it begins at.
 */
export function tidyTempos(tempos: readonly SongTempo[]): SongTempo[] | undefined {
    const [low, high] = TEMPO_RANGE;
    const placedAt = new Map<number, SongTempo>();
    for (const { tick, bpm, glide } of tempos) {
        const at = Math.max(0, Math.round(tick));
        // As exact as the engine's text keeps it, so that it reads back as the same song.
        placedAt.set(at, { tick: at, bpm: Number(Math.max(low, Math.min(high, bpm)).toPrecision(7)), ...(glide ? { glide } : {}) });
    }
    const sorted = [...placedAt.values()].sort((a, b) => a.tick - b.tick);
    if (!sorted.length) return undefined;
    // It begins at the first tempo there is.
    if (sorted[0]!.tick) sorted.unshift({ tick: 0, bpm: sorted[0]!.bpm });
    const kept: SongTempo[] = [];
    for (const [index, point] of sorted.entries()) {
        const next = sorted[index + 1];
        const { glide: _, ...holds } = point;
        const it: SongTempo = point.glide && next && next.bpm !== point.bpm ? point : holds;
        const before = kept.at(-1);
        if (!before || before.glide || it.glide || before.bpm !== it.bpm) kept.push(it);
    }
    return kept.length > 1 ? kept : undefined;
}

/**
 * The meters as a song keeps them: from the beginning on, each on a bar line of
 * the one before, none that changes nothing. Absent when it keeps the one it
 * begins in.
 */
export function tidyMeters(meters: readonly SongMeter[], ppq: number = PPQ): SongMeter[] | undefined {
    const [first, ...later] = [...meters].sort((a, b) => a.tick - b.tick);
    if (!first) return undefined;
    const kept: SongMeter[] = [{ ...first, tick: 0 }];
    for (const { tick, beats, unit } of later) {
        const before = kept.at(-1)!;
        const bar = beatTicks(ppq, before.unit) * before.beats;
        const at = before.tick + Math.round((tick - before.tick) / bar) * bar;
        // Two on one bar line: the later one is meant.
        if (at === before.tick) kept.pop();
        const ahead = kept.at(-1);
        if (ahead?.beats !== beats || ahead.unit !== unit) kept.push({ tick: at, beats, unit });
    }
    return kept.length > 1 ? kept : undefined;
}

/** The tempos and meters as the transport's `map` takes them, or nothing for a song of one tempo and one meter. */
export function mapText({ tempoBpm, tempos, meters, ppq = PPQ }: Pick<Arrangement, 'tempoBpm' | 'tempos' | 'meters' | 'ppq'>): string {
    if (!tempos && !meters) return '';
    return [
        ...(tempos ?? [{ tick: 0, bpm: tempoBpm, glide: false }]).map(({ tick, bpm, glide }) => `tempo ${formatNumber(tick / ppq)} ${formatNumber(bpm)}${glide ? ' ->' : ''}`),
        ...(meters ?? []).map(({ tick, beats, unit }) => `meter ${formatNumber(tick / ppq)} ${beats}/${unit}`),
    ].join('; ');
}

/** What `mapText` wrote. `null` for a map somebody wrote by hand that says more than a song keeps: it is left as it is. */
export function readMap(text: string, ppq: number = PPQ): { tempos: SongTempo[]; meters: SongMeter[] } | null {
    const tempos: SongTempo[] = [];
    const meters: SongMeter[] = [];
    for (const part of text.split(';').filter((said) => said.trim())) {
        const [, at, beats, unit] = /^\s*meter\s+(\S+)\s+(\d+)\/(\d+)\s*$/.exec(part) ?? [];
        if (at && Number(at) >= 0 && Number(beats) > 0 && Number(unit) > 0 && Number.isInteger((ppq * 4) / Number(unit))) {
            meters.push({ tick: Math.round(Number(at) * ppq), beats: Number(beats), unit: Number(unit) });
            continue;
        }
        const [, beat, bpm, glide] = /^\s*tempo\s+(\S+)\s+(\S+?)(\s+->)?\s*$/.exec(part) ?? [];
        if (!beat || !bpm || !(Number(beat) >= 0) || !(Number(bpm) > 0)) return null;
        tempos.push({ tick: Math.round(Number(beat) * ppq), bpm: Number(bpm), ...(glide ? { glide: true } : {}) });
    }
    return { tempos, meters };
}

/** The tempo at a place in the song, with a glide there as far as it has come. */
export function tempoAt(arrangement: TempoMapArrangement, tick: number): number {
    if (!arrangement.tempos) return arrangement.tempoBpm;
    const map = buildTempoMap(arrangement);
    const index = segmentAt(map.tempos, tick, (point) => point.tick);
    const point = map.tempos[index]!;
    const omega = rampOmega(map, point, map.tempos[index + 1]);
    return (60 * map.sample_rate) * (1 / samplesPerQuarter(map, point.bpm_start) + (omega * (tick - point.tick)) / map.ppq);
}

/** How many ticks a millisecond is at a place in the song. */
export const ticksPerMsAt = (arrangement: TempoMapArrangement, tick: number): number => ((arrangement.ppq ?? PPQ) * tempoAt(arrangement, tick)) / 60_000;

/** The tempos with `by` ticks of room at `at`, or with what lies from `at` to `behind` taken out. */
export function shiftTempos(arrangement: TempoMapArrangement, at: number, behind: number, by: number): SongTempo[] | undefined {
    const { tempos } = arrangement;
    if (!tempos) return undefined;
    const there = tempos.filter(({ tick }) => tick <= behind).at(-1) ?? tempos[0]!;
    const goesOn: SongTempo = { tick: behind + by, bpm: tempoAt(arrangement, behind), ...(there.glide ? { glide: true } : {}) };
    const ahead = tempos.filter(({ tick }) => tick < at);
    const after = tempos.filter(({ tick }) => tick > behind).map((point) => ({ ...point, tick: point.tick + by }));
    // Room keeps the tempo there is where it opens.
    const room: SongTempo[] = by > 0 && ahead.at(-1)?.glide ? [{ tick: at, bpm: tempoAt(arrangement, at) }] : [];
    return tidyTempos([...ahead, ...room, goesOn, ...after]);
}

/** The meters with `by` ticks of room at `at`, or with what lies from `at` to `behind` taken out: each goes on with its bars. */
export function shiftMeters(arrangement: Pick<Arrangement, 'ppq' | 'meters'>, at: number, behind: number, by: number): SongMeter[] | undefined {
    const { meters, ppq } = arrangement;
    if (!meters) return undefined;
    // Room before a meter's first bar line is bars of that meter.
    if (by > 0) return tidyMeters(meters.map((meter) => (meter.tick > at ? { ...meter, tick: meter.tick + by } : meter)), ppq);
    const there = meters.filter(({ tick }) => tick <= behind).at(-1) ?? meters[0]!;
    const ahead = meters.filter(({ tick }) => tick < at);
    const after = meters.filter(({ tick }) => tick > behind).map((meter) => ({ ...meter, tick: meter.tick + by }));
    return tidyMeters([...ahead, { ...there, tick: behind + by }, ...after], ppq);
}

/** The meters of the song in a new order: each piece keeps those it had. */
export function moveMeters({ ppq, meters }: Pick<Arrangement, 'ppq' | 'meters'>, pieces: readonly { from: number; to: number; at: number }[]): SongMeter[] | undefined {
    if (!meters) return undefined;
    return tidyMeters(pieces.flatMap(({ from, to, at }) => [
        { ...(meters.filter(({ tick }) => tick <= from).at(-1) ?? meters[0]!), tick: at },
        ...meters.filter(({ tick }) => tick > from && tick < to).map((meter) => ({ ...meter, tick: meter.tick - from + at })),
    ]), ppq);
}

/** The tempos of the song in a new order: each piece has those it had, and steps to the one of the next. */
export function moveTempos(arrangement: TempoMapArrangement, pieces: readonly { from: number; to: number; at: number }[]): SongTempo[] | undefined {
    const { tempos } = arrangement;
    if (!tempos) return undefined;
    return tidyTempos(pieces.flatMap(({ from, to, at }) => {
        const inside = tempos.filter(({ tick }) => tick > from && tick < to).map((point) => ({ ...point, tick: point.tick - from + at }));
        const begins: SongTempo = { tick: at, bpm: tempoAt(arrangement, from), ...(tempos.filter(({ tick }) => tick <= from).at(-1)?.glide ? { glide: true } : {}) };
        // A glide the piece ends in goes as far as it had come there.
        const cut = (inside.at(-1) ?? begins).glide && Number.isFinite(to) ? [{ tick: to - 1 - from + at, bpm: tempoAt(arrangement, to - 1) }] : [];
        return [begins, ...inside.filter(({ tick }) => !cut.length || tick < cut[0]!.tick), ...cut];
    }));
}

/** Validate and defensively clone a complete authored map before publication. */
function normalizeTempoMap(map: TempoMap): TempoMap {
    requirePositiveInteger(map.ppq, 'ppq');
    requirePositiveInteger(map.sample_rate, 'sample_rate');
    if (map.tempos.length === 0) throw new Error('tempo map needs a tempo point');
    if (map.meters.length === 0) throw new Error('tempo map needs a meter point');

    const tempos = map.tempos.map((point) => ({ ...point }));
    const meters = map.meters.map((point) => ({ ...point }));
    if (tempos[0].tick !== 0 || tempos[0].sample !== 0) {
        throw new Error('tempo map must start at tick/sample zero');
    }
    if (meters[0].tick !== 0 || meters[0].sample !== 0) {
        throw new Error('meter map must start at tick/sample zero');
    }

    tempos.forEach((point, index) => {
        requireNonNegativeInteger(point.tick, `tempos[${index}].tick`);
        requireNonNegativeInteger(point.sample, `tempos[${index}].sample`);
        requirePositiveFinite(point.bpm_start, `tempos[${index}].bpm_start`);
        requirePositiveFinite(point.bpm_end, `tempos[${index}].bpm_end`);
        const previous = tempos[index - 1];
        if (previous && (point.tick <= previous.tick || point.sample <= previous.sample)) {
            throw new Error('tempo ticks and samples must be strictly increasing');
        }
    });

    meters.forEach((point, index) => {
        requireNonNegativeInteger(point.tick, `meters[${index}].tick`);
        requireNonNegativeInteger(point.sample, `meters[${index}].sample`);
        requirePositiveInteger(point.bar, `meters[${index}].bar`);
        requirePositiveInteger(point.divisions_per_bar, `meters[${index}].divisions_per_bar`);
        requirePositiveInteger(point.note_value, `meters[${index}].note_value`);
        const previous = meters[index - 1];
        if (!previous) return;
        if (point.tick <= previous.tick || point.sample <= previous.sample) {
            throw new Error('meter ticks and samples must be strictly increasing');
        }
        const priorBarTicks =
            ((map.ppq * 4) / previous.note_value) * previous.divisions_per_bar;
        if (!Number.isInteger(priorBarTicks) || (point.tick - previous.tick) % priorBarTicks !== 0) {
            throw new Error(`meters[${index}] must be on a bar boundary`);
        }
    });

    return { ppq: map.ppq, sample_rate: map.sample_rate, tempos, meters };
}

/** Convert a musical tick through a complete tempo map. */
export function tickToSeconds(map: TempoMap, tick: number, index = segmentAt(map.tempos, tick, (point) => point.tick)): number {
    const point = map.tempos[index];
    const next = map.tempos[index + 1];
    const deltaQuarters = (tick - point.tick) / map.ppq;
    const secondsAtPoint = point.sample / map.sample_rate;
    const omega = rampOmega(map, point, next);
    if (omega === 0) {
        // Preserve the exact operation ordering of time.ts's former scalar path.
        return secondsAtPoint + (tick - point.tick) *
            (60 / (point.bpm_start * map.ppq));
    }
    const spq0 = samplesPerQuarter(map, point.bpm_start);
    return secondsAtPoint + Math.log1p(spq0 * omega * deltaQuarters) /
        omega / map.sample_rate;
}

/** Resolve an authored tick to the whole sample it falls on. */
export function tickToSample(map: TempoMap, tick: number, index?: number): number {
    return Math.max(0, Math.round(tickToSeconds(map, tick, index) * map.sample_rate));
}

/** Resolve an engine timeline sample back through the same authored map. */
export function sampleToTick(map: TempoMap, sample: number): number {
    return secondsToTick(map, sample / map.sample_rate);
}

/** Convert seconds through a complete tempo map to a fractional musical tick. */
export function secondsToTick(map: TempoMap, seconds: number): number {
    const sample = seconds * map.sample_rate;
    const index = segmentAt(map.tempos, sample, (point) => point.sample);
    const point = map.tempos[index];
    const next = map.tempos[index + 1];
    const deltaSamples = sample - point.sample;
    const omega = rampOmega(map, point, next);
    if (omega === 0) {
        return point.tick + (seconds - point.sample / map.sample_rate) /
            (60 / (point.bpm_start * map.ppq));
    }
    const spq0 = samplesPerQuarter(map, point.bpm_start);
    const deltaQuarters = Math.expm1(omega * deltaSamples) / (spq0 * omega);
    return point.tick + deltaQuarters * map.ppq;
}

function rampOmega(map: TempoMap, point: TempoPoint, next: TempoPoint | undefined): number {
    if (!next) return 0;
    const endBpm = point.continuing ? next.bpm_start : point.bpm_end;
    if (endBpm === point.bpm_start) return 0;
    const spq0 = samplesPerQuarter(map, point.bpm_start);
    const spq1 = samplesPerQuarter(map, endBpm);
    const durationQuarters = (next.tick - point.tick) / map.ppq;
    return (1 / spq1 - 1 / spq0) / durationQuarters;
}

function samplesPerQuarter(map: TempoMap, bpm: number): number {
    return map.sample_rate * 60 / bpm;
}

function segmentAt<T>(points: readonly T[], value: number, coordinate: (point: T) => number): number {
    let low = 0;
    let high = points.length;
    while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        if (coordinate(points[middle]) <= value) low = middle + 1;
        else high = middle;
    }
    return Math.max(0, low - 1);
}

function requirePositiveFinite(value: number, name: string): void {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
}

function requirePositiveInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
}

function requireNonNegativeInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
}
