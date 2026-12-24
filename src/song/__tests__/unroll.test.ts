import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateAutomation, setTrackParamSource, trackOutputParams, type AddressableParam } from '../automation';
import { heardOf } from '../rounds';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../types';
import { silentIn, unrolled, type HeardRound } from '../unroll';
import { applyVerbs } from '../verbs';

const BAR = 3840;
const LOOP = { id: 'loop', name: 'Loop', kind: 'loop' as const, startTick: BAR, endTick: 3 * BAR };
const LONG = LOOP.endTick - LOOP.startTick;

const note = (id: string, tick: number, pitch: number, durTick = 240): ArrangementNote => ({ id, tick, durTick, pitch, vel: 100 });
const midi = (id: string, notes: ArrangementNote[], lengthTick = BAR) => ({ id, kind: 'midi' as const, name: id, lengthTick, notes });
const clip = (id: string, sourceId: string, startTick: number, lengthTick: number, more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id, sourceId, startTick, lengthTick, ...more });
const track = (id: string, clips: ArrangementClip[], more: Partial<ArrangementTrack> = {}): ArrangementTrack => ({ id, ref: id, name: id, clips, ...more }) as ArrangementTrack;

/** Drums that repeat a bar through the loop, a bass of two bars in it, and a bar of bass behind it. */
const song = (more: Partial<Arrangement> = {}): Arrangement => ({
    name: 'Song', ppq: 960, tempoBpm: 120, graph: { nodes: [], connections: [] },
    sources: { beat: midi('beat', [note('kick', 0, 36)]), bass: midi('bass', [note('low', 0, 40), note('up', BAR, 47)], LONG), outro: midi('outro', [note('end', 0, 50)]) },
    tracks: [
        track('drums', [clip('d', 'beat', BAR, LONG, { round: BAR })]),
        track('bass', [clip('b', 'bass', BAR, LONG), clip('o', 'outro', 3 * BAR, BAR)]),
    ],
    locations: [LOOP],
    ...more,
}) as unknown as Arrangement;
const change = (arrangement: Arrangement, id: string, more: Partial<ArrangementTrack>): Arrangement => ({ ...arrangement, tracks: arrangement.tracks.map((item) => (item.id === id ? { ...item, ...more } : item)) });
const round = (heard: Arrangement, more: Partial<HeardRound> = {}): HeardRound => ({ song: heard, silent: [{ at: 0, who: silentIn(heard) }], dials: new Map(), ...more });

let minted = 0;
const mint = (prefix: string) => `${prefix}:${++minted}`;
const unroll = (arrangement: Arrangement, rounds: HeardRound[]) => applyVerbs(arrangement, unrolled(arrangement, LOOP, rounds, mint)).next;
const trackOf = (arrangement: Arrangement, id: string) => arrangement.tracks.find((item) => item.id === id)!;
/** Where the clips of a track lie, in bars. */
const bars = (arrangement: Arrangement, id: string) => trackOf(arrangement, id).clips.map(({ startTick, lengthTick }) => [startTick / BAR, lengthTick / BAR]).sort((a, b) => a[0]! - b[0]!);
/** What is heard of a track: `[pitch, bar]`. */
const heard = (arrangement: Arrangement, id: string) => trackOf(arrangement, id).clips.flatMap((item) => {
    const source = arrangement.sources![item.sourceId]!;
    return source.kind === 'midi' ? source.notes.flatMap((one) => heardOf(one, item).map(({ tick }) => [one.pitch, tick / BAR])) : [];
}).sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);

beforeEach(() => { minted = 0; });
afterEach(() => setTrackParamSource(null));

