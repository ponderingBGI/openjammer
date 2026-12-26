/**
 * The ruler stack.
 *
 * 1. Its height is ONE number: the playhead and every grid line begin where it
 *    ends, whether or not the song has named parts.
 * 2. The loop strip lies over the bars, and a plain press on it is still a press
 *    on the ruler: it puts the playhead there.
 * 3. Pointer capture retargets the synthesized dblclick to the capturing element,
 *    so a double-click on a section chip's label arrives on the chip; it opens
 *    the rename field all the same and drops no stray marker.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ArrangementSurface } from '../ArrangementSurface';
import { rulerHeight } from '../rulerHeight';
import { HOLD_MS } from '../RulerStack';
import { setSongTransportDriver, useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { buildPaperSketch } from '../../../song/songs/paperSketch';

beforeAll(() => {
    // jsdom lays nothing out, so nothing is under the pointer.
    document.elementFromPoint ??= () => null;
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    class TestResizeObserver {
        observe() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    HTMLElement.prototype.setPointerCapture = vi.fn();
});

afterEach(cleanup);

const GESTURE_CSS = readFileSync(resolve(process.cwd(), 'src/components/Arrangement/gestureHandles.css'), 'utf8');
const SURFACE_CSS = readFileSync(resolve(process.cwd(), 'src/components/Arrangement/ArrangementSurface.css'), 'utf8');
const TIMELINE_DOC = readFileSync(resolve(process.cwd(), 'docs/timeline.md'), 'utf8');

/** Every field overlay that has to begin exactly where the ruler ends. */
const RULER_OFFSET_RULES = [
    '.arrangement-grid-anchor',
    '.arrangement-playhead',
    '.arrangement-loop-wash',
    '.arrangement-range-selection',
];
const SEAM = '.arrangement-seam';

function ruleBody(css: string, selector: string): string {
    const start = css.indexOf(`\n${selector} {`) + 1;
    expect(start, `${selector} must exist in ArrangementSurface.css`).toBeGreaterThan(0);
    return css.slice(start, css.indexOf('}', start));
}

describe('lanes scrolled to', () => {
    it('are filled before they are seen, and the grid is held by the browser', () => {
        expect(ruleBody(SURFACE_CSS, '.arrangement-track')).not.toContain('content-visibility:');
        expect(ruleBody(SURFACE_CSS, '.arrangement-grid-anchor')).toContain('position: sticky');
    });
});

describe('ruler height is one variable', () => {
    it('drives the ruler chrome from --arrangement-ruler-height', () => {
        expect(GESTURE_CSS).toMatch(/\.arrangement-ruler-shell\s*{[^}]*height:\s*var\(--arrangement-ruler-height\);/s);
        expect(GESTURE_CSS).toMatch(/\.arrangement-ruler-content\s*{[^}]*height:\s*var\(--arrangement-ruler-height\);/s);
    });

    it('is one row of bars, and one more for the names of its parts once a song has any', () => {
        const row = (selector: string) => Number(new RegExp(`\\.${selector}\\s*{[^}]*height:\\s*(\\d+)px;`, 's').exec(GESTURE_CSS)![1]);
        expect(rulerHeight([])).toBe(row('arrangement-bars-row'));
        expect(rulerHeight([{ name: 'Verse', kind: 'section', startTick: 0 }])).toBe(row('arrangement-bars-row') + row('arrangement-sections-row'));
    });

    it('offsets every field overlay from that variable', () => {
        for (const selector of RULER_OFFSET_RULES) expect(ruleBody(SURFACE_CSS, selector), selector).toContain('top: var(--arrangement-ruler-height)');
        expect(ruleBody(GESTURE_CSS, SEAM)).toContain('top: var(--arrangement-ruler-height)');
    });
});

