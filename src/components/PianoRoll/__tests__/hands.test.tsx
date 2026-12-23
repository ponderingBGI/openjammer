/** What a hand does inside a clip: one gesture, one step of undo, and a click never shifts a note. */

import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSongTransportDriver, useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { by, chosen, click, drag, field, goInside, noteElement, noteOf, notes, on, place, pxPerTick, roll, rowHeight, SONG, stubBrowser, undoSteps } from './inside';
import { useInk } from '../../../song/ink';

beforeAll(stubBrowser);
beforeEach(() => { goInside(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const tool = (name: 'draw' | 'erase' | 'knife') => act(() => useEditingContextStore.getState().setViewport('arrangement', { tool: name }));
const undo = () => act(() => useHistoryStore.getState().undo());
/** As many pixels as a stretch of the song takes. */
const px = (ticks: number) => ticks * pxPerTick();

describe('a note in the hand', () => {
    it('is chosen by a click and goes nowhere, however the hand shakes', () => {
        drag(noteElement('e'), on('e'), [by(on('e'), 2, 1)]);
        expect(chosen().noteIds).toEqual(['e']);
        expect(noteOf('e')).toMatchObject({ tick: 1920, pitch: 52 });
        expect(undoSteps()).toBe(0);
    });

    it('moves in time and pitch at once, on the grid, as one step', () => {
        const from = on('e');
        drag(noteElement('e'), from, [by(from, 30), by(from, px(960), -2 * rowHeight())]);
        expect(noteOf('e')).toMatchObject({ tick: 2880, pitch: 54, durTick: 480 });
        expect(undoSteps()).toBe(1);
        undo();
        expect(noteOf('e')).toMatchObject({ tick: 1920, pitch: 52 });
    });

    it('lands anywhere with Ctrl', () => {
        const from = on('e');
        const away = Math.round(px(333));
        drag(noteElement('e'), from, [by(from, away)], { ctrlKey: true });
        expect(noteOf('e')!.tick).toBeCloseTo(1920 + away / pxPerTick(), -1);
        expect(noteOf('e')!.tick % 120).not.toBe(0);
    });

    it('takes along what was chosen with it', () => {
        click(noteElement('c'), on('c'));
        click(noteElement('e'), on('e'), { shiftKey: true });
        const from = on('c');
        drag(noteElement('c'), from, [by(from, px(960))]);
        expect([noteOf('c')!.tick, noteOf('e')!.tick, noteOf('g')!.tick]).toEqual([960, 2880, 3840]);
        // A click on one of them, and it alone is chosen; with Shift it alone is not.
        click(noteElement('e'), on('e'));
        expect(chosen().noteIds).toEqual(['e']);
        click(noteElement('e'), on('e'), { shiftKey: true });
        expect(chosen().noteIds).toEqual([]);
    });

    it('takes the place of what it is put on, and what it only passed is whole', () => {
        const from = on('g');
        const onto = by(from, px(480 - 3840), 7 * rowHeight());
        drag(noteElement('g'), from, [onto]);
        expect(noteOf('g')).toMatchObject({ tick: 480, pitch: 48 });
        expect(noteOf('c')).toMatchObject({ tick: 0, durTick: 480 });
        undo();
        expect(noteOf('c')!.durTick).toBe(960);
        drag(noteElement('g'), on('g'), [onto, by(from, 0, 6 * rowHeight())]);
        expect(noteOf('c')!.durTick).toBe(960);
    });

    it('leaves a copy with Alt, and the copy is what is chosen', () => {
        const from = on('c');
        drag(noteElement('c'), from, [by(from, px(960))], { altKey: true });
        expect(notes()).toHaveLength(4);
        expect(noteOf('c')).toMatchObject({ tick: 0, pitch: 48 });
        const [copy] = chosen().noteIds;
        expect(copy).not.toBe('c');
        expect(noteOf(copy!)).toMatchObject({ tick: 960, pitch: 48, durTick: 960 });
        expect(undoSteps()).toBe(1);
        undo();
        expect(notes()).toHaveLength(3);
        expect(chosen().noteIds).toEqual(['c']);
    });

    it('is longer or shorter by its ends', () => {
        let from = on('c', 0.99);
        drag(noteElement('c'), from, [by(from, px(480))]);
        expect(noteOf('c')).toMatchObject({ tick: 0, durTick: 1440 });
        from = on('g', 0.01);
        drag(noteElement('g'), from, [by(from, px(480))]);
        expect(noteOf('g')).toMatchObject({ tick: 4320, durTick: 480 });
        expect(undoSteps()).toBe(2);
    });

    it.each(['cancel', 'Escape'] as const)('is back where it was when the drag ends with %s', (end) => {
        const from = on('e');
        drag(noteElement('e'), from, [by(from, px(960))], {}, end);
        expect(noteOf('e')).toMatchObject({ tick: 1920, pitch: 52 });
        expect(undoSteps()).toBe(0);
    });
});

describe('the ground between the notes', () => {
    /** Two presses, as a browser says them. */
    const twice = (first: () => Element, at: { clientX: number; clientY: number }, second = first) => {
        click(first(), at);
        click(second(), at);
        act(() => { fireEvent.dblClick(field(), at); });
    };

    it('gets a note by one press, on the square of the grid the hand is in', () => {
        click(field(), place(1000, 50));
        const [drawn] = chosen().noteIds;
        expect(noteOf(drawn!)).toMatchObject({ pitch: 50 });
        expect(noteOf(drawn!)!.tick).toBeLessThanOrEqual(1000);
        expect(noteOf(drawn!)!.tick + noteOf(drawn!)!.durTick).toBeGreaterThan(1000);
        expect(undoSteps()).toBe(1);
    });

    it('holds a new note that is pressed a moment: up and down it is searched for, heard all the while', () => {
        vi.useFakeTimers();
        const heard = vi.fn();
        setSongTransportDriver({ audition: heard } as never);
        const at = place(5800, 50);
        drag(field(), at, [], {}, 'held');
        act(() => { vi.advanceTimersByTime(250); });
        for (const rows of [2, 5]) act(() => { fireEvent.pointerMove(window, { pointerId: 7, buttons: 1, ...by(at, 1, -rows * rowHeight()) }); });
        act(() => { fireEvent.pointerUp(window, { pointerId: 7, ...by(at, 1, -5 * rowHeight()) }); });
        setSongTransportDriver(null);
        expect(heard.mock.calls.filter((call) => call[3]).map((call) => call[1])).toEqual([50, 52, 55]);
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 5760, pitch: 55 });
        expect(undoSteps()).toBe(1);
    });

    it('keeps what a double click put there, and a double click on a note takes it away', () => {
        const at = place(1000, 50);
        twice(field, at, () => noteElement(chosen().noteIds[0]!));
        const [drawn] = chosen().noteIds;
        expect(notes()).toHaveLength(4);
        twice(() => noteElement(drawn!), on(drawn!));
        expect(notes()).toHaveLength(3);
        expect(undoSteps()).toBe(2);
    });

    it('gets the next note as long and as loud as the one that was touched last, and never over the next on its key', () => {
        click(noteElement('e'), on('e'));
        click(field(), place(5760, 50));
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 5760, durTick: 480, vel: 40 });
        click(noteElement('g'), on('g'));
        click(field(), place(1440, 52));
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 1440, durTick: 480, vel: 96 });
        expect(noteOf('e')).toMatchObject({ tick: 1920, durTick: 480 });
        // A pull on its end is a touch too.
        drag(noteElement('c'), on('c', 0.99), [by(on('c', 0.99), px(960))]);
        click(field(), place(4800, 60));
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ durTick: 1920 });
    });

    it('only lets go of several that are chosen', () => {
        act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['c', 'e'] }));
        click(field(), place(1000, 50));
        expect(chosen().noteIds).toEqual([]);
        expect(notes()).toHaveLength(3);
    });

    it('is painted with notes one behind the other with Ctrl and Shift, and with hits on a kit', () => {
        click(noteElement('e'), on('e'));
        drag(field(), place(5760, 50), [place(6300, 50), place(7100, 51)], { ctrlKey: true, shiftKey: true });
        expect(notes().filter((note) => note.tick >= 5760).map(({ tick, durTick, pitch }) => [tick, durTick, pitch])).toEqual([[5760, 480, 50], [6240, 480, 50], [6720, 480, 50]]);
        expect(undoSteps()).toBe(1);
        goInside('drums', 'beat-1');
        const kick = noteElement('kick').style;
        const at = (tick: number) => ({ clientX: tick * pxPerTick() + 2, clientY: Number.parseFloat(kick.top) + 2 });
        act(() => useEditingContextStore.setState({ gridUnit: 'beat' }));
        drag(field(), at(960), [at(3000)], { ctrlKey: true });
        expect(notes('beat').filter((note) => note.pitch === 36).map((note) => note.tick)).toEqual([0, 960, 1920, 2880]);
    });

    it('gets a note as long as the hand goes with Ctrl or the pencil', () => {
        drag(field(), place(5760, 50), [place(6000, 50), place(7200, 50)], { ctrlKey: true });
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 5760, durTick: 1440, pitch: 50 });
        tool('draw');
        // Backwards too.
        drag(field(), place(3360, 58), [place(2400, 58)]);
        expect(noteOf(chosen().noteIds[0]!)).toMatchObject({ tick: 2400, pitch: 58 });
        expect(undoSteps()).toBe(2);
    });

    it('never puts a second note on one that is there: that one is chosen', () => {
        tool('draw');
        click(field(), place(1920, 52));
        expect(notes()).toHaveLength(3);
        expect(chosen().noteIds).toEqual(['e']);
        expect(undoSteps()).toBe(0);
    });

    it('chooses what is under a frame, and more with Shift', () => {
        const [a, b] = [place(1800, 53.5), place(2500, 50.5)];
        drag(field(), a, [b]);
        expect(chosen().noteIds).toEqual(['e']);
        drag(field(), place(3700, 56.5), [place(4900, 53.6)], { shiftKey: true });
        expect(chosen().noteIds).toEqual(['e', 'g']);
        expect(chosen().timeRange, 'the lane below never sees the hand').toBeNull();
        click(field(), place(3000, 60));
        expect(chosen().noteIds).toEqual([]);
        expect(undoSteps()).toBe(0);
    });
});

