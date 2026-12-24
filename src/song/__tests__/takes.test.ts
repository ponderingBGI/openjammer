/** Takes over each other on a track: which is heard, choosing one for a stretch, and what is left of it all. */

import { describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { hearTake } from '../editingActions';
import { moveClips } from '../ops';
import { heardOfTakes, isCovered, keepHeard, picksOf, pickTake, stepTake, stretchOf, takeHeard, takeRows, takesIn, withTakes } from '../takes';
import type { Arrangement, ArrangementClip } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const source = (id: string) => ({ id, kind: 'audio' as const, name: id, blob: `blob:${id}`, sampleRate: 48_000, channels: 1, frames: 48_000 * 60 });
/** A clip of the sound `id`: at 120 beats a minute a beat, 960 ticks, is 24,000 frames. */
const clip = (id: string, startTick: number, lengthTick: number, layerIndex?: number, more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id, sourceId: id, startTick, lengthTick, ...(layerIndex ? { layerIndex } : {}), ...more });
const song = (...clips: ArrangementClip[]): Arrangement => ({
    name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
    sources: Object.fromEntries(['a', 'b', 'c'].map((id) => [id, source(id)])) as unknown as Arrangement['sources'],
    tracks: [{ id: 't', ref: 't', clips }],
});
let minted = 0;
const mint = () => `new-${++minted}`;
/** Do it, and see that undo brings back what was. */
function after(before: Arrangement, verbs: Verb[]): Arrangement {
    const { next, inverse } = applyVerbs(before, verbs);
    const back = applyVerbs(next, inverse).next.tracks[0]!.clips;
    expect([...back].sort((x, y) => (x.id! < y.id! ? -1 : 1))).toEqual([...before.tracks[0]!.clips].sort((x, y) => (x.id! < y.id! ? -1 : 1)));
    return next;
}
/** What is heard, as `a0-960 b960-1920`. */
const heard = (arr: Arrangement, to = 3840) => heardOfTakes(arr, arr.tracks[0]!, 0, to).map(({ take, from, to: end }) => `${take.id}${from}-${end}`).join(' ');
const pick = (arr: Arrangement, id: string, from: number, to: number) => after(arr, pickTake(arr, arr.tracks[0]!, arr.tracks[0]!.clips.find((one) => one.id === id)!, from, to, mint));
const picks = (arr: Arrangement) => [...picksOf(arr, arr.tracks[0]!)].map(([one, of]) => `${of.id}${one.startTick}-${one.startTick + one.lengthTick}`).sort().join(' ');

const THREE = song(clip('a', 0, 3840), clip('b', 0, 3840, 1), clip('c', 0, 3840, 2));

