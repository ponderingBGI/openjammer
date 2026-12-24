import { describe, expect, it } from 'vitest';
import { evaluateAutomation } from '../automation';
import { normalizeArrangement } from '../normalize';
import type { Arrangement, AutomationLane, AutomationPoint, Location } from '../types';
import { applyVerb } from '../verbs';

const BEAT = 960;
const song = (over: { points?: AutomationPoint[]; interp?: AutomationLane['interp']; locations?: Location[] } = {}): Arrangement => normalizeArrangement({
    name: 'time', tempoBpm: 120, ppq: BEAT, idCounter: 9,
    sources: { 'src:midi:m0': { id: 'src:midi:m0', kind: 'midi', name: 'Riff', lengthTick: 8 * BEAT, notes: [] } },
    locations: over.locations ?? [],
    graph: { nodes: [{ ref: 'keys', type: 'keys' }, { ref: 'bass', type: 'keys' }], connections: [] },
    tracks: [
        { id: 'a', ref: 'keys', name: 'Keys', clips: [{ id: 'long', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 8 * BEAT }], ...(over.points && { automation: [{ id: 'lane', ref: 'keys', param: 1, interp: over.interp ?? 'Linear', points: over.points }] }) },
        { id: 'b', ref: 'bass', name: 'Bass', clips: [{ id: 'first', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 2 * BEAT }, { id: 'second', sourceId: 'src:midi:m0', startTick: 4 * BEAT, lengthTick: 2 * BEAT }] },
    ],
});
const all = ['a', 'b'];
const open = (arr: Arrangement, at: number, by: number, trackIds = all) => applyVerb(arr, { kind: 'insertTime', atTick: at, durationTick: by, trackIds, moveLocations: true });
const fold = (arr: Arrangement, at: number, by: number, trackIds = all) => applyVerb(arr, { kind: 'removeTime', atTick: at, durationTick: by, trackIds, moveLocations: true });
const spans = (arr: Arrangement, track: number) => arr.tracks[track]!.clips.map((clip) => [clip.startTick / BEAT, clip.lengthTick / BEAT, clip.sourceStart ?? 0]);
const line = (arr: Arrangement, tick: number) => {
    const lane = arr.tracks[0]!.automation![0]!;
    return evaluateAutomation(lane.points, tick, lane.interp)!;
};
const places = (arr: Arrangement) => (arr.locations ?? []).map(({ id, startTick, endTick }) => [id, startTick / BEAT, ...(endTick === undefined ? [] : [endTick / BEAT])]);

describe('room in a song', () => {
    it('cuts the clip it goes through and moves what is behind', () => {
        const { next } = open(song(), 3 * BEAT, 4 * BEAT);
        expect(spans(next, 0)).toEqual([[0, 3, 0], [7, 5, 3 * BEAT]]);
        expect(spans(next, 1)).toEqual([[0, 2, 0], [8, 2, 0]]);
        expect(next.tracks[0]!.clips[0]!.id).toBe('long');
        expect(new Set(next.tracks.flatMap((track) => track.clips.map((clip) => clip.id))).size).toBe(4);
    });

    it('can be opened at one place again and again', () => {
        let arr = song();
        for (let n = 0; n < 3; n++) arr = open(arr, 2 * BEAT, BEAT).next;
        expect(spans(arr, 0)).toEqual([[0, 2, 0], [5, 6, 2 * BEAT]]);
        arr = open(arr, 6 * BEAT, BEAT).next;
        expect(spans(arr, 0)).toEqual([[0, 2, 0], [5, 1, 2 * BEAT], [7, 5, 3 * BEAT]]);
    });

    it('holds a line where it was cut, and leaves it as it was on both sides', () => {
        const before = song({ points: [{ tick: 0, value: 0 }, { tick: 8 * BEAT, value: 800 }] });
        const { next } = open(before, 2 * BEAT, 4 * BEAT);
        for (const beat of [0, 1, 2]) expect(line(next, beat * BEAT)).toBeCloseTo(beat * 100);
        for (const beat of [3, 4, 5, 6]) expect(line(next, beat * BEAT)).toBeCloseTo(200);
        for (const beat of [7, 9, 12]) expect(line(next, beat * BEAT)).toBeCloseTo((beat - 4) * 100);
    });

    it('holds a line that has a point right there', () => {
        const { next } = open(song({ points: [{ tick: 0, value: 0 }, { tick: 2 * BEAT, value: 200 }, { tick: 4 * BEAT, value: 0 }] }), 2 * BEAT, 4 * BEAT);
        expect([1, 2, 4, 6, 7, 8].map((beat) => Math.round(line(next, beat * BEAT)))).toEqual([100, 200, 200, 200, 100, 0]);
    });

    it('lets a line that steps, step where it did', () => {
        const { next } = open(song({ interp: 'Discrete', points: [{ tick: 0, value: 100 }, { tick: 4 * BEAT, value: 300 }] }), 2 * BEAT, BEAT);
        expect(next.tracks[0]!.automation![0]!.points).toEqual([{ tick: 0, value: 100 }, { tick: 5 * BEAT, value: 300 }]);
    });

    it('takes sections, marks and the loop along, and grows the loop it opens in', () => {
        const locations: Location[] = [
            { id: 'intro', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 'verse', name: 'Verse', kind: 'section', startTick: 4 * BEAT },
            { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 4 * BEAT },
            { id: 'hit', name: 'Hit', kind: 'mark', startTick: 6 * BEAT },
            { id: 'fixed', name: 'Fixed', kind: 'mark', startTick: 6 * BEAT, locked: true },
        ];
        expect(places(open(song({ locations }), 2 * BEAT, BEAT).next)).toEqual([['intro', 0], ['verse', 5], ['loop', 0, 5], ['hit', 7], ['fixed', 6]]);
        // Room at the end of the loop is behind it.
        expect(places(open(song({ locations }), 4 * BEAT, BEAT).next)).toEqual([['intro', 0], ['verse', 5], ['loop', 0, 4], ['hit', 7], ['fixed', 6]]);
    });

    it('opens in the tracks it is asked for and leaves the others', () => {
        const before = song();
        const { next } = open(before, 2 * BEAT, BEAT, ['b']);
        expect(next.tracks[0]).toEqual(before.tracks[0]);
        expect(spans(next, 1)).toEqual([[0, 2, 0], [5, 2, 0]]);
    });
});