describe('the eraser', () => {
    it('rubs out all a stroke goes over, in one step', () => {
        tool('erase');
        // Two places far apart, the way a quick hand is seen: what lies between them goes too.
        drag(field(), place(-10, 48), [place(400, 48), place(4800, 55)]);
        const left = notes().map((note) => note.id);
        expect(left).not.toContain('c');
        expect(left).not.toContain('g');
        expect(undoSteps()).toBe(1);
        undo();
        expect(notes()).toHaveLength(3);
    });

    it('leaves nothing behind in the history when it went over nothing', () => {
        tool('erase');
        drag(field(), place(1200, 58), [place(1700, 58)]);
        expect(notes()).toHaveLength(3);
        expect(undoSteps()).toBe(0);
    });
});

describe('the knife', () => {
    beforeEach(() => tool('knife'));

    it('cuts a note where the grid is, and the two are as long as the one was', () => {
        click(noteElement('c'), on('c'));
        const parts = notes().filter((note) => note.pitch === 48);
        expect(parts.map((note) => [note.tick, note.durTick])).toEqual([[0, 480], [480, 480]]);
        expect(chosen().noteIds).toEqual([parts[1]!.id]);
        expect(undoSteps()).toBe(1);
    });

    it('leaves a note whole at its own edge, where a cut would only make a crumb', () => {
        click(noteElement('c'), on('c', 0.005), { ctrlKey: true });
        expect(notes()).toHaveLength(3);
        expect(undoSteps()).toBe(0);
    });

    it('does not drag the note along', () => {
        const from = on('c');
        drag(noteElement('c'), from, [by(from, px(1920))]);
        expect(notes().filter((note) => note.pitch === 48).map((note) => note.tick)).toEqual([0, 480]);
        expect(undoSteps()).toBe(1);
    });
});

