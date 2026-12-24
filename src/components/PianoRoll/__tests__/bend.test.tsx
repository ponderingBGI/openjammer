/** The line under the notes that says how far they are bent: drawn by hand, seen at the notes, one step of undo a stroke. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HINTS } from '../../../hints';
import { stripAt } from '../../../song/strips';
import type { Arrangement, MidiSource } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore, type NoteStrip } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { drag, goInside, pxPerTick, SONG, stubBrowser, undoSteps } from './inside';

beforeAll(stubBrowser);
beforeEach(() => { goInside(); });
afterEach(cleanup);

const show = (noteStrip: NoteStrip) => act(() => useEditingContextStore.setState({ noteStrip }));
const strip = () => document.querySelector<HTMLElement>('.piano-roll__strip')!;
const source = () => useArrangementStore.getState().arrangement!.sources!.line as MidiSource;
const bendAt = (tick: number) => stripAt(source().bend, tick);
/** The place of a tick and of a value from the bottom, 0, to the top, 1. */
const spot = (tick: number, up: number) => ({ clientX: tick * pxPerTick(), clientY: 4 + (1 - up) * 32 });
const stroke = (points: [tick: number, up: number][], keys = {}) => drag(strip(), spot(...points[0]!), points.slice(1).map((point) => spot(...point)), keys);

describe('the strip below the notes', () => {
    it('shows how hard they are, then bends, then vibrato, and how hard again', () => {
        expect(strip()).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: HINTS.stripVelocity.hint }));
        expect(strip().dataset.strip).toBe('bend');
        fireEvent.click(screen.getByRole('button', { name: HINTS.stripBend.hint }));
        expect(strip().dataset.strip).toBe('wheel');
        fireEvent.click(screen.getByRole('button', { name: HINTS.stripVibrato.hint }));
        expect(strip()).toBeNull();
    });

    it('stays with how hard a drum is hit', () => {
        goInside('drums', 'beat-1');
        show('bend');
        expect(strip()).toBeNull();
        expect(document.querySelector('.piano-strip-switch')).toBeNull();
    });

    it('is drawn on as the hand goes, in one step', () => {
        show('bend');
        stroke([[0, 0.5], [480, 1], [960, 0.5]]);
        expect(bendAt(480)).toBe(1);
        expect(bendAt(240)).toBeCloseTo(0.5);
        expect(bendAt(2000)).toBe(0);
        expect(undoSteps()).toBe(1);
        expect(document.querySelectorAll('.piano-roll__bent path')).toHaveLength(1);
        act(() => useHistoryStore.getState().undo());
        expect(source().bend).toBeUndefined();
        expect(document.querySelector('.piano-roll__bent')).toBeNull();
    });

    it('holds on a semitone, and is free of that with Ctrl', () => {
        show('bend');
        stroke([[0, 0.77], [960, 0.77]]);
        expect(bendAt(480)).toBe(0.5);
        stroke([[0, 0.77], [960, 0.77]], { ctrlKey: true });
        expect(bendAt(480)).toBeCloseTo(0.54);
    });

    it('is straight with Alt, whatever way the hand takes', () => {
        show('bend');
        stroke([[0, 0], [300, 1], [960, 0.5]], { altKey: true });
        expect([0, 480, 960].map((tick) => Math.round(bendAt(tick) * 100) / 100 + 0)).toEqual([-1, -0.5, 0]);
    });

    it('lets go under the eraser, and is gone with a double click', () => {
        show('wheel');
        stroke([[0, 1], [1920, 1]]);
        act(() => useEditingContextStore.getState().setViewport('arrangement', { tool: 'erase' }));
        stroke([[480, 1], [960, 1]]);
        expect([240, 700, 1500].map((tick) => stripAt(source().wheel, tick))).toEqual([1, 0, 1]);
        fireEvent.doubleClick(strip());
        expect(source().wheel).toBeUndefined();
    });

    it('is for every round of a loop, and stays in the one it was begun in', () => {
        const song: Arrangement = structuredClone(SONG);
        Object.assign(song.tracks[0]!.clips[0]!, { round: 1920 });
        goInside('bass', 'line-1', song);
        show('bend');
        stroke([[1920 + 480, 1], [1920 * 3, 1]]);
        expect([240, 960, 1900].map(bendAt)).toEqual([0, 1, 1]);
        expect(strip().querySelectorAll('polyline')).toHaveLength(4);
    });

    it('is left alone in a locked clip', () => {
        const song: Arrangement = structuredClone(SONG);
        Object.assign(song.tracks[0]!.clips[0]!, { locked: true });
        goInside('bass', 'line-1', song);
        show('bend');
        stroke([[0, 0.5], [480, 1]]);
        expect(source().bend).toBeUndefined();
    });
});
