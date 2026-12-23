import { describe, expect, it } from 'vitest';
import { between, drawPaper, inverse, through, type Camera } from '../camera';

const near = (a: Camera, b: Camera) => {
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.y).toBeCloseTo(b.y, 6);
    expect(a.k).toBeCloseTo(b.k, 6);
};
const at = ({ x, y, k }: Camera, point: { x: number; y: number }) => ({ x: point.x * k + x, y: point.y * k + y });

describe('the camera of the flight', () => {
    const outer = { x: 40, y: -20, k: 0.8 };
    const inner = { x: -300, y: 120, k: 6 };

    it('undoes itself', () => {
        near(through(outer, inverse(outer)), { x: 0, y: 0, k: 1 });
        near(through(through(outer, inner), inverse(inner)), outer);
    });

    it('starts at one view, ends at the other, and gets larger evenly on the way', () => {
        near(between(outer, inner, 0), outer);
        near(between(outer, inner, 1), inner);
        expect(between(outer, inner, 0.5).k).toBeCloseTo(Math.sqrt(outer.k * inner.k), 6);
    });

    it('is one zoom about one point that never moves', () => {
        const still = { x: (inner.x - outer.x) / (outer.k - inner.k), y: (inner.y - outer.y) / (outer.k - inner.k) };
        const where = at(outer, still);
        for (const t of [0.2, 0.5, 0.9]) {
            const now = at(between(outer, inner, t), still);
            expect(now.x).toBeCloseTo(where.x, 6);
            expect(now.y).toBeCloseTo(where.y, 6);
        }
    });

    it('slides when both views are as large', () => {
        near(between({ x: 0, y: 0, k: 1 }, { x: 100, y: 50, k: 1 }, 0.5), { x: 50, y: 25, k: 1 });
    });

    it('draws the paper with dots about as far apart at every depth', () => {
        const paper = document.createElement('div');
        for (const k of [0.1, 0.5, 1, 7, 300]) {
            drawPaper(paper, { x: 3, y: 4, k });
            const [wide, fine] = paper.style.backgroundSize.split(', ').map((size) => parseFloat(size));
            expect(fine).toBeGreaterThanOrEqual(10);
            expect(fine).toBeLessThan(20.001);
            expect(wide).toBeCloseTo(fine! * 2, 3);
        }
    });
});
