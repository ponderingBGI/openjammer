import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRoomFor } from '../cardRoom';
import { useCanvasStore } from '../../../store/canvasStore';

/** A card whose foot is where its height and the canvas's pan put it. */
function card(id: string, height: () => number): HTMLElement {
    const root = document.createElement('div');
    root.dataset.canvasNodeRoot = id;
    const element = root.appendChild(document.createElement('div'));
    document.body.append(root);
    element.getBoundingClientRect = () => {
        const top = 100 + useCanvasStore.getState().pan.y;
        return { top, bottom: top + height(), left: 0, right: 100, width: 100, height: height(), x: 0, y: top } as DOMRect;
    };
    return element;
}

describe('room for an opened card', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        useCanvasStore.setState({ pan: { x: 0, y: 0 }, canvasRect: { left: 0, top: 0, width: 800, height: 400 } as DOMRect });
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

    it('leaves the canvas where it is for a card with room, and never pushes the head of a tall one out of view', () => {
        card('a', () => 100);
        makeRoomFor('a');
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan.y).toBe(0);
        const tall = card('b', () => 900);
        makeRoomFor('b');
        vi.advanceTimersByTime(500);
        expect(tall.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    });
});
