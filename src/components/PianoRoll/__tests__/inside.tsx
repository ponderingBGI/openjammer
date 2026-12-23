/** The timeline with one inside a clip, drawn at once: the notes, a hand on them, and the keys. */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { vi } from 'vitest';
import { resolveKeydown } from '../../../keymap/arbiter';
import type { Arrangement, ArrangementNote } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { ArrangementSurface } from '../../Arrangement/ArrangementSurface';

/** Two bars that begin at bar 2: C3 for a beat, E3 soft for half a beat, G3 for a beat, and a kit below. */
export const SONG: Arrangement = {
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: {
        line: {
            id: 'line', kind: 'midi', name: 'Line', lengthTick: 7680,
            notes: [
                { id: 'c', tick: 0, durTick: 960, pitch: 48, vel: 96 },
                { id: 'e', tick: 1920, durTick: 480, pitch: 52, vel: 40 },
                { id: 'g', tick: 3840, durTick: 960, pitch: 55, vel: 96 },
            ],
        },
        beat: { id: 'beat', kind: 'midi', name: 'Beat', lengthTick: 3840, notes: [{ id: 'kick', tick: 0, durTick: 120, pitch: 36, vel: 110 }, { id: 'snare', tick: 960, durTick: 120, pitch: 38, vel: 110 }] },
    },
    tracks: [
        { id: 'bass', ref: 'bass', name: 'Bass', clips: [{ id: 'line-1', sourceId: 'line', startTick: 3840, lengthTick: 7680 }, { id: 'line-2', sourceId: 'line', startTick: 15360, lengthTick: 3840 }] },
        { id: 'drums', ref: 'drums', name: 'Drums', clips: [{ id: 'beat-1', sourceId: 'beat', startTick: 0, lengthTick: 3840 }] },
    ],
};

/** What the browser has and the test's document lacks. */
export function stubBrowser(): void {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    HTMLElement.prototype.setPointerCapture = vi.fn();
}

export function goInside(trackId = 'bass', clipId = 'line-1', song: Arrangement = SONG) {
    cleanup();
    useUiViewStore.getState().setSurface('arrangement');
    useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true);
    useArrangementStore.getState().setArrangement(structuredClone(song));
    useArrangementStore.setState({ isPlaying: false, playheadTick: 0, transportPending: null });
    useEditingContextStore.setState(useEditingContextStore.getInitialState(), true);
    useHistoryStore.getState().clear();
    const view = render(<ArrangementSurface active songNodeId="song-1" />);
    act(() => useTrackLaneViewStore.getState().enterClip(trackId, clipId));
    return view;
}

const find = (selector: string): HTMLElement => {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`nothing here is ${selector}`);
    return element;
};
export const roll = () => find('.piano-roll');
export const field = () => find('.piano-roll__field');
export const noteElement = (id: string) => find(`[data-note-id="${id}"]`);

export const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection;
export const undoSteps = () => useHistoryStore.getState().cursor;
export function notes(sourceId = 'line'): (ArrangementNote & { id: string })[] {
    const source = useArrangementStore.getState().arrangement!.sources![sourceId]!;
    if (source.kind !== 'midi') throw new Error('that source has no notes');
    return source.notes as (ArrangementNote & { id: string })[];
}
export const noteOf = (id: string) => notes().find((note) => note.id === id);

/** Pixels for a tick and for a row, as they are drawn now. */
export const pxPerTick = () => useEditingContextStore.getState().viewports.arrangement.pxPerTick;
export const rowHeight = () => Number.parseFloat(find('.piano-key').style.height);
/** A place on a note, `along` from its start to its end. The field begins at 0, 0. */
export function on(id: string, along = 0.5): { clientX: number; clientY: number } {
    const { left, top, width, height } = noteElement(id).style;
    return { clientX: Number.parseFloat(left) + Number.parseFloat(width) * along, clientY: Number.parseFloat(top) + Number.parseFloat(height) / 2 };
}
/** The place of a tick of the source and a pitch. */
export function place(tick: number, pitch: number): { clientX: number; clientY: number } {
    return { clientX: tick * pxPerTick(), clientY: on('c').clientY - (pitch - 48) * rowHeight() };
}

type Keys = Pick<PointerEventInit, 'altKey' | 'ctrlKey' | 'shiftKey' | 'button'>;
const pointer = (type: string, target: Element | Window, at: object, keys: Keys) =>
    act(() => { fireEvent(target, new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, ...at, ...keys })); });
/** Press on something, go through some places, and let go unless it ends otherwise. */
export function drag(target: Element, from: { clientX: number; clientY: number }, through: { clientX: number; clientY: number }[], keys: Keys = {}, end: 'up' | 'cancel' | 'Escape' | 'held' = 'up'): void {
    pointer('pointerdown', target, from, keys);
    for (const at of through) pointer('pointermove', window, at, keys);
    if (end === 'Escape') act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
    else if (end !== 'held') pointer(`pointer${end}`, window, through.at(-1) ?? from, keys);
}
export const click = (target: Element, at: { clientX: number; clientY: number }, keys: Keys = {}) => drag(target, at, [], keys);
export const by = (from: { clientX: number; clientY: number }, x: number, y = 0) => ({ clientX: from.clientX + x, clientY: from.clientY + y });

export function press(key: string, keys: KeyboardEventInit = {}): void {
    act(() => { resolveKeydown(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...keys })); });
}
