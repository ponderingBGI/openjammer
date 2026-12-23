import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edgeSpeed, scrollAtEdge } from '../edgeScroll';

describe('how fast the paper moves', () => {
    it('is not at all away from the edges, and never slower further out', () => {
        expect(edgeSpeed(500, 200, 1000)).toBeCloseTo(0);
        expect(edgeSpeed(972, 200, 1000)).toBeCloseTo(0);
        const out = [980, 990, 1000, 1001, 1010, 1100].map((at) => edgeSpeed(at, 200, 1000));
        expect(out).toEqual([...out].sort((a, b) => a - b));
        expect(edgeSpeed(5_000, 200, 1000)).toBe(22);
    });

    it('is as fast to the left as to the right', () => {
        expect(edgeSpeed(210, 200, 1000)).toBeCloseTo(-edgeSpeed(990, 200, 1000));
    });
});

describe('something held at an edge', () => {
    let now = 0;
    let frames: (() => void)[] = [];
    let field: HTMLElement;
    let clip: HTMLElement;
    const moved = vi.fn();
    /** Paint for a second, `hz` times. */
    const second = (hz: number) => {
        for (let at = 0; at < hz; at += 1) {
            now += 1000 / hz;
            for (const frame of frames.splice(0)) frame();
        }
    };
    const press = (clientX = 600) => ({ clientX, clientY: 100, target: clip });
    /** A browser that scrolls by whole pixels, as WebKit does. */
    const whole = (side: 'scrollLeft' | 'scrollTop', most = 1e6) => {
        let at = 0;
        Object.defineProperty(field, side, { configurable: true, get: () => at, set: (to: number) => { at = Math.max(0, Math.min(most, Math.trunc(to))); } });
    };

    beforeEach(() => {
        now = 0;
        frames = [];
        moved.mockClear();
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frames.push(frame));
        vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
        field = document.createElement('div');
        field.className = 'arrangement-scroll';
        clip = field.appendChild(document.createElement('button'));
        document.body.append(field);
        field.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 300);
        whole('scrollLeft');
        whole('scrollTop');
    });
    afterEach(() => { field.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('takes the paper along for as long as it is held, moving or not', () => {
        const edge = scrollAtEdge(press(), 'x')(moved);
        edge.hold({ clientX: 995, clientY: 100 });
        second(60);
        const after = field.scrollLeft;
        expect(after).toBeGreaterThan(300);
        second(60);
        expect(field.scrollLeft - after, 'and picks up speed').toBeGreaterThan(after);
        expect(moved).toHaveBeenCalled();
        edge.stop();
        expect(frames).toHaveLength(0);
    });

    it('goes as far in the same time however often the browser paints', () => {
        const far = [120, 60, 15, 6].map((hz) => {
            whole('scrollLeft');
            const edge = scrollAtEdge(press(), 'x')(moved);
            edge.hold({ clientX: 978, clientY: 100 });
            second(hz);
            edge.stop();
            return field.scrollLeft;
        });
        for (const px of far) expect(Math.abs(px - far[1]!) / far[1]!).toBeLessThan(0.12);
    });

    it('stops when it is taken away from the edge', () => {
        const edge = scrollAtEdge(press(), 'x')(moved);
        edge.hold({ clientX: 995, clientY: 100 });
        second(10);
        edge.hold({ clientX: 500, clientY: 100 });
        const at = field.scrollLeft;
        second(10);
        expect(field.scrollLeft).toBe(at);
        expect(frames).toHaveLength(0);
    });

    it('that was taken beside the edge waits until it is pulled towards it', () => {
        const edge = scrollAtEdge(press(990), 'x')(moved);
        edge.hold({ clientX: 985, clientY: 100 });
        second(10);
        expect(field.scrollLeft).toBe(0);
        edge.hold({ clientX: 996, clientY: 100 });
        second(10);
        expect(field.scrollLeft).toBeGreaterThan(0);
        edge.stop();
    });

    it('goes up and down only where it may', () => {
        const along = scrollAtEdge(press(), 'x')(moved);
        along.hold({ clientX: 600, clientY: 298 });
        second(10);
        expect(field.scrollTop).toBe(0);
        const both = scrollAtEdge(press(), 'xy')(moved);
        both.hold({ clientX: 600, clientY: 298 });
        second(10);
        expect(field.scrollTop).toBeGreaterThan(0);
        both.stop();
    });

    it('is not moved again and again at the end of the paper', () => {
        whole('scrollLeft', 40);
        const edge = scrollAtEdge(press(), 'x')(moved);
        edge.hold({ clientX: 995, clientY: 100 });
        second(30);
        const calls = moved.mock.calls.length;
        second(30);
        expect(field.scrollLeft).toBe(40);
        expect(moved.mock.calls.length).toBe(calls);
        edge.stop();
    });
});