describe('takes over each other', () => {
    it('are heard from the top, and stay whole when another is chosen for a stretch', () => {
        expect(heard(THREE)).toBe('c0-3840');
        const one = pick(THREE, 'a', 960, 1920);
        expect(heard(one)).toBe('c0-960 a960-1920 c1920-3840');
        expect(takesIn(one, one.tracks[0]!, 0, 3840).map(({ id }) => id)).toEqual(['a', 'b', 'c']);
        // It plays the very samples the take has there.
        const [part] = [...picksOf(one, one.tracks[0]!).keys()];
        expect(part).toMatchObject({ sourceId: 'a', sourceStart: 24_000, layerIndex: 3 });
    });

    it('are chosen again and again without falling to pieces', () => {
        const two = pick(pick(THREE, 'a', 0, 1920), 'b', 960, 2880);
        expect(heard(two)).toBe('a0-960 b960-2880 c2880-3840');
        // In the middle of one: it is heard on both sides.
        expect(heard(pick(two, 'a', 1440, 1920))).toBe('a0-960 b960-1440 a1440-1920 b1920-2880 c2880-3840');
        // Side by side, of one take, it is one.
        const wide = pick(pick(THREE, 'a', 0, 960), 'a', 960, 1920);
        expect(picks(wide)).toBe('a0-1920');
        // The topmost needs none of its own.
        expect(picks(pick(two, 'c', 0, 3840))).toBe('');
        expect(pick(two, 'c', 0, 3840).tracks[0]!.clips.map(({ id }) => id).sort()).toEqual(['a', 'b', 'c']);
    });

    it('go round by one key, and back', () => {
        const at = (arr: Arrangement) => takeHeard(arr, arr.tracks[0]!, 960, 1920).at;
        const step = (arr: Arrangement, way: 1 | -1) => after(arr, stepTake(arr, ['t'], 960, 1920, way, mint));
        let now = THREE;
        expect([1, 1, 1, -1, -1].map((way) => at(now = step(now, way as 1 | -1)))).toEqual([0, 1, 2, 1, 0]);
        expect(heard(now)).toBe('c0-960 a960-1920 c1920-3840');
        expect(stepTake(song(clip('a', 0, 3840)), ['t'], 0, 3840, 1, mint)).toEqual([]);
    });

    it('of which the last was stopped early stay as long as they are', () => {
        for (const last of [3700, 1500]) {
            const early = song(clip('a', 0, 3840), clip('b', 0, 3840, 1), clip('c', 0, last, 2));
            const { from, to } = stretchOf(early, [early.tracks[0]!.clips[2]!]);
            expect([from, to]).toEqual([0, 3840]);
            const step = (arr: Arrangement, way: 1 | -1 = 1) => after(arr, stepTake(arr, ['t'], from, to, way, mint));
            const one = step(early);
            expect(heard(one)).toBe('a0-3840');
            const two = step(one);
            expect(heard(two)).toBe('b0-3840');
            expect(heard(step(two))).toBe(`c0-${last} b${last}-3840`);
            expect(heard(step(step(two), -1))).toBe('b0-3840');
        }
    });

    it('reach no further than to what else was played or chosen there', () => {
        const reach = (arr: Arrangement, id: string) => stretchOf(arr, arr.tracks[0]!.clips.filter((one) => one.id === id));
        const over = song(clip('a', 0, 3840), clip('b', 960, 480, 1), clip('c', 2880, 480, 1));
        expect(reach(over, 'b')).toEqual({ from: 960, to: 1440 });
        expect(reach(song(clip('a', 0, 3840), clip('b', 0, 480, 1), clip('c', 2880, 480, 1)), 'b')).toEqual({ from: 0, to: 2880 });
        // Over its end, or its beginning, lies another.
        expect(reach(song(clip('a', 0, 3840), clip('b', 0, 1500, 1), clip('c', 1400, 1600, 2)), 'b')).toEqual({ from: 0, to: 1500 });
        expect(reach(song(clip('a', 0, 3840), clip('b', 2880, 960, 1), clip('c', 500, 2500, 2)), 'b')).toEqual({ from: 2880, to: 3840 });
        // What was chosen further on stays, all the way round.
        const early = song(clip('a', 0, 3840), clip('b', 0, 3840, 1), clip('c', 0, 960, 2));
        let now = pick(early, 'a', 1920, 2880);
        const { from, to } = reach(now, 'c');
        expect([from, to]).toEqual([0, 1920]);
        for (let round = 0; round < 3; round++) now = after(now, stepTake(now, ['t'], from, to, 1, mint));
        expect(heard(now)).toBe('c0-960 b960-1920 a1920-2880 b2880-3840');
    });

    it('go together on every track, as far as they can on each', () => {
        const one = song(clip('a', 0, 3840), clip('c', 0, 1500, 1)).tracks[0]!;
        const two = { ...one, id: 'u', ref: 'u', clips: [clip('a2', 0, 3840), clip('c2', 0, 1500, 1), clip('d', 2000, 1000, 2)] };
        const kit = { ...song(), tracks: [one, two, { ...one, id: 'v', ref: 'v', clips: [clip('alone', 0, 1500)] }] };
        expect(stretchOf(kit, [one.clips[1]!, two.clips[1]!, kit.tracks[2]!.clips[0]!])).toEqual({ from: 0, to: 2000 });
    });

    it('may be sounds that were heard at once: then one of them is', () => {
        const both = song(clip('a', 0, 3840), clip('b', 0, 3840));
        expect(takeHeard(both, both.tracks[0]!, 0, 3840)).toMatchObject({ at: undefined });
        const one = after(both, stepTake(both, ['t'], 0, 3840, 1, mint));
        expect(heard(one)).toBe('a0-3840');
        expect(heard(after(one, stepTake(one, ['t'], 0, 3840, 1, mint)))).toBe('b0-3840');
    });

    it('reach as far as they are, and leave a silenced one out', () => {
        const short = song(clip('a', 0, 3840), clip('b', 960, 960, 1), clip('c', 0, 3840, 2, { mute: true }));
        expect(heard(short)).toBe('a0-960 b960-1920 a1920-3840');
        expect(takesIn(short, short.tracks[0]!, 0, 3840).map(({ id }) => id)).toEqual(['a', 'b']);
        expect(heard(pick(short, 'a', 0, 3840))).toBe('a0-3840');
    });

    it('lie in rows of their own, and those under others are known', () => {
        const rows = (arr: Arrangement) => takeRows(arr, arr.tracks[0]!).map((row) => row.map(({ id }) => id).join());
        const mixed = song(clip('a', 0, 960), clip('b', 0, 960, 1), clip('c', 1920, 960), clip('d', 1920, 960, 1), clip('alone', 4800, 960));
        expect(rows(mixed)).toEqual(['a,c', 'b,d']);
        expect(rows(pick(THREE, 'a', 960, 1920))).toEqual(['a', 'b', 'c']);
        // Two that only meet at their ends are one after the other.
        expect(rows(song(clip('a', 0, 960), clip('b', 900, 960)))).toEqual([]);
        const covered = (arr: Arrangement) => arr.tracks[0]!.clips.filter((one) => isCovered(arr.tracks[0]!, one)).map(({ id }) => id);
        expect(covered(THREE)).toEqual(['a', 'b']);
        expect(covered(song(clip('a', 0, 3840), clip('b', 0, 1920, 1), clip('c', 1920, 1920, 1)))).toEqual(['a']);
        expect(covered(song(clip('a', 0, 3840), clip('b', 0, 1900, 1), clip('c', 1920, 1920, 1)))).toEqual([]);
    });

    it('keep their fades at their own ends', () => {
        const faded = song(clip('a', 0, 3840, 0, { fadeIn: { lengthTick: 240, shape: 'linear' }, fadeOut: { lengthTick: 240, shape: 'linear' } }), clip('b', 0, 3840, 1));
        const parts = [...picksOf(pick(faded, 'a', 0, 960), pick(faded, 'a', 0, 960).tracks[0]!).keys()];
        expect(parts.every((one) => one.fadeIn && !one.fadeOut)).toBe(true);
    });
});

