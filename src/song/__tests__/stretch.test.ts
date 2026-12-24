import { describe, expect, it } from 'vitest';
import { captureCutBuffer } from '../../store/clipboardStore';
import { emptySelection } from '../../store/editingContextStore';
import { evaluateAutomation } from '../automation';
import { partOfLine, replaceInLine } from '../lines';
import { normalizeArrangement } from '../normalize';
import { pasteCutBuffer } from '../ops';
import { levelAt } from '../../components/Arrangement/clipShape';
import { again, carried, isSilenced, lanesDown, levelled, silenced, type Stretch } from '../stretch';
import type { Arrangement, AutomationLane, AutomationPoint } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const BEAT = 960;
const clip = (id: string, at: number, beats: number) => ({ id, sourceId: 'src:midi:m0', startTick: at * BEAT, lengthTick: beats * BEAT });
/** Three tracks; the one in the middle is empty. */
const song = (points?: AutomationPoint[], interp: AutomationLane['interp'] = 'Linear'): Arrangement => normalizeArrangement({
    name: 'parts', tempoBpm: 120, ppq: BEAT, idCounter: 99,
    sources: { 'src:midi:m0': { id: 'src:midi:m0', kind: 'midi', name: 'Riff', lengthTick: 8 * BEAT, notes: [] } },
    locations: [{ id: 'end', name: 'End', kind: 'mark', startTick: 8 * BEAT }],
    graph: { nodes: ['keys', 'pad', 'bass', 'lead'].map((ref) => ({ ref, type: 'keys' })), connections: [] },
    tracks: [
        { id: 'a', ref: 'keys', name: 'Keys', clips: [clip('long', 0, 8)], ...(points && { automation: [{ id: 'lane', ref: 'keys', param: 1, interp, points }] }) },
        { id: 'b', ref: 'pad', name: 'Pad', clips: [] },
        { id: 'c', ref: 'bass', name: 'Bass', clips: [clip('first', 1, 1), clip('second', 4, 2)] },
        { id: 'd', ref: 'lead', name: 'Lead', clips: [] },
    ],
});
const stretch = (from: number, to: number, ...trackIds: string[]): Stretch => ({ fromTick: from * BEAT, toTick: to * BEAT, trackIds });
const all = ['a', 'b', 'c', 'd'];
let made = 0;
const mint = (prefix: string) => `${prefix}-${1000 + made++}`;
const after = (arr: Arrangement, verbs: Verb[]) => applyVerbs(arr, verbs).next;
const spans = (arr: Arrangement, id: string) => arr.tracks.find((track) => track.id === id)!.clips
    .map((one) => [one.startTick / BEAT, one.lengthTick / BEAT, (one.sourceStart ?? 0) / BEAT])
    .sort((one, other) => one[0]! - other[0]!);
const line = (arr: Arrangement, beat: number) => {
    const lane = arr.tracks[0]!.automation![0]!;
    return evaluateAutomation(lane.points, beat * BEAT, lane.interp)!;
};

describe('a marked part once more', () => {
    it('takes the place of what its tracks play behind it, and the others go on', () => {
        const next = after(song(), again(song(), stretch(1, 3, 'a'), mint));
        expect(spans(next, 'a')).toEqual([[0, 3, 0], [3, 2, 1], [5, 3, 5]]);
        expect(spans(next, 'c')).toEqual([[1, 1, 0], [4, 2, 0]]);
        expect(next.locations![0]!.startTick).toBe(8 * BEAT);
    });

    it('through all tracks makes the song longer, and what is behind goes along', () => {
        const next = after(song(), again(song(), stretch(0, 2, ...all), mint));
        expect(spans(next, 'a')).toEqual([[0, 2, 0], [2, 2, 0], [4, 6, 2]]);
        expect(spans(next, 'c')).toEqual([[1, 1, 0], [3, 1, 0], [6, 2, 0]]);
        expect(next.locations![0]!.startTick).toBe(10 * BEAT);
    });

    it('keeps the silence at its ends', () => {
        const next = after(song(), again(song(), stretch(0, 3, 'c'), mint));
        expect(spans(next, 'c')).toEqual([[1, 1, 0], [4, 1, 0]]);
    });

    it('takes the lines of its dials along', () => {
        const arr = song([{ tick: 0, value: 0 }, { tick: 2 * BEAT, value: 1 }, { tick: 8 * BEAT, value: 1 }]);
        const next = after(arr, again(arr, stretch(0, 2, 'a'), mint));
        expect(line(next, 1)).toBeCloseTo(0.5);
        expect(line(next, 3)).toBeCloseTo(0.5);
        expect(line(next, 6)).toBeCloseTo(1);
    });
});

describe('a marked part in the hand', () => {
    it('goes somewhere else, over what is there', () => {
        const next = after(song(), carried(song(), stretch(1, 2, 'a', 'b', 'c'), 3 * BEAT, 0, false, mint));
        expect(spans(next, 'a')).toEqual([[0, 1, 0], [2, 2, 2], [4, 1, 1], [5, 3, 5]]);
        expect(spans(next, 'b')).toEqual([]);
        expect(spans(next, 'c')).toEqual([[4, 1, 0], [5, 1, 1]]);
    });

    it('or a copy of it does, and onto other tracks', () => {
        const next = after(song(), carried(song(), stretch(0, 4, 'a', 'b', 'c'), 0, 1, true, mint));
        expect(spans(next, 'a')).toEqual([[0, 8, 0]]);
        expect(spans(next, 'b')).toEqual([[0, 4, 0]]);
        // What the empty track between them had goes there too: nothing.
        expect(spans(next, 'c')).toEqual([[4, 2, 0]]);
        expect(spans(next, 'd')).toEqual([[1, 1, 0]]);
    });

    it('left where it was changes nothing', () => {
        expect(carried(song(), stretch(1, 2, 'a'), 0, 0, false, mint)).toEqual([]);
    });
});