describe('the brace row never swallows a plain click', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(buildPaperSketch());
        useHistoryStore.getState().clear();
        useTrackLaneViewStore.setState({ laneHeights: {}, headerWidth: 200, automationLaneByTrack: {} });
        useUiViewStore.getState().setSurface('arrangement');
    });

    function mountRuler() {
        const view = render(<ArrangementSurface active songNodeId="song-1" />);
        const ruler = view.container.querySelector<HTMLElement>('.arrangement-ruler-viewport')!;
        ruler.getBoundingClientRect = () => ({ x: 200, y: 80, left: 200, top: 80, right: 1200, bottom: 144, width: 1000, height: 64, toJSON: () => ({}) });
        return view;
    }

    it('a press on the empty brace row still reaches the ruler scrub and seeks', () => {
        // The song's transport on the core (`core/coreSong.ts`): the seek is asked of it.
        const seek = vi.fn();
        setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek, loop: vi.fn(), lacks: () => '' });
        onTestFinished(() => setSongTransportDriver(null));
        const { container } = mountRuler();
        const braces = container.querySelector<HTMLElement>('.arrangement-braces-row')!;
        act(() => { useArrangementStore.setState({ transportPending: null, pendingSeekSample: null }); });
        fireEvent.pointerDown(braces, { button: 0, pointerId: 41, clientX: 500, clientY: 110 });
        // Not yet: the hand may still go up or down to zoom.
        expect(seek).not.toHaveBeenCalled();
        fireEvent.pointerUp(window, { pointerId: 41, clientX: 500, clientY: 110 });
        expect(seek).toHaveBeenCalledTimes(1);
        expect(useArrangementStore.getState().transportPending).toBe('seek');
        // A click is a locate, never an edit.
        expect(useHistoryStore.getState().cursor).toBe(0);
    });

    it('a drag on the empty brace row still creates a loop range as one entry', () => {
        const { container } = mountRuler();
        const braces = container.querySelector<HTMLElement>('.arrangement-braces-row')!;
        const initialTick = useArrangementStore.getState().playheadTick;
        fireEvent.pointerDown(braces, { button: 0, pointerId: 42, clientX: 400, clientY: 110 });
        fireEvent.pointerMove(window, { pointerId: 42, clientX: 640, clientY: 110 });
        fireEvent.pointerUp(window, { pointerId: 42, clientX: 640, clientY: 110 });
        const loop = useArrangementStore.getState().arrangement!.locations?.find((location) => location.kind === 'loop');
        expect(loop).toBeDefined();
        expect(loop!.endTick!).toBeGreaterThan(loop!.startTick);
        expect(useHistoryStore.getState().cursor).toBe(1);
        // The drag took the pointer from the scrub, so the playhead did not relocate.
        expect(useArrangementStore.getState().playheadTick).toBe(initialTick);
    });

    it('a press ON an existing brace owns the pointer and does not seek', () => {
        const arrangement = buildPaperSketch();
        arrangement.locations = [...(arrangement.locations ?? []).filter((location) => location.kind !== 'loop'), { id: 'loop-1', name: 'Loop', kind: 'loop', startTick: 3840, endTick: 7680 }];
        useArrangementStore.getState().setArrangement(arrangement);
        const { container } = mountRuler();
        act(() => { useArrangementStore.setState({ transportPending: null, pendingSeekSample: null }); });
        const brace = container.querySelector<HTMLElement>('.arrangement-loop-brace')!;
        fireEvent.pointerDown(brace, { button: 0, pointerId: 43, clientX: 500, clientY: 110 });
        expect(useArrangementStore.getState().transportPending).toBeNull();
        fireEvent.pointerUp(window, { pointerId: 43, clientX: 500, clientY: 110 });
    });
});

