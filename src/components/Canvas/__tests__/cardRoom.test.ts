import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comeClose, LEAST_NEAR, makeRoomFor, stepBack } from '../cardRoom';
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
    let off = () => {};
    beforeEach(() => {
        // As the cards themselves do (`NodeWrapper.tsx`).
        off = useCanvasStore.subscribe((now, before) => {
            if (now.openNodeId !== before.openNodeId || now.roomNodeId !== before.roomNodeId) makeRoomFor(now.openNodeId);
        });
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, canvasRect: { left: 0, top: 0, width: 800, height: 400 } as DOMRect });
    });
    afterEach(() => {
        off();
        useCanvasStore.setState({ openNodeId: null, roomNodeId: null });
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

    it('follows a card that a slow computer draws late, until it has stopped growing', () => {
        let height = 100;
        const element = card('a', () => height);
        makeRoomFor('a');
        vi.advanceTimersByTime(300);
        for (; height < 320; height += 10) vi.advanceTimersByTime(17);
        vi.advanceTimersByTime(100);
        expect(element.getBoundingClientRect().bottom).toBeLessThan(400);
        // It is left alone from then on.
        const { pan } = useCanvasStore.getState();
        height = 380;
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().pan).toBe(pan);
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

    it('only ever comes closer when the first frame was stamped long before the card was opened, as on a busy computer', () => {
        card('a', () => 100);
        vi.advanceTimersByTime(1000);
        const frame = requestAnimationFrame;
        const late = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((step) => frame((now) => step(now - 400)));
        const zooms: number[] = [];
        const unsubscribe = useCanvasStore.subscribe(({ zoom }) => zooms.push(zoom));
        comeClose('a');
        vi.advanceTimersByTime(1000);
        unsubscribe();
        late.mockRestore();
        expect(Math.min(...zooms)).toBe(1);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(2);
    });

    it('keeps a card in sight where the dock leaves no room', () => {
        card('a', () => 100);
        useCanvasStore.setState({ canvasRect: { left: 0, top: 0, width: 800, height: 60 } as DOMRect });
        comeClose('a');
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(LEAST_NEAR);
    });

    it('comes close to a card until it fills the canvas, and steps back to where it was', () => {
        const element = card('a', () => 100);
        useCanvasStore.getState().setOpenNode('a');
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

    it('opens the card it comes close to, and leaves it as it was before', () => {
        card('a', () => 100);
        comeClose('a');
        expect(useCanvasStore.getState()).toMatchObject({ openNodeId: 'a', roomNodeId: 'a' });
        stepBack();
        expect(useCanvasStore.getState()).toMatchObject({ openNodeId: null, roomNodeId: null });
        useCanvasStore.getState().setOpenNode('a');
        comeClose('a');
        stepBack();
        expect(useCanvasStore.getState()).toMatchObject({ openNodeId: 'a', roomNodeId: null });
    });

    it('folds the card once a hand has moved the canvas, and leaves the canvas there', () => {
        card('a', () => 100);
        comeClose('a');
        vi.advanceTimersByTime(500);
        useCanvasStore.setState({ pan: { x: 40, y: 30 } });
        expect(stepBack()).toBe(true);
        vi.advanceTimersByTime(500);
        expect(useCanvasStore.getState()).toMatchObject({ openNodeId: null, pan: { x: 40, y: 30 } });
    });

    it('goes back to a card that fills the canvas when it is asked for again', () => {
        const element = card('a', () => 100);
        comeClose('a');
        vi.advanceTimersByTime(500);
        useCanvasStore.setState({ pan: { x: 40, y: 30 }, zoom: 1 });
        comeClose('a');
        vi.advanceTimersByTime(500);
        const box = element.getBoundingClientRect();
        expect(box.left + box.width / 2).toBeCloseTo(400);
        expect(useCanvasStore.getState().zoom).toBeCloseTo(2);
    });

    it('has nothing to step back from once the card is gone', () => {
        const element = card('a', () => 100);
        comeClose('a');
        element.parentElement!.remove();
        expect(stepBack()).toBe(false);
    });

    it('spreads the card out as it unfolds, from how wide it was', () => {
        const element = card('a', () => 100);
        const animate = vi.fn();
        let width = 200;
        Object.defineProperty(element, 'offsetWidth', { get: () => width });
        element.animate = animate;
        const still = useCanvasStore.subscribe((now) => { width = now.roomNodeId ? 560 : 200; });
        // The card has its new width before it is followed.
        off();
        comeClose('a');
        makeRoomFor('a');
        expect(animate.mock.calls[0]?.[0]).toMatchObject([{ width: '200px' }, { width: '560px' }]);
        stepBack();
        makeRoomFor(null);
        expect(animate.mock.calls[1]?.[0]).toMatchObject([{ width: '560px' }, { width: '200px' }]);
        still();
    });

    it('comes no closer than a tall card fits, and goes back when it closes', () => {
        const tall = card('b', () => 320);
        comeClose('b');
        vi.advanceTimersByTime(500);
        const box = tall.getBoundingClientRect();
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThanOrEqual(400);
        useCanvasStore.getState().setOpenNode(null);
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