describe('a marked part silenced', () => {
    it('is cut out, and heard again', () => {
        const part = stretch(1, 3, 'a');
        const quiet = after(song(), silenced(song(), part, mint));
        expect(quiet.tracks[0]!.clips.map((one) => [one.startTick / BEAT, Boolean(one.mute)]).sort()).toEqual([[0, false], [1, true], [3, false]]);
        expect(isSilenced(quiet, part)).toBe(true);
        expect(isSilenced(after(quiet, silenced(quiet, part, mint)), part)).toBe(false);
    });
});

describe('the level of a marked part', () => {
    it('is only that of what is marked, and each clip keeps its distance', () => {
        const part = stretch(1, 5, 'a', 'c');
        const once = after(song(), [{ kind: 'setClipGain', clipId: 'first', gain: 0.5 }]);
        const quieter = (arr: Arrangement) => after(arr, levelled(arr, part, (gain) => gain / 2));
        /** How loud each clip is on some beats of the song. */
        const loud = (arr: Arrangement, id: string, ...beats: number[]) => arr.tracks.find((track) => track.id === id)!.clips
            .flatMap((one) => beats.filter((beat) => beat * BEAT >= one.startTick && beat * BEAT < one.startTick + one.lengthTick).map((beat) => Number(levelAt(one, beat * BEAT - one.startTick).toFixed(4))));
        const quiet = quieter(song());
        expect(quiet.tracks[0]!.clips).toHaveLength(1);
        // On each edge a beat is as loud as it should be from its start.
        expect(loud(quiet, 'a', 0, 0.9, 1, 3, 4.9, 5, 7)).toEqual([1, 1, 0.5, 0.5, 0.5, 1, 1]);
        expect(loud(quieter(once), 'c', 1, 1.5, 4, 4.9, 5, 5.5)).toEqual([0.25, 0.25, 0.5, 0.5, 1, 1]);
        // Pulled again it is the same few points, and pulled back there are none.
        const [line, again] = [quiet, quieter(quiet)].map((arr) => arr.tracks[0]!.clips[0]!.envelope!);
        expect(again!.map(({ tick }) => tick)).toEqual(line!.map(({ tick }) => tick));
        expect(after(quiet, levelled(quiet, part, () => 1)).tracks[0]!.clips[0]).not.toHaveProperty('envelope');
    });

    it('leaves a locked clip, and says nothing of 0 dB', () => {
        const locked = after(song(), [{ kind: 'setClipLocked', clipId: 'long', locked: true }]);
        expect(levelled(locked, stretch(0, 8, 'a'), () => 0.5)).toEqual([]);
        const loud = after(song(), levelled(song(), stretch(0, 8, 'a'), () => 0.5));
        expect(after(loud, levelled(loud, stretch(0, 8, 'a'), () => 1)).tracks[0]!.clips[0]).not.toHaveProperty('gain');
    });
});

describe('where a part may go', () => {
    it('is as far as the song has tracks', () => {
        expect(lanesDown(song(), stretch(0, 1, 'a', 'c'), 1)).toEqual(['b', 'd']);
        expect(lanesDown(song(), stretch(0, 1, 'a', 'c'), 2)).toBeUndefined();
        expect(lanesDown(song(), stretch(0, 1, 'a'), -1)).toBeUndefined();
    });
});

describe('a copied part', () => {
    it('is put down as it lay, empty tracks and all', () => {
        const buffer = captureCutBuffer(song(), { ...emptySelection(), timeRange: stretch(0, 2, 'b', 'c') })!;
        const next = after(song(), pasteCutBuffer(song(), buffer, { atTick: 10 * BEAT, targetTrackIds: ['b', 'c', 'd'], spaced: true, mint }).verbs);
        expect(spans(next, 'b')).toEqual([]);
        expect(spans(next, 'c')).toEqual([[1, 1, 0], [4, 2, 0], [11, 1, 0]]);
    });
});

describe('a part of a line', () => {
    const lane = (interp: AutomationLane['interp'], ...points: [number, number][]) => ({ id: 'lane', interp, points: points.map(([tick, value]) => ({ tick, value })) }) as unknown as AutomationLane & { id: string };

    it('has where the line is at its ends', () => {
        expect(partOfLine(lane('Linear', [0, 0], [100, 1]), 25, 75)).toEqual([{ tick: 25, value: 0.25 }, { tick: 74, value: 0.74 }]);
    });

    it('replaced leaves the line beside it as it was', () => {
        const before = lane('Linear', [0, 0], [100, 1]);
        const points = new Map(before.points.map(({ tick, value }) => [tick, value]));
        for (const verb of replaceInLine(before, 40, 60, [{ tick: 40, value: 0 }, { tick: 59, value: 0 }])) {
            if (verb.kind === 'setAutomationPoint') points.set(verb.point.tick, verb.point.value);
            if (verb.kind === 'removeAutomationPoint') points.delete(verb.tick);
        }
        const line = [...points].map(([tick, value]) => ({ tick, value })).sort((a, b) => a.tick - b.tick);
        expect(evaluateAutomation(line, 20, 'Linear')).toBeCloseTo(0.2);
        expect(evaluateAutomation(line, 50, 'Linear')).toBeCloseTo(0);
        expect(evaluateAutomation(line, 80, 'Linear')).toBeCloseTo(0.8);
    });
});