describe('one press on the bars, as the hand decides', () => {
    const view = () => useEditingContextStore.getState().viewports.arrangement;
    let seek = vi.fn();
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(buildPaperSketch());
        useHistoryStore.getState().clear();
        useArrangementStore.setState({ transportPending: null, pendingSeekSample: null, playheadTick: 0, playOriginTick: 0 });
        useEditingContextStore.getState().setViewport('arrangement', { leftTick: 0, pxPerTick: 0.05 });
        useEditingContextStore.setState({ snapMode: 'magnetic', gridUnit: 'bar' });
        seek = vi.fn();
        setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek, loop: vi.fn(), lacks: () => '' });
        onTestFinished(() => { setSongTransportDriver(null); vi.useRealTimers(); });
        // A frame at a time, by hand.
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    });

    function bars() {
        const { container } = render(<ArrangementSurface active songNodeId="song-1" />);
        const ruler = container.querySelector<HTMLElement>('.arrangement-ruler-viewport')!;
        ruler.getBoundingClientRect = () => ({ x: 200, y: 80, left: 200, top: 80, right: 1200, bottom: 132, width: 1000, height: 52, toJSON: () => ({}) });
        return { ruler, row: container.querySelector<HTMLElement>('.arrangement-bars-row')! };
    }
    const frame = () => act(() => { vi.advanceTimersByTime(20); });
    const seekedTo = () => seek.mock.calls.map(([, tick]) => tick as number);

    it('along is a scrub: the playhead goes with the hand', () => {
        const { row } = bars();
        fireEvent.pointerDown(row, { button: 0, pointerId: 51, clientX: 400, clientY: 120 });
        fireEvent.pointerMove(window, { pointerId: 51, clientX: 584, clientY: 121 });
        fireEvent.pointerMove(window, { pointerId: 51, clientX: 776, clientY: 121 });
        fireEvent.pointerUp(window, { pointerId: 51, clientX: 776, clientY: 121 });
        frame();
        expect(seek.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(useArrangementStore.getState().playOriginTick).toBe(3 * 3840);
        expect(view()).toMatchObject({ leftTick: 0, pxPerTick: 0.05 });
    });

    it('down is closer, round the place that was pressed, and the playhead stays', () => {
        const { row } = bars();
        const under = view().leftTick + 400 / view().pxPerTick;
        fireEvent.pointerDown(row, { button: 0, pointerId: 52, clientX: 600, clientY: 100 });
        fireEvent.pointerMove(window, { pointerId: 52, clientX: 600, clientY: 160 });
        frame();
        fireEvent.pointerUp(window, { pointerId: 52, clientX: 600, clientY: 160 });
        expect(view().pxPerTick).toBeGreaterThan(0.09);
        expect(view().leftTick + 400 / view().pxPerTick).toBeCloseTo(under, 0);
        expect(seek).not.toHaveBeenCalled();
    });

    it('pressed twice shows the whole song, and again goes back, with the playhead where it was', () => {
        const { row, ruler } = bars();
        const twice = () => {
            for (const detail of [1, 2]) {
                fireEvent.pointerDown(row, { button: 0, pointerId: 53, detail, clientX: 600, clientY: 120 });
                fireEvent.pointerUp(window, { pointerId: 53, clientX: 600, clientY: 120 });
            }
            fireEvent.doubleClick(ruler, { clientX: 600, clientY: 120, detail: 2 });
            act(() => { vi.advanceTimersByTime(3000); });
        };
        twice();
        const whole = { ...view() };
        expect(whole.pxPerTick).not.toBeCloseTo(0.05, 4);
        expect(useArrangementStore.getState().playOriginTick).toBe(0);
        twice();
        expect(view().pxPerTick).toBeCloseTo(0.05, 4);
    });

    describe('held still, the song opens there', () => {
        const tracks = () => structuredClone(useArrangementStore.getState().arrangement!.tracks);
        const starts = () => tracks().flatMap((track) => track.clips.map((clip) => clip.startTick / 3840));
        const seam = () => document.querySelector<HTMLElement>('.arrangement-seam');
        /** The third bar, held for as long as it takes. */
        const hold = (row: HTMLElement, pointerId = 56) => {
            fireEvent.pointerDown(row, { button: 0, pointerId, clientX: 584, clientY: 120 });
            act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
        };
        const pull = (bars: number, pointerId = 56) => fireEvent.pointerMove(window, { pointerId, clientX: 584 + bars * 192, clientY: 120 });
        const letGo = (bars: number, pointerId = 56) => fireEvent.pointerUp(window, { pointerId, clientX: 584 + bars * 192, clientY: 120 });

        it('pulled to the right it has room, in one step of undo', () => {
            const { row } = bars();
            const before = tracks();
            const behind = starts().filter((bar) => bar >= 2);
            hold(row);
            expect(seam()).toHaveStyle({ width: '0px' });
            pull(1.1);
            pull(2.1);
            expect(seam()).toHaveTextContent('+2 bars');
            letGo(2.1);
            for (const bar of behind) expect(starts()).toContain(bar + 2);
            expect(seekedTo()).toEqual([]);
            expect(useHistoryStore.getState().cursor).toBe(1);
            act(() => useHistoryStore.getState().undo());
            expect(tracks()).toEqual(before);
            // The cut closes by itself.
            expect(seam()).toHaveClass('is-gone');
            // jsdom's styles know no animation, so React listens for it under its old name.
            fireEvent(seam()!, new Event('webkitAnimationEnd', { bubbles: true }));
            expect(seam()).toBeNull();
        });

        it('pulled to the left what is in front of it goes, and no further than the beginning', () => {
            const { row } = bars();
            const last = Math.max(...starts());
            hold(row);
            pull(-1);
            expect(seam()).toHaveTextContent('−1 bar');
            expect(Math.max(...starts())).toBe(last - 1);
            pull(-6);
            expect(seam()).toHaveTextContent('−2 bars');
            letGo(-6);
            expect(Math.max(...starts())).toBe(last - 2);
        });

        it('takes it back with Escape, and with the hand where it began', () => {
            const { row } = bars();
            const before = tracks();
            hold(row);
            pull(2);
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(tracks()).toEqual(before);
            letGo(2);
            hold(row, 57);
            pull(2, 57);
            pull(0, 57);
            letGo(0, 57);
            expect(tracks()).toEqual(before);
            expect(useHistoryStore.getState().cursor).toBe(0);
        });

        it('let go without a pull it was a press, and a hand that moves in time scrubs', () => {
            const { row } = bars();
            hold(row);
            letGo(0);
            expect(seekedTo()).toEqual([2 * 3840]);
            fireEvent.pointerDown(row, { button: 0, pointerId: 58, clientX: 584, clientY: 120 });
            pull(0.5, 58);
            act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
            expect(document.querySelector('.arrangement-seam:not(.is-gone)')).toBeNull();
            letGo(1, 58);
            expect(useHistoryStore.getState().cursor).toBe(0);
        });

        it('has the hand to itself on the strip of the loop too', () => {
            const { ruler } = bars();
            const loop = () => useArrangementStore.getState().arrangement!.locations?.find(({ kind }) => kind === 'loop');
            const before = loop();
            hold(ruler.querySelector<HTMLElement>('.arrangement-braces-row')!);
            pull(2);
            letGo(2);
            expect(loop()?.endTick).toBe(before?.endTick && before.endTick > 2 * 3840 ? before.endTick + 2 * 3840 : before?.endTick);
            expect(useHistoryStore.getState().cursor).toBe(1);
        });
    });

    it('a loop drawn on its strip loops at once; a press on it turns it off and on', () => {
        const { ruler } = bars();
        const strip = ruler.querySelector<HTMLElement>('.arrangement-braces-row')!;
        fireEvent.pointerDown(strip, { button: 0, pointerId: 54, clientX: 200, clientY: 105 });
        fireEvent.pointerMove(window, { pointerId: 54, clientX: 584, clientY: 105 });
        fireEvent.pointerUp(window, { pointerId: 54, clientX: 584, clientY: 105 });
        expect(useArrangementStore.getState().arrangement!.locations!.find((location) => location.kind === 'loop')).toMatchObject({ startTick: 0, endTick: 2 * 3840 });
        expect(useArrangementStore.getState().loopEnabled).toBe(true);
        for (const on of [false, true]) {
            fireEvent.pointerDown(ruler.querySelector('.arrangement-loop-brace')!, { button: 0, pointerId: 55, clientX: 300, clientY: 105 });
            fireEvent.pointerUp(window, { pointerId: 55, clientX: 300, clientY: 105 });
            expect(useArrangementStore.getState().loopEnabled).toBe(on);
        }
    });
});