const pitches = () => useTrackLaneViewStore.getState().openLanes.bass!.pitches!;

describe('the wheel', () => {
    const wheel = (init: WheelEventInit) => act(() => { fireEvent(roll(), new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })); });

    it('moves the pitches, and never touches a note', () => {
        const before = rowHeight();
        wheel({ deltaY: -40 });
        const { lo, hi } = pitches();
        wheel({ deltaY: 80 });
        expect(pitches().lo).toBeLessThan(lo);
        expect(pitches().hi - pitches().lo).toBeCloseTo(hi - lo);
        expect(rowHeight()).toBeCloseTo(before);
        expect(undoSteps()).toBe(0);
    });

    it('makes the rows taller or lower with Ctrl and Shift', () => {
        wheel({ deltaY: 200, ctrlKey: true, shiftKey: true });
        const low = rowHeight();
        wheel({ deltaY: -100, ctrlKey: true, shiftKey: true });
        expect(rowHeight()).toBeGreaterThan(low);
    });

    it('plays the chosen notes harder or softer with Alt: a turn of it is one step', () => {
        vi.useFakeTimers();
        click(noteElement('c'), on('c'));
        for (let notch = 0; notch < 30; notch++) {
            wheel({ deltaY: 1, altKey: true });
            act(() => { vi.advanceTimersByTime(100); });
        }
        act(() => { vi.advanceTimersByTime(200); });
        expect(noteOf('c')!.vel).toBe(66);
        expect(undoSteps()).toBe(1);
    });
});