describe('takes that were chosen from', () => {
    const chosen = pick(THREE, 'a', 960, 1920);
    const far = { ...chosen, tracks: [{ ...chosen.tracks[0]!, clips: [...chosen.tracks[0]!.clips, clip('b', 7680, 960)].map((one, at) => (at === 4 ? { ...one, id: 'far' } : one)) }] };

    it('are moved as one, and others alone', () => {
        const part = [...picksOf(far, far.tracks[0]!).keys()][0]!;
        expect(withTakes(far, [part.id!]).sort()).toEqual(['a', 'b', 'c', part.id!].sort());
        expect(withTakes(far, ['far'])).toEqual(['far']);
        expect(withTakes(THREE, ['c'])).toEqual(['c']);
        expect(heard(after(far, moveClips(far, ['c'], 960).verbs), 7680)).toBe('c960-1920 a1920-2880 c2880-4800');
    });

    it('are left as what was heard of them, one after the other', () => {
        const { verbs, clipIds } = keepHeard(far, far.tracks[0]!, far.tracks[0]!.clips[0]!, mint);
        const kept = after(far, verbs).tracks[0]!.clips;
        expect(kept.map(({ sourceId, startTick, lengthTick, sourceStart = 0, layerIndex }) => [sourceId, startTick, lengthTick, sourceStart, layerIndex])).toEqual([
            ['c', 0, 960, 0, undefined], ['a', 960, 960, 24_000, undefined], ['c', 1920, 1920, 48_000, undefined], ['b', 7680, 960, 0, undefined],
        ]);
        expect(clipIds).toHaveLength(3);
    });
});

describe('going from take to take by key', () => {
    const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection;
    const now = () => useArrangementStore.getState().arrangement!;
    const choose = (selection: Parameters<ReturnType<typeof useEditingContextStore.getState>['setSelection']>[1]) => useEditingContextStore.getState().setSelection('arrangement', selection);

    it('leaves a clip chosen where one was: the one that is heard, for as long as it began', () => {
        // The last was stopped early, and the others are as long as they were.
        useArrangementStore.setState({ arrangement: song(clip('a', 0, 3840), clip('b', 0, 3840, 1), clip('c', 0, 1500, 2)) });
        for (const chosen of ['c', 'c']) {
            choose({ clipIds: [chosen] });
            for (const [take, sounds] of [[1, 'a0-3840'], [2, 'b0-3840'], [3, 'c0-1500 b1500-3840']] as const) {
                expect(hearTake(1)).toEqual({ take, of: 3 });
                expect(heard(now())).toBe(sounds);
            }
        }
        // The middle one is shorter than the others: behind it, what was heard is.
        useArrangementStore.setState({ arrangement: song(clip('a', 0, 3840), clip('b', 0, 2880, 1), clip('c', 0, 3840, 2)) });
        choose({ clipIds: ['c'] });
        for (const [take, sounds] of [[1, 'a0-3840'], [2, 'b0-2880 a2880-3840'], [3, 'c0-3840'], [1, 'a0-3840']] as const) {
            expect(hearTake(1)).toEqual({ take, of: 3 });
            expect(heard(now())).toBe(sounds);
            expect(chosen().timeRange).toBeNull();
            const on = now().tracks[0]!.clips.filter(({ id }) => chosen().clipIds.includes(id!));
            expect(on.map(({ sourceId }) => sourceId)).toEqual([sounds[0]]);
        }
    });

    it('leaves a stretch of time marked where one was', () => {
        const timeRange = { fromTick: 960, toTick: 1920, trackIds: ['t'] };
        useArrangementStore.setState({ arrangement: THREE });
        choose({ timeRange });
        expect(hearTake(-1)).toEqual({ take: 2, of: 3 });
        expect(chosen()).toMatchObject({ timeRange, clipIds: [] });
    });
});
