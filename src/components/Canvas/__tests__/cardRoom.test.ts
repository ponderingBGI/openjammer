import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comeClose, makeRoomFor, stepBack } from '../cardRoom';
import { useCanvasStore } from '../../../store/canvasStore';

/** A card where the canvas puts it, 100 wide and as high as `height` says. */
function card(id: string, height: () => number): HTMLElement {
    const root = document.createElement('div');
    root.dataset.canvasNodeRoot = id;
    const element = root.appendChild(document.createElement('div'));
    document.body.append(root);
    element.getBoundingClientRect = () => {
        const { pan, zoom } = useCanvasStore.getState();
        return new DOMRect(pan.x + 200 * zoom, pan.y + 100 * zoom, 100 * zoom, height() * zoom);
    };
    return element;
}

describe('room for an opened card', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, canvasRect: { left: 0, top: 0, width: 800, height: 400 } as DOMRect });
    });
    afterEach(() => {
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        vi.useRealTimers();
        document.body.replaceChildren();
        useCanvasStore.setState({ pan: { x: 0, y: 0 } });
    });

    it('slides the canvas until its foot is clear, and back when it closes', () => {
        let height = 320;
        const element = card('a', () => height);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        expect(element.getBoundingClientRect().bottom).toBeLessThan(400);
        expect(useCanvasStore.getState().pan.y).toBeLessThan(0);
        height = 100;
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan.y).toBeCloseTo(0);
    });

    it('goes from one opened card to the next, and leaves a canvas moved by hand where it was put', () => {
        card('a', () => 320);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        const slid = useCanvasStore.getState().pan.y;
        makeRoomFor(null);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan.y).toBeCloseTo(slid);
        useCanvasStore.setState({ pan: { x: 0, y: -200 } });
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan.y).toBe(-200);
    });

    it('leaves the canvas where it is for a card with room', () => {
        card('a', () => 100);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan).toEqual({ x: 0, y: 0 });
    });

    it('steps back for one that is taller than the canvas, about its middle, and comes back to where it was', () => {
        const tall = card('b', () => 500);
        makeRoomFor('b');
        vi.advanceTimersByTime(500);
        const box = tall.getBoundingClientRect();
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThan(400);
        expect(box.left + box.width / 2).toBeCloseTo(250);
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan.x).toBeCloseTo(0);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(1);
    });

    it('steps back no further than it can be read, and keeps its head in sight', () => {
        const tall = card('b', () => 2000);
        makeRoomFor('b');
        vi.advanceTimersByTime(500);
        expect(tall.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(0.6);
    });

    it('comes close to a card until it fills the canvas, and steps back to where it was', () => {
        const element = card('a', () => 100);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        expect(stepBack()).toBe(false);
        comeClose('a');
        vi.advanceTimersByTime(500);
        const near = element.getBoundingClientRect();
        expect(useCanvasStore.getState().zoom).toBeCloseTo(2);
        expect(near.left + near.width / 2).toBeCloseTo(400);
        expect(stepBack()).toBe(true);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState()).toMatchObject({ pan: { x: 0, y: 0 }, zoom: 1 });
        expect(stepBack()).toBe(false);
    });

    it('has nothing to step back from once a hand has moved the canvas', () => {
        card('a', () => 100);
        comeClose('a');
        vi.advanceTimersByTime(500);
        useCanvasStore.setState({ pan: { x: 40, y: 30 } });
        expect(stepBack()).toBe(false);
        expect(useCanvasStore.getState().pan).toEqual({ x: 40, y: 30 });
    });

    it('comes no closer than a tall card fits, and goes back when it closes', () => {
        const tall = card('b', () => 320);
        comeClose('b');
        vi.advanceTimersByTime(500);
        const box = tall.getBoundingClientRect();
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThanOrEqual(400);
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(1);
        expect(stepBack()).toBe(false);
    });

    it('leaves a canvas that was moved under an opened card that had room', () => {
        card('a', () => 100);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        useCanvasStore.setState({ pan: { x: 40, y: 30 } });
        makeRoomFor(null);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan).toEqual({ x: 40, y: 30 });
    });
});
