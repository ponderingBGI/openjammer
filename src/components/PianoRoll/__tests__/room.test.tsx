/** A clip is as long as what is written in it: it grows under the hand, and never over the next one. */

import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { duplicateNotes } from '../actions';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { by, chosen, click, drag, field, goInside, noteElement, noteOf, notes, on, place, press, pxPerTick, SONG, stubBrowser, undoSteps } from './inside';

const BAR = 3840;
/** The clip of two bars alone on its track, or with the next one two bars behind it. */
const alone = structuredClone(SONG);
alone.tracks[0]!.clips.length = 1;

beforeAll(stubBrowser);
beforeEach(() => { goInside('bass', 'line-1', alone); });
afterEach(cleanup);

const bars = () => useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!.lengthTick / BAR;
const undo = () => act(() => useHistoryStore.getState().undo());
const end = () => document.querySelector('.piano-roll__end')!;

it('grows by whole bars when a note is put behind its end, in one step with the note', () => {
    click(field(), place(2 * BAR + 960 + 40, 48));
    expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 2 * BAR + 960, pitch: 48 });
    expect(bars()).toBe(3);
    expect(undoSteps()).toBe(1);
    undo();
    expect([bars(), notes().length]).toEqual([2, 3]);
});

it('stops at the next clip on its track', () => {
    goInside();
    click(field(), place(2 * BAR + 40, 48));
    expect(bars()).toBe(3);
    click(field(), place(3 * BAR + 40, 48));
    expect(bars()).toBe(3);
    expect(notes()).toHaveLength(4);
});

it('goes along with a note that is moved, pulled longer or made again behind its end', () => {
    drag(noteElement('g'), on('g'), [by(on('g'), BAR * pxPerTick())]);
    expect([noteOf('g')!.tick, bars()]).toEqual([2 * BAR, 3]);
    undo();
    expect(bars()).toBe(2);
    act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['c', 'e', 'g'] }));
    act(duplicateNotes);
    expect(bars()).toBe(3);
    undo();
    act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['g'] }));
    for (let step = 0; step < 4; step++) press('d', { ctrlKey: true });
    expect(bars()).toBe(3);
});

it('leaves cut off what was cut off before', () => {
    act(() => { useArrangementStore.getState().apply([{ kind: 'setClipWindow', clipId: 'line-1', lengthTick: BAR }]); });
    act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['c', 'e', 'g'] }));
    press('ArrowUp');
    expect([noteOf('g')!.pitch, bars()]).toEqual([56, 1]);
});

it('is pulled by its end, and a press there makes it one bar longer', () => {
    const at = place(2 * BAR, 48);
    drag(end(), at, [by(at, 2 * BAR * pxPerTick())]);
    expect(bars()).toBe(4);
    click(end(), at);
    expect(bars()).toBe(5);
    drag(end(), at, [by(at, -9 * BAR * pxPerTick())]);
    expect(bars()).toBeGreaterThan(0);
    expect(notes()).toHaveLength(3);
    expect(undoSteps()).toBe(3);
});

it('a loop keeps its rounds: what is written behind it is not of it', () => {
    act(() => { useArrangementStore.getState().apply([{ kind: 'setClipWindow', clipId: 'line-1', lengthTick: 4 * BAR, round: 2 * BAR }]); });
    click(field(), place(4 * BAR + 40, 48));
    expect(bars()).toBe(4);
});