describe('section chip: rename vs marker', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(buildPaperSketch());
        useHistoryStore.getState().clear();
        useTrackLaneViewStore.setState({ laneHeights: {}, headerWidth: 200, automationLaneByTrack: {} });
        useUiViewStore.getState().setSurface('arrangement');
        useEditingContextStore.getState().setSelection('arrangement', { sectionIds: [] });
        useEditingContextStore.setState({ namingLocationId: null });
    });

    const markerCount = () => useArrangementStore.getState().arrangement!.locations?.filter((location) => location.kind === 'mark').length ?? 0;

    function mount() {
        const view = render(<ArrangementSurface active songNodeId="song-1" />);
        const ruler = view.container.querySelector<HTMLElement>('.arrangement-ruler-viewport')!;
        ruler.getBoundingClientRect = () => ({ x: 200, y: 80, left: 200, top: 80, right: 1200, bottom: 144, width: 1000, height: 64, toJSON: () => ({}) });
        return { ...view, ruler };
    }

    /**
     * Chromium retargets the synthesized click/dblclick to whatever element holds
     * pointer capture, so the double-click that follows a press on the label is
     * delivered to `retarget`, not to the label.
     */
    function doublePress(press: HTMLElement, retarget: HTMLElement, clientX: number, modifiers: { altKey?: boolean } = {}) {
        for (const pointerId of [61, 62]) {
            fireEvent.pointerDown(press, { button: 0, pointerId, clientX, clientY: 88, ...modifiers });
            fireEvent.pointerUp(window, { pointerId, clientX, clientY: 88, ...modifiers });
        }
        fireEvent.doubleClick(retarget, { clientX, clientY: 88, detail: 2, ...modifiers });
    }

    it('a mark is named only as far as the next one, and not at all where that is too close', () => {
        const locations = [['Verse', 0], ['Chorus', 3840 * 8], ['Break', 3840 * 8 + 240], ['End', 3840 * 40]] as const;
        useArrangementStore.getState().setArrangement({ ...buildPaperSketch(), locations: locations.map(([name, startTick]) => ({ id: name, kind: 'mark', name, startTick })) });
        const { container } = mount();
        const marks = [...container.querySelectorAll<HTMLElement>('.arrangement-section-chip--mark')];
        const rooms = marks.map((mark) => Number.parseInt(mark.style.getPropertyValue('--room')));
        const lefts = marks.map((mark) => Number.parseFloat(mark.style.left));
        expect(rooms.slice(0, 3)).toEqual([0, 1, 2].map((at) => Math.floor(lefts[at + 1]! - lefts[at]!)));
        expect(rooms[3]).toBeNaN();
        expect(marks.map((mark) => mark.classList.contains('is-tight'))).toEqual([false, true, false, false]);
        expect(ruleBody(SURFACE_CSS, '.arrangement-section-chip--mark')).toContain('max-width: min(18ch, var(--room, 18ch))');
    });

    it('double-clicking a chip LABEL opens the inline rename and drops no marker', () => {
        const { container } = mount();
        const chip = container.querySelector<HTMLElement>('.arrangement-section-chip')!;
        const label = chip.querySelector<HTMLElement>('.arrangement-section-chip__label')!;
        const before = markerCount();
        doublePress(label, chip, 320);
        expect(container.querySelector('input.arrangement-section-chip')).not.toBeNull();
        expect(markerCount()).toBe(before);
    });

    /*
     * W4-TBb, from W4-TB-REVIEW §2. There is no "empty band" on a section chip
     * any more: `.arrangement-section-chip__label` is `display: block`, so it
     * fills the chip, and on Paper Sketch the sections cover the whole song —
     * which left marker creation by hand with NO gesture at all (the gate
     * measured `marksAfter 1 -> 0`). The old test pressed the chip ELEMENT,
     * which a real pointer can never hit, so it kept passing while the browser
     * did not. ALT is the gesture now: it is this surface's "do the other
     * thing" modifier already, and rename stays the plain double-click because
     * renaming is far commoner than dropping a mark inside a named section.
     */
    it('the chip label fills the chip, so there is no empty band left to press', () => {
        expect(SURFACE_CSS).toMatch(/\.arrangement-section-chip__label\s*{[^}]*display:\s*block;/);
    });

    it('a press on a name goes there while the song plays, and one with Ctrl only chooses it as well', () => {
        const { container } = mount();
        const [first, second] = container.querySelectorAll<HTMLElement>('.arrangement-section-chip');
        const goOn = vi.fn();
        const before = useArrangementStore.getState().goOn;
        onTestFinished(() => useArrangementStore.setState({ goOn: before, isPlaying: false }));
        act(() => useArrangementStore.setState({ goOn, isPlaying: true }));
        fireEvent.click(first!, { ctrlKey: true });
        fireEvent.click(second!, { metaKey: true });
        expect(goOn).not.toHaveBeenCalled();
        expect(useEditingContextStore.getState().viewports.arrangement.selection.sectionIds).toHaveLength(2);
        fireEvent.click(second!);
        expect(goOn).toHaveBeenCalledTimes(1);
    });

    it('ALT + double-clicking a chip LABEL drops a marker and opens no rename', () => {
        const { container } = mount();
        const chip = container.querySelector<HTMLElement>('.arrangement-section-chip')!;
        const label = chip.querySelector<HTMLElement>('.arrangement-section-chip__label')!;
        const before = markerCount();
        doublePress(label, chip, 420, { altKey: true });
        expect(markerCount()).toBe(before + 1);
        expect(container.querySelector('input.arrangement-section-chip')).toBeNull();
    });

    it('double-clicking the uncovered marks strip drops a marker', () => {
        const { container, ruler } = mount();
        const row = container.querySelector<HTMLElement>('.arrangement-sections-row')!;
        const before = markerCount();
        doublePress(row, ruler, 560);
        expect(markerCount()).toBe(before + 1);
        expect(container.querySelector('input.arrangement-section-chip')).toBeNull();
    });

    /*
     * W4-TBc item 5 (W4-TBb §12.5). The gesture works and nothing on screen
     * said it existed: `title` and `aria-label` on the row and on the chip were
     * all null, and the cursor is a plain pointer. `Ctrl+M` is in the
     * keybindings catalogue, but it drops at the PLAYHEAD — a different gesture,
     * not the same one by another route — so the modifier was undiscoverable.
     * The tooltip is on the ROW so it covers both the chips and the uncovered
     * strip, which is exactly the pair of gestures it describes.
     */
    it('says out loud that Alt is what drops a marker on a covered row', () => {
        const { container } = mount();
        const row = container.querySelector<HTMLElement>('.arrangement-sections-row')!;
        expect(row).toHaveAccessibleDescription('With Ctrl it leaves a copy. Double-click to rename. Alt+double-click to add a marker.');
        // A chip has no title of its own, so hovering one inherits the row's —
        // the affordance has to be there where the sections actually are.
        expect(container.querySelector<HTMLElement>('.arrangement-section-chip')!.title).toBe('');
        // And the doc teaches the same sentence.
        expect(TIMELINE_DOC).toContain('Alt+double-click to add a marker');
    });

    it('double-clicking the bars row drops nothing', () => {
        const { container, ruler } = mount();
        const bars = container.querySelector<HTMLElement>('.arrangement-bars-row')!;
        const before = markerCount();
        doublePress(bars, ruler, 560);
        expect(markerCount()).toBe(before);
    });
});