describe('time taken out of a song', () => {
    it('folds the clips over it', () => {
        const { next } = fold(song(), BEAT, 4 * BEAT);
        expect(spans(next, 0)).toEqual([[0, 1, 0], [1, 3, 5 * BEAT]]);
        expect(spans(next, 1)).toEqual([[0, 1, 0], [1, 1, BEAT]]);
        // What begins in it keeps its name.
        expect(next.tracks[1]!.clips.map((clip) => clip.id)).toEqual(['first', 'second']);
    });

    it('gives a line the values of both sides, with one step between them', () => {
        const { next } = fold(song({ points: [{ tick: 0, value: 0 }, { tick: 8 * BEAT, value: 800 }] }), 2 * BEAT, 4 * BEAT);
        expect(line(next, BEAT)).toBeCloseTo(100, 0);
        expect(line(next, 2 * BEAT - 1)).toBeCloseTo(200, 0);
        for (const beat of [2, 3, 4]) expect(line(next, beat * BEAT)).toBeCloseTo((beat + 4) * 100);
    });

    it('keeps the value a stepping line had come to', () => {
        const { next } = fold(song({ interp: 'Discrete', points: [{ tick: 0, value: 100 }, { tick: 3 * BEAT, value: 300 }] }), 2 * BEAT, 2 * BEAT);
        expect(next.tracks[0]!.automation![0]!.points).toEqual([{ tick: 0, value: 100 }, { tick: 2 * BEAT, value: 300 }]);
    });

    it('takes out what is marked in it, and a section that goes on begins at the fold', () => {
        const locations: Location[] = [
            { id: 'intro', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 'break', name: 'Break', kind: 'section', startTick: 2 * BEAT },
            { id: 'verse', name: 'Verse', kind: 'section', startTick: 4 * BEAT },
            { id: 'outro', name: 'Outro', kind: 'section', startTick: 8 * BEAT },
            { id: 'loop', name: 'Loop', kind: 'loop', startTick: 3 * BEAT, endTick: 6 * BEAT },
            { id: 'hit', name: 'Hit', kind: 'mark', startTick: 3 * BEAT },
        ];
        expect(places(fold(song({ locations }), 2 * BEAT, 3 * BEAT).next)).toEqual([['intro', 0], ['verse', 2], ['outro', 5], ['loop', 2, 3]]);
        // The next one begins where the fold ends: nothing is left of the one before.
        expect(places(fold(song({ locations }), 2 * BEAT, 2 * BEAT).next)).toEqual([['intro', 0], ['verse', 2], ['outro', 6], ['loop', 2, 4]]);
        expect(places(fold(song({ locations }), 3 * BEAT, 3 * BEAT).next)).toEqual([['intro', 0], ['break', 2], ['verse', 3], ['outro', 5]]);
    });
});

describe('undone', () => {
    it('leaves the song as it was', () => {
        const locations: Location[] = [
            { id: 'intro', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 'hit', name: 'Hit', kind: 'mark', startTick: 3 * BEAT },
            { id: 'loop', name: 'Loop', kind: 'loop', startTick: 2 * BEAT, endTick: 4 * BEAT },
            { id: 'song', name: 'Song', kind: 'songRange', startTick: 2 * BEAT, endTick: 4 * BEAT },
            { id: 'late', name: 'Late', kind: 'mark', startTick: 9 * BEAT },
        ];
        for (const interp of ['Linear', 'Discrete'] as const) {
            const before = song({ locations, interp, points: [{ tick: BEAT, value: 10 }, { tick: 3 * BEAT, value: 700 }, { tick: 6 * BEAT, value: 40 }] });
            for (let at = 0; at <= 9; at++) for (const by of [1, 2, 5]) for (const edit of [open, fold]) {
                const { next, inverse } = edit(before, at * BEAT, by * BEAT);
                expect(applyVerb(next, inverse).next).toEqual(before);
            }
        }
    });

    it('is where it was when room is opened and folded again', () => {
        const before = song({ points: [{ tick: 0, value: 0 }, { tick: 8 * BEAT, value: 800 }] });
        const back = fold(open(before, 3 * BEAT, 4 * BEAT).next, 3 * BEAT, 4 * BEAT).next;
        for (let beat = 0; beat <= 8; beat++) expect(line(back, beat * BEAT)).toBeCloseTo(line(before, beat * BEAT));
    });
});
