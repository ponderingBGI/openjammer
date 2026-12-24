import { describe, expect, it } from 'vitest';
import type { Arrangement } from '../types';
import { applyVerbs } from '../verbs';
import { deleteClips, duplicateClips, moveClips, nudge, splitAt, trimClip } from '../ops';
import { gridTicks, snapTimeline } from '../../store/editingContextStore';
import { thresholdAxis } from '../../components/Arrangement/pointerGestureLifetime';

const arrangement = (): Arrangement => ({
    name: 'contracts', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: { midi: { id: 'midi', kind: 'midi', name: 'midi', lengthTick: 8000, notes: [{ id: 'n', tick: 0, durTick: 120, pitch: 60 }] } },
    tracks: [
        { id: 't1', ref: 'a', clips: [{ id: 'a', sourceId: 'midi', startTick: 37, lengthTick: 960 }, { id: 'later', sourceId: 'midi', startTick: 2000, lengthTick: 400 }] },
        { id: 't2', ref: 'b', clips: [{ id: 'b', sourceId: 'midi', startTick: 400, lengthTick: 480 }] },
    ],
});

describe('BC-05 grid units', () => {
    it('maps contract units at PPQ 960', () => {
        expect(gridTicks('bar', 960, 3840, 1, true)).toBe(3840);
        expect(gridTicks('1/8', 960, 3840, 1, true)).toBe(480);
        expect(gridTicks('1/8t', 960, 3840, 1, true)).toBe(320);
        expect(gridTicks('1/16', 960, 3840, 1, true)).toBe(240);
        expect(gridTicks('1/5', 960, 3840, 1, true)).toBe(768);
    });

    it.each([[4, 960], [3, 960], [7, 480]])('halves the beat of a bar of %i while its lines stand apart, and is never a fifth or a seventh', (beats, beat) => {
        const bar = beats * beat;
        const cells = [2000, 700, 400, 300, 150, 80, 38, 20, 4].map((pxPerBar) => gridTicks('adaptive', beat, bar, pxPerBar / bar)!);
        for (const cell of cells) expect([beat / 8, beat / 4, beat / 2, beat, bar]).toContain(cell);
        expect(cells).toEqual([...cells].sort((a, b) => a - b));
        expect(cells.at(0)).toBe(beat / 8);
        expect(cells.at(-1)).toBe(bar);
    });
});

describe('BC-06 magnetic snap', () => {
    it('lands on the grid from anywhere between its lines, and freely with Ctrl/Cmd', () => {
        expect(snapTimeline({ rawTick: 94, gridUnitTicks: 50, pxPerTick: 2, mode: 'magnetic' }).tick).toBe(100);
        expect(snapTimeline({ rawTick: 76, gridUnitTicks: 50, pxPerTick: 2, mode: 'magnetic' }).tick).toBe(100);
        expect(snapTimeline({ rawTick: 94, gridUnitTicks: 50, pxPerTick: 2, mode: 'magnetic', invert: true }).tick).toBe(94);
    });
});

describe('BC-09 Slide', () => {
    it('moves only selected clips and permits overlap', () => {
        const arr = arrangement();
        const result = applyVerbs(arr, moveClips(arr, ['a'], 1963).verbs).next;
        expect(result.tracks[0]!.clips.find((clip) => clip.id === 'later')!.startTick).toBe(2000);
    });
});

describe('BC-10 Ripple', () => {
    it('moves downstream clips in the same transaction', () => {
        const arr = arrangement();
        const result = applyVerbs(arr, moveClips(arr, ['a'], 100, { ripple: true }).verbs).next;
        expect(result.tracks[0]!.clips.find((clip) => clip.id === 'later')!.startTick).toBe(2100);
    });

    it.each([0, 100])('lets the clip go to another track, moved by %i, and what is later stays on its own', (delta) => {
        const arr = arrangement();
        const { tracks } = applyVerbs(arr, moveClips(arr, ['a'], delta, { ripple: true, toTrackId: 't2' }).verbs).next;
        expect(tracks[0]!.clips.map(({ id, startTick }) => [id, startTick])).toEqual([['later', 2000 + delta]]);
        expect(tracks[1]!.clips.map(({ id, startTick }) => [id, startTick]).sort()).toEqual([['a', 37 + delta], ['b', 400]]);
    });
});