describe('the tempo of a song that changes it', () => {
    const BAR = 3840;
    const store = () => useArrangementStore.getState();
    const tempos = () => store().arrangement!.tempos?.map(({ tick, bpm, glide }) => [tick / BAR + 1, bpm, ...(glide ? ['glides'] : [])]);
    const point = (view: ReturnType<typeof render>, name: string) => view.getByRole('button', { name });
    const pull = (from: HTMLElement, x: number, y: number, let_go = true) => {
        fireEvent.pointerDown(from, { button: 0, pointerId: 7, clientX: 3000, clientY: 130 });
        fireEvent.pointerMove(window, { pointerId: 7, clientX: 3000 + x, clientY: 130 + y });
        if (let_go) fireEvent.pointerUp(window, { pointerId: 7, clientX: 3000 + x, clientY: 130 + y });
    };
    const mount = (list?: { tick: number; bpm: number; glide?: true }[]) => {
        store().setArrangement(buildPaperSketch());
        store().apply({ kind: 'setTempos', tempos: list ?? [{ tick: 0, bpm: 120 }] });
        useHistoryStore.getState().clear();
        useEditingContextStore.setState({ snapMode: 'off' });
        return render(<ArrangementSurface active songNodeId="song-1" />);
    };
    const perBar = () => useEditingContextStore.getState().viewports.arrangement.pxPerTick * BAR;
    const slows = [{ tick: 0, bpm: 120 }, { tick: 2 * BAR, bpm: 120, glide: true as const }, { tick: 4 * BAR, bpm: 80 }];

    it('is not drawn for a song of one', () => {
        expect(mount().container.querySelector('.arrangement-tempo')).toBeNull();
    });

    it('shows as many points as there is room for where the tempo was played by hand', () => {
        const view = mount(Array.from({ length: 400 }, (_, at) => ({ tick: at * 60, bpm: 100 + (at % 7) })));
        const shown = view.container.querySelectorAll('.arrangement-tempo__point').length;
        expect(shown).toBeGreaterThan(2);
        expect(shown).toBeLessThan(2 + (2 * 400 * 60 * (perBar() / BAR)) / 8);
    });

    it('goes up and down with a point, as one step of undo, and is no press on the ruler', () => {
        const view = mount(slows);
        const before = store().playheadTick;
        pull(point(view, 'Tempo 80 at bar 5'), 0, -20);
        expect(tempos()).toEqual([[1, 120], [3, 120, 'glides'], [5, 90]]);
        expect(store().playheadTick).toBe(before);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => store().undo());
        expect(tempos()).toEqual([[1, 120], [3, 120, 'glides'], [5, 80]]);
        // Taken back with Escape, nothing was done.
        pull(point(view, 'Tempo 80 at bar 5'), 0, -20, false);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(tempos()).toEqual([[1, 120], [3, 120, 'glides'], [5, 80]]);
    });

    it('goes along the song with it, and never past the one beside it', () => {
        const view = mount(slows);
        pull(point(view, 'Tempo 80 at bar 5'), perBar(), 0);
        expect(tempos()!.at(-1)).toEqual([6, 80]);
        pull(point(view, 'Tempo 80 at bar 6'), -9 * perBar(), 0);
        expect(store().arrangement!.tempos!.at(-1)).toEqual({ tick: 2 * BAR + 1, bpm: 80 });
        // It begins where the song does.
        pull(point(view, 'Tempo 120 at bar 1'), perBar(), 0);
        expect(tempos()![0]).toEqual([1, 120]);
    });

    it('takes both sides of a jump along', () => {
        const view = mount([{ tick: 0, bpm: 90 }, { tick: 4 * BAR, bpm: 140 }]);
        pull(point(view, 'Tempo 140 at bar 5'), -perBar(), 0);
        expect(tempos()).toEqual([[1, 90], [4, 140]]);
        pull(point(view, 'Tempo 90 at bar 4'), perBar(), 0);
        expect(tempos()).toEqual([[1, 90], [5, 140]]);
    });

    it('is gone when it is pulled level, and so is a point that says nothing', () => {
        const view = mount(slows);
        pull(point(view, 'Tempo 80 at bar 5'), 0, -79);
        expect(tempos()).toBeUndefined();
        expect(view.container.querySelector('.arrangement-tempo')).toBeNull();
        expect(store().arrangement!.tempoBpm).toBe(120);
    });

    it('goes by the keys', () => {
        const view = mount(slows);
        fireEvent.keyDown(point(view, 'Tempo 80 at bar 5'), { key: 'ArrowUp' });
        expect(tempos()!.at(-1)).toEqual([5, 81]);
        fireEvent.keyDown(point(view, 'Tempo 81 at bar 5'), { key: 'Delete' });
        expect(tempos()).toBeUndefined();
    });
});
