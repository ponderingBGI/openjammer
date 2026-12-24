/** The chosen notes taken as one: stretched, strummed, chopped and joined, each one step of undo. */

import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Arrangement, ArrangementNote } from '../../../song/types';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { chosen, drag, goInside, notes, press, pxPerTick, SONG, stubBrowser, undoSteps } from './inside';

beforeAll(stubBrowser);
afterEach(cleanup);

function inside(...played: [tick: number, durTick: number, pitch: number][]): void {
    const line: ArrangementNote[] = played.map(([tick, durTick, pitch], index) => ({ id: `n${index}`, tick, durTick, pitch, vel: 96 }));
    const song: Arrangement = { ...SONG, sources: { ...SONG.sources, line: { id: 'line', kind: 'midi', name: 'Line', lengthTick: 7680, notes: line } } };
    goInside('bass', 'line-1', song);
    act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: line.map((note) => note.id!) }));
}
const grip = (name: string) => document.querySelector(`[data-grip="${name}"]`);
const pull = (name: string, ticks: number) => drag(grip(name)!, { clientX: 100, clientY: 10 }, [{ clientX: 100 + ticks * pxPerTick(), clientY: 10 }]);
const now = () => notes().map(({ tick, durTick, pitch }) => [Math.round(tick), Math.round(durTick), pitch]).sort((a, b) => a[0]! - b[0]! || a[2]! - b[2]!);

describe('a frame round the chosen notes', () => {
    it('is there for more than one', () => {
        inside([0, 960, 48]);
        expect(grip('stretch')).toBeNull();
        inside([0, 960, 48], [960, 960, 50]);
        expect(grip('stretch')).not.toBeNull();
        expect(grip('strum'), 'nothing in it is a chord').toBeNull();
    });

    it('draws a tune apart and together in time, on the grid', () => {
        inside([0, 480, 48], [480, 480, 50], [960, 960, 52]);
        pull('stretch', 1920);
        expect(now()).toEqual([[0, 960, 48], [960, 960, 50], [1920, 1920, 52]]);
        pull('stretch', -2880);
        expect(now()).toEqual([[0, 240, 48], [240, 240, 50], [480, 480, 52]]);
        expect(undoSteps()).toBe(2);
    });

    it('strums a chord from the lowest note, and pulled the other way from the highest', () => {
        inside([0, 1920, 48], [0, 1920, 52], [0, 1920, 55]);
        pull('strum', 240);
        const [first, second, third] = now();
        expect([first![0], first![1]]).toEqual([0, 1920]);
        expect(second![0]).toBeCloseTo(120, -1);
        expect(third![0]).toBeCloseTo(240, -1);
        for (const [tick, durTick] of now()) expect(tick! + durTick!).toBe(1920);
        // It is still one chord, and goes on from how far apart it is.
        pull('strum', -480);
        expect(now().map((note) => note[2])).toEqual([55, 52, 48]);
        expect(now()[2]![0]).toBeCloseTo(240, -1);
    });
});

describe('the keys for a whole hand', () => {
    it('chop notes along the grid, and join them again', () => {
        inside([0, 960, 48], [0, 960, 52]);
        act(() => useEditingContextStore.setState({ gridUnit: '1/16' }));
        press('u');
        const pieces = now();
        expect(pieces.length).toBeGreaterThan(4);
        expect(new Set(pieces.map((note) => note[1])).size).toBe(1);
        expect(chosen().noteIds).toHaveLength(pieces.length);
        press('j');
        expect(now()).toEqual([[0, 960, 48], [0, 960, 52]]);
        expect(chosen().noteIds).toHaveLength(2);
        expect(undoSteps()).toBe(2);
    });

    it('hold a tune from note to note, and leave its last as it is', () => {
        inside([0, 120, 48], [960, 2000, 50], [1920, 480, 48]);
        press('j');
        expect(now()).toEqual([[0, 960, 48], [960, 960, 50], [1920, 480, 48]]);
        press('j');
        expect(undoSteps()).toBe(1);
    });
});