describe('BC-12 drag threshold and axis dominance', () => {
    it('uses 4px normally and 12px x / 4px y for copies', () => {
        expect(thresholdAxis(3, 3, 'mouse', false)).toBeNull();
        expect(thresholdAxis(5, 2, 'mouse', false)).toBe('horizontal');
        expect(thresholdAxis(11, 3, 'mouse', true)).toBeNull();
        expect(thresholdAxis(11, 4, 'mouse', true)).toBe('horizontal');
        expect(thresholdAxis(20, 2, 'mouse', false)).toBe('horizontal');
    });
});

describe('BC-17 trim clips', () => {
    it('front trim preserves the fixed end and enforces one tick', () => {
        const arr = arrangement();
        const result = applyVerbs(arr, trimClip(arr, ['a'], 'start', 2000).verbs).next;
        const clip = result.tracks[0]!.clips.find((item) => item.id === 'a')!;
        expect(clip.lengthTick).toBe(1);
        expect(clip.startTick + clip.lengthTick).toBe(997);
    });

    it('grows past the last note, and the notes stay where they are', () => {
        const arr = arrangement();
        const before = arr.tracks[0]!.clips.find((item) => item.id === 'a')!;
        const source = arr.sources![before.sourceId]!;
        const far = before.startTick + 100_000;
        const after = applyVerbs(arr, trimClip(arr, ['a'], 'end', far).verbs).next;
        const clip = after.tracks[0]!.clips.find((item) => item.id === 'a')!;
        expect(clip.startTick + clip.lengthTick).toBe(far);
        expect(clip.startTick).toBe(before.startTick);
        expect(after.sources![before.sourceId]).toEqual(source);
    });

    it('stops at its source when the front is pulled out, instead of sliding the notes', () => {
        const arr = arrangement();
        const cut = applyVerbs(arr, trimClip(arr, ['a'], 'start', arr.tracks[0]!.clips.find((item) => item.id === 'a')!.startTick + 100).verbs).next;
        const inside = cut.tracks[0]!.clips.find((item) => item.id === 'a')!;
        const out = applyVerbs(cut, trimClip(cut, ['a'], 'start', 0).verbs).next.tracks[0]!.clips.find((item) => item.id === 'a')!;
        expect(out.sourceStart ?? 0).toBe(0);
        expect(out.startTick).toBe(inside.startTick - (inside.sourceStart ?? 0));
        expect(out.startTick + out.lengthTick).toBe(inside.startTick + inside.lengthTick);
    });
});

describe('BC-20 split clip', () => {
    it('selects the part behind the cut', () => {
        const arr = arrangement();
        let id = 0;
        const result = splitAt(arr, ['a'], 400, () => `new-${id++}`);
        expect(result.selectedClipIds).toEqual(['new-1']);
        expect(applyVerbs(arr, result.verbs).next.tracks[0]!.clips.map((clip) => clip.id)).toContain('new-1');
    });
});

describe('BC-21 nudge', () => {
    it('clamps backward movement at zero', () => {
        const arr = arrangement();
        const result = applyVerbs(arr, nudge(arr, ['a'], 240, -1).verbs).next;
        expect(result.tracks[0]!.clips.find((clip) => clip.id === 'a')!.startTick).toBe(0);
    });
});

describe('BC-14 copy-drag substrate', () => {
    it('duplicates with fresh ids and leaves originals untouched', () => {
        const arr = arrangement();
        const result = duplicateClips(arr, ['a'], 240, () => 'copy');
        const next = applyVerbs(arr, result.verbs).next;
        expect(next.tracks[0]!.clips.find((clip) => clip.id === 'a')!.startTick).toBe(37);
        expect(next.tracks[0]!.clips.find((clip) => clip.id === 'copy')!.startTick).toBe(277);
    });
});

describe('BC-27 clipboard/gesture atomicity', () => {
    it('delete batch has exact inverse', () => {
        const arr = arrangement();
        const changed = applyVerbs(arr, deleteClips(arr, ['a', 'b']).verbs);
        expect(applyVerbs(changed.next, changed.inverse).next).toEqual(arr);
    });
});