describe('how hard a note was played', () => {
    it('is pulled up and down by its stem, and all that is chosen goes along by as much', () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 127, width: 800, height: 127, x: 0, y: 0, toJSON: () => ({}) });
        act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds: ['c', 'e'] }));
        const stem = document.querySelector('[data-velocity-of="c"]')!;
        drag(stem, { clientX: 0, clientY: 31 }, [{ clientX: 0, clientY: 11 }]);
        expect([noteOf('c')!.vel, noteOf('e')!.vel, noteOf('g')!.vel]).toEqual([116, 60, 96]);
        expect(undoSteps()).toBe(1);
        vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
    });
});

describe('the keys beside the notes', () => {
    const key = (pitch: number) => document.querySelector<HTMLElement>(`[data-key="${pitch}"]`)!;

    it('sound while they are held, and go up and down or wider under a hand that pulls them', () => {
        const heard: [number, boolean][] = [];
        setSongTransportDriver({ play: () => undefined, pause: () => undefined, seek: () => undefined, loop: () => undefined, lacks: () => '', audition: (_track: string, pitch: number, _velocity: number, down: boolean) => { heard.push([pitch, down]); } } as never);
        const at = { clientX: 10, clientY: 100 };
        const row = rowHeight();
        const { hi } = pitches();
        drag(key(52), at, [by(at, 0, 3 * row)]);
        expect(heard).toEqual([[52, true], [52, false]]);
        expect(pitches().hi).toBeCloseTo(hi + 3);
        drag(key(52), at, [by(at, -60)]);
        expect(rowHeight()).toBeLessThan(row);
        expect(undoSteps()).toBe(0);
        setSongTransportDriver(null);
    });

    it('come into sight when one of them is played', () => {
        const { ref } = SONG.tracks[0]!;
        const place = { tick: 0, rolling: false, ticksPerMs: 1.92, inside: true };
        const { lo, hi } = pitches();
        for (const pitch of [Math.floor(lo) - 9, Math.ceil(hi) + 9]) {
            act(() => { useInk.getState().press('keys', pitch, 96, 0, place, ref); });
            expect(pitches().lo).toBeLessThan(pitch);
            expect(pitches().hi).toBeGreaterThan(pitch);
        }
        act(() => useInk.getState().clear());
    });

    it('light up with the notes as the song goes over them', async () => {
        const frames = () => act(() => new Promise((done) => setTimeout(done, 50)));
        act(() => useArrangementStore.setState({ isPlaying: true, playheadTick: 3900 }));
        await frames();
        expect(noteElement('c').classList.contains('is-sounding')).toBe(true);
        expect(noteElement('e').classList.contains('is-sounding')).toBe(false);
        expect(key(48).classList.contains('is-sounding')).toBe(true);
        act(() => useArrangementStore.setState({ isPlaying: false }));
        expect(document.querySelectorAll('.is-sounding')).toHaveLength(0);
    });
});

describe('a kit', () => {
    beforeEach(() => { goInside('drums', 'beat-1'); });

    it('has rows with the names of its drums', () => {
        const names = [...document.querySelectorAll('.piano-key')].map((key) => key.textContent);
        expect(names).toContain('Snare');
        expect(document.querySelector('[data-key="36"]')!.textContent).toBe('Kick');
        expect(roll().classList.contains('is-drums')).toBe(true);
    });
});
