/** The canvas steps back for what was made out of sight, and only then. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '../../store/canvasStore';
import { canvasInSight } from '../canvasInSight';
import { stepBackFor } from '../stepBack';

const canvas = () => useCanvasStore.getState();

describe('stepping back', () => {
    beforeEach(() => {
        // At once, without the way there.
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        vi.stubGlobal('innerWidth', 1440);
        vi.stubGlobal('innerHeight', 900);
        useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, canvasRect: { left: 0, top: 50, width: 1440, height: 850 }, isDragging: false });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('shows what was made, and still all that was in view', () => {
        const before = canvasInSight()!;
        const made = { x: 200, y: 700, width: 1500, height: 500 };
        stepBackFor(made);
        const now = canvasInSight()!;
        expect(canvas().zoom).toBeLessThan(1);
        expect(now.left).toBeLessThanOrEqual(before.left + 0.01);
        expect(now.top).toBeLessThanOrEqual(before.top + 0.01);
        expect(now.right).toBeGreaterThan(made.x + made.width);
        expect(now.bottom).toBeGreaterThan(made.y + made.height);
    });

    it('goes as far as can be read for what is wider than that', () => {
        const before = canvasInSight()!;
        stepBackFor({ x: 200, y: 100, width: 4000, height: 500 });
        const now = canvasInSight()!;
        expect(canvas().zoom).toBeCloseTo(0.4);
        expect(now.left).toBeCloseTo(before.left);
        expect(now.right).toBeGreaterThan(3000);
    });

    it('stays where it is for what is in view, under a hand, and when it would be too far to read', () => {
        const { pan } = canvas();
        stepBackFor({ x: 100, y: 100, width: 300, height: 200 });
        stepBackFor({ x: 9000, y: 100, width: 300, height: 200 });
        useCanvasStore.setState({ isDragging: true });
        stepBackFor({ x: 200, y: 700, width: 1500, height: 500 });
        expect(canvas()).toMatchObject({ pan, zoom: 1 });
    });
});
