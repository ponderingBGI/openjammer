/**
 * Inside a clip the keys are the notes'. History, the transport, the view, the
 * grid and the tools go on being the timeline's; what is about whole clips never
 * reaches the one whose notes are in hand.
 */

import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toggleTransport } from '../../../core/toggleTransport';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { chosen, goInside, noteElement, noteOf, notes, press, roll, stubBrowser, undoSteps } from './inside';

vi.mock('../../../core/toggleTransport', () => ({ toggleTransport: vi.fn() }));

beforeAll(stubBrowser);
beforeEach(() => { vi.mocked(toggleTransport).mockClear(); goInside(); });
afterEach(cleanup);

const choose = (...noteIds: string[]) => act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds }));
const song = () => useArrangementStore.getState().arrangement!;
const inside = () => useTrackLaneViewStore.getState().inside?.clipId ?? null;

describe('the keys inside a clip', () => {
    it('are there at once: nothing has to be clicked first', () => {
        expect(document.activeElement).toBe(roll());
        choose('c');
        press('ArrowUp');
        expect(noteOf('c')!.pitch).toBe(49);
    });

    it('move the chosen notes by semitones, octaves and squares of the grid, and undo each', () => {
        choose('c', 'e');
        press('ArrowUp', { altKey: true });
        expect([noteOf('c')!.pitch, noteOf('e')!.pitch, noteOf('g')!.pitch]).toEqual([60, 64, 55]);
        press('ArrowRight');
        const step = noteOf('c')!.tick;
        expect(step).toBeGreaterThan(0);
        expect(noteOf('e')!.tick - 1920).toBe(step);
        press('.');
        expect(noteOf('c')!.durTick).toBe(960 + step);
        press('ArrowUp', { ctrlKey: true });
        expect([noteOf('c')!.vel, noteOf('e')!.vel]).toEqual([106, 50]);
        expect(undoSteps()).toBe(4);
        for (let step = 0; step < 4; step++) press('z', { ctrlKey: true });
        expect(noteOf('c')).toMatchObject({ tick: 0, durTick: 960, pitch: 48, vel: 96 });
        expect(chosen().noteIds).toEqual(['c', 'e']);
    });

    it('put a copy right behind what is chosen', () => {
        choose('c');
        press('d', { ctrlKey: true });
        expect(chosen().noteIds).toHaveLength(1);
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 960, pitch: 48 });
        press('d', { ctrlKey: true });
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 1920, pitch: 48 });
    });

    it('choose all, delete, and have them again', () => {
        press('a', { ctrlKey: true });
        expect(chosen()).toMatchObject({ noteIds: ['c', 'e', 'g'], clipIds: [] });
        press('Delete');
        expect(notes()).toEqual([]);
        expect(inside()).toBe('line-1');
        press('z', { ctrlKey: true });
        expect(notes()).toHaveLength(3);
        expect(chosen().noteIds).toEqual(['c', 'e', 'g']);
    });

    it('go from note to note with nothing chosen, and Tab finds the clip as one stop', () => {
        const stops = () => [...document.querySelectorAll<HTMLElement>('.piano-roll-note[data-note-id]')].filter((note) => note.tabIndex === 0).map((note) => note.dataset.noteId);
        expect(stops()).toHaveLength(1);
        press('ArrowRight');
        press('ArrowRight');
        expect(stops()).toEqual(['g']);
        press('ArrowLeft');
        expect(stops()).toEqual(['e']);
        expect(noteElement('e')).toBeTruthy();
        expect(undoSteps()).toBe(0);
    });

    it.each([['s', {}], ['0', {}], ['r', {}], ['p', {}], ['e', { ctrlKey: true }], ['Backspace', { ctrlKey: true, shiftKey: true }], ['ArrowRight', { ctrlKey: true, altKey: true }]] as const)('never do to the clip what %s %o does outside', (key, keys) => {
        const before = JSON.stringify(song());
        const { editMode } = useEditingContextStore.getState();
        press(key, keys);
        expect(JSON.stringify(song())).toBe(before);
        expect(chosen().clipIds).toEqual([]);
        expect(useEditingContextStore.getState().editMode).toBe(editMode);
        expect(useArrangementStore.getState().punchEnabled).toBe(false);
        expect(document.querySelector('.arrangement-time-prompt')).toBeNull();
        expect(inside()).toBe('line-1');
    });

    it('go on playing, seeking, marking and snapping', () => {
        press(' ');
        expect(toggleTransport).toHaveBeenCalledOnce();
        press('g', { altKey: true });
        expect(useEditingContextStore.getState().snapMode).toBe('off');
        press('m', { ctrlKey: true });
        expect(song().locations?.filter((location) => location.kind === 'mark')).toHaveLength(1);
        press('z', { ctrlKey: true });
        expect(song().locations?.filter((location) => location.kind === 'mark') ?? []).toHaveLength(0);
        press('z', { ctrlKey: true, shiftKey: true });
        expect(song().locations?.filter((location) => location.kind === 'mark')).toHaveLength(1);
    });

    it.each([['b', 'draw'], ['x', 'erase'], ['k', 'knife'], ['v', 'select']] as const)('take the timeline\'s tools: %s is %s for notes too', (key, tool) => {
        if (tool === 'select') press('b');
        press(key);
        expect(roll().dataset.tool).toBe(tool);
        expect(undoSteps()).toBe(0);
    });
});

describe('letters that put notes in', () => {
    beforeEach(() => press('t'));
    const step = () => useEditingContextStore.getState().stepEntry;

    it('go one square on with each, and the space bar leaves one empty', () => {
        expect(step()).toMatchObject({ trackId: 'bass', positionTick: 3840 });
        press('d');
        const first = noteOf(chosen().noteIds[0]!)!;
        expect(first).toMatchObject({ tick: 0, pitch: 64 });
        press(' ');
        press('w');
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 2 * first.durTick, pitch: 61 });
        expect(toggleTransport).not.toHaveBeenCalled();
        press('Backspace');
        expect(notes()).toHaveLength(4);
        expect(step().positionTick).toBe(3840 + 2 * first.durTick);
    });

    it('are letters and no tools, until Escape', () => {
        for (const key of ['b', 'x', 'k']) press(key);
        expect(roll().dataset.tool).toBe('select');
        press('Escape');
        expect(step().trackId).toBeNull();
        expect(inside()).toBe('line-1');
        press('k');
        expect(roll().dataset.tool).toBe('knife');
    });

    it('are off again once one has left the clip', () => {
        press('q');
        expect(inside()).toBeNull();
        expect(step().trackId).toBeNull();
    });
});

describe('the way out', () => {
    it('Escape lets the notes go first, then leaves, and the clip is what is chosen', () => {
        choose('c');
        press('Escape');
        expect(chosen().noteIds).toEqual([]);
        expect(inside()).toBe('line-1');
        press('Escape');
        expect(inside()).toBeNull();
        expect(chosen().clipIds).toEqual(['line-1']);
        expect(document.querySelector('.piano-roll')).toBeNull();
        expect(useUiViewStore.getState().surface).toBe('arrangement');
    });

    it.each(['q', 'e'])('%s leaves at once, and the view is back where one came from', (key) => {
        cleanup();
        goInside();
        press(key);
        expect(inside()).toBeNull();
        press('Enter');
        expect(inside(), 'Enter goes into the clip that is chosen').toBe('line-1');
    });

    it('is taken by itself when the clip goes away', () => {
        act(() => { useArrangementStore.getState().apply({ kind: 'removeClip', clipId: 'line-1' }); });
        expect(inside()).toBeNull();
        expect(document.querySelector('.piano-roll')).toBeNull();
    });
});