describe('a loop unrolled', () => {
    it('is nothing for one round', () => {
        expect(unrolled(song(), LOOP, [round(song())], mint)).toEqual([]);
    });

    it('leaves a finished song beside it where it is, and the loop still goes along', () => {
        const beside = song({ tracks: [...song().tracks, track('done', [clip('whole', 'outro', 0, 8 * BAR)], { aside: true })] });
        const alone = change(beside, 'drums', { solo: true });
        const out = unroll(alone, [round(beside), round(alone)]);
        expect(trackOf(out, 'done')).toEqual(trackOf(beside, 'done'));
        expect(silentIn(alone)).toEqual(new Set(['bass']));
        expect(out.locations![0]).toMatchObject({ endTick: 5 * BAR });
    });

    it('keeps what came the same each time one clip that repeats, and what stood behind goes along', () => {
        const out = unroll(song(), [round(song()), round(song()), round(song())]);
        expect(bars(out, 'drums')).toEqual([[1, 6]]);
        expect(trackOf(out, 'drums').clips[0]).toMatchObject({ sourceId: 'beat', round: BAR });
        expect(bars(out, 'bass')).toEqual([[1, 6], [7, 1]]);
        expect(heard(out, 'bass')).toEqual([[40, 1], [47, 2], [40, 3], [47, 4], [40, 5], [47, 6], [50, 7]]);
        expect(out.locations).toEqual([expect.objectContaining({ kind: 'loop', startTick: BAR, endTick: 7 * BAR })]);
        expect(Object.keys(out.sources!).sort()).toEqual(['bass', 'beat', 'outro']);
    });

    it('leaves the line of a clip\'s gain where it was in the music, in every round', () => {
        const envelope = [{ tick: 0, gain: 1 }, { tick: BAR, gain: 0 }];
        const now = song();
        const swells = change(now, 'drums', { clips: trackOf(now, 'drums').clips.map((item) => ({ ...item, envelope })) });
        const out = unroll(swells, [round(swells), round(swells)]);
        expect(trackOf(out, 'drums').clips.map(({ startTick, lengthTick, envelope: line }) => [startTick, lengthTick, line]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([[BAR, LONG, envelope], [BAR + LONG, LONG, envelope]]);
    });

    it('leaves a gap where a track was silent, also from the middle of a round on', () => {
        const all = song();
        const noBass = change(all, 'bass', { mute: true });
        const out = unroll(all, [
            round(noBass),
            round(all, { silent: [{ at: 0, who: new Set(['bass']) }, { at: BAR, who: new Set() }] }),
            round(all),
        ]);
        expect(bars(out, 'bass')).toEqual([[4, 1], [5, 2], [7, 1]]);
        expect(heard(out, 'bass')).toEqual([[47, 4], [40, 5], [47, 6], [50, 7]]);
        expect(bars(out, 'drums')).toEqual([[1, 6]]);
    });

    it('leaves a gap for a clip that was muted for a while, and keeps one that was muted all along', () => {
        const all = song();
        const quiet = change(all, 'bass', { clips: trackOf(all, 'bass').clips.map((item) => (item.id === 'b' ? { ...item, mute: true } : item)) });
        const out = unroll(quiet, [round(all), round(quiet, { silent: [{ at: 0, who: new Set() }, { at: BAR, who: new Set(['b']) }] }), round(quiet)]);
        expect(trackOf(out, 'bass').clips.map(({ startTick, lengthTick, mute }) => [startTick / BAR, lengthTick / BAR, mute ?? false]).sort((a, b) => Number(a[0]) - Number(b[0])))
            .toEqual([[1, 2, false], [3, 1, false], [5, 2, true], [7, 1, false]]);
    });

    it('switches on what was heard once and leaves silent what never was, for the gaps say it now', () => {
        const last = change(song(), 'drums', { mute: true });
        const out = unroll(last, [round(song()), round(last)]);
        expect(trackOf(out, 'drums').mute).toBeFalsy();
        expect(bars(out, 'drums')).toEqual([[1, 2]]);

        const never = change(song(), 'drums', { mute: true });
        const still = unroll(never, [round(never), round(never)]);
        expect(trackOf(still, 'drums').mute).toBe(true);
        // A track that stayed silent all along keeps nothing in the stretch; its mute is as it was.
        expect(bars(still, 'drums')).toEqual([]);
    });

    it('takes a solo for the others being silent, and ends it', () => {
        const solo = change(song(), 'drums', { solo: true });
        expect([...silentIn(solo)]).toEqual(['bass']);
        const out = unroll(solo, [round(song()), round(solo)]);
        expect(trackOf(out, 'drums').solo).toBeFalsy();
        expect(bars(out, 'bass')).toEqual([[1, 2], [5, 1]]);
    });

    it('has what was played in a round from that round on, and other notes than now as they were', () => {
        const now = song();
        const then = { ...now, sources: { ...now.sources, bass: midi('bass', [note('low', 0, 40)], LONG) } } as Arrangement;
        const more = { ...now, tracks: now.tracks.map((item) => (item.id === 'drums' ? { ...item, clips: [...item.clips, clip('hat', 'hat', BAR, LONG)] } : item)), sources: { ...now.sources, hat: midi('hat', [note('h', 480, 42)], LONG) } } as Arrangement;
        const out = unroll(more, [round(then), round(then), round(more)]);
        expect(heard(out, 'bass')).toEqual([[40, 1], [40, 3], [40, 5], [47, 6], [50, 7]]);
        expect(heard(out, 'drums').filter(([pitch]) => pitch === 42)).toEqual([[42, 5.125]]);
        // The two rounds that were the same are one clip of one source more, with notes of its own.
        expect(bars(out, 'bass')).toEqual([[1, 4], [5, 2], [7, 1]]);
        const sources = Object.values(out.sources!);
        expect(sources).toHaveLength(5);
        const ids = sources.flatMap((source) => (source.kind === 'midi' ? source.notes.map(({ id }) => id) : []));
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('leaves a take on the layer it lay on, over the others in the round where it was chosen', () => {
        const now = song();
        const chosen = change(now, 'bass', { clips: [...trackOf(now, 'bass').clips, clip('take', 'outro', BAR, BAR, { layerIndex: 2 })] });
        const out = unroll(chosen, [round(now), round(chosen)]);
        expect(bars(out, 'bass')).toEqual([[1, 4], [3, 1], [5, 1]]);
        expect(trackOf(out, 'bass').clips.find(({ startTick }) => startTick === 3 * BAR)!.layerIndex).toBe(2);
    });

    it('does not mind that a source which plays the same is another object', () => {
        const now = song();
        const read = JSON.parse(JSON.stringify(now)) as Arrangement;
        const out = unroll(now, [round(read), round(now)]);
        expect(bars(out, 'bass')).toEqual([[1, 4], [5, 1]]);
        expect(Object.keys(out.sources!)).toHaveLength(3);
    });

    it('is undone in one step', () => {
        const before = song();
        const muted = change(before, 'bass', { mute: true });
        const { next, inverse } = applyVerbs(before, unrolled(before, LOOP, [round(muted), round(before)], mint));
        expect(next).not.toEqual(before);
        const back = applyVerbs(next, inverse).next;
        expect(back.locations).toEqual(before.locations);
        for (const id of ['drums', 'bass']) expect(heard(back, id)).toEqual(heard(before, id));
        expect(bars(back, 'bass')).toEqual(bars(before, 'bass'));
    });
});

describe('levels and dials in a loop unrolled', () => {
    const CUTOFF: AddressableParam = { ref: 'filter.cutoff', id: 0, name: 'cutoff', min: 0, max: 1, default: 0, label: { group: 'Filter', name: 'cutoff' } };
    beforeEach(() => setTrackParamSource((_song, item) => [...trackOutputParams(item), ...(item.id === 'bass' ? [CUTOFF] : [])]));
    const laneOf = (arrangement: Arrangement, ref: string) => trackOf(arrangement, 'bass').automation!.find((lane) => lane.ref === ref)!;
    const at = (arrangement: Arrangement, ref: string, tick: number) => evaluateAutomation(laneOf(arrangement, ref).points, tick, laneOf(arrangement, ref).interp)!;

    it('turns a dial in the round where a hand did, and leaves it there', () => {
        const turned = new Map([['filter.cutoff', { before: 0.2, points: [{ tick: 0, value: 0.2 }, { tick: BAR, value: 0.8 }] }]]);
        const out = unroll(song(), [round(song()), round(song(), { dials: turned }), round(song())]);
        const cutoff = (bar: number) => at(out, 'filter.cutoff', bar * BAR);
        expect(cutoff(1.5)).toBeCloseTo(0.2);
        expect(cutoff(2.9)).toBeCloseTo(0.2);
        expect(cutoff(4)).toBeCloseTo(0.8);
        expect(cutoff(6.5)).toBeCloseTo(0.8);
    });

    it('repeats a line that is there already with each round, and moves on what stood behind', () => {
        const lane = { id: 'l', ref: 'filter.cutoff', param: 0, interp: 'Linear' as const, points: [{ tick: BAR, value: 0 }, { tick: 3 * BAR - 1, value: 1 }, { tick: 4 * BAR, value: 0.5 }] };
        const drawn = change(song(), 'bass', { automation: [lane] });
        const out = unroll(drawn, [round(drawn), round(drawn)]);
        const cutoff = (tick: number) => at(out, 'filter.cutoff', tick);
        expect(cutoff(2 * BAR)).toBeCloseTo(0.5, 2);
        expect(cutoff(3 * BAR)).toBeCloseTo(0, 2);
        expect(cutoff(4 * BAR)).toBeCloseTo(0.5, 2);
        expect(cutoff(6 * BAR)).toBeCloseTo(0.5, 2);
        expect(laneOf(out, 'filter.cutoff').points.at(-1)).toEqual({ tick: 6 * BAR, value: 0.5 });
    });
});
